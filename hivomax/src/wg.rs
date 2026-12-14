//! WireGuard per account.
//!
//! WireGuard on Windows is normally a system-wide network adapter: every program goes through it, and
//! a second tunnel needs a second adapter and admin rights. Here each account gets a tunnel of its own
//! inside Hivo Max instead, in user space, so nothing changes in the system's network:
//!
//! ```text
//! account's browser (WebView2) ──SOCKS5──▶ 127.0.0.1:<port> ──▶ smoltcp (TCP/IP) ──▶ boringtun ──UDP──▶ WireGuard server
//! ```
//!
//! * boringtun encrypts / decrypts the WireGuard packets (the same code as Cloudflare's WARP client);
//! * smoltcp is the TCP/IP stack on the inside of the tunnel, with the address from `[Interface] Address`;
//! * a small SOCKS5 server on 127.0.0.1 is what the account's browser uses as its proxy. Host names
//!   are resolved on the inside too (DNS from the config), so DNS does not leak.
//!
//! The browser only ever sees the local SOCKS5 port. When the tunnel is down, that port refuses every
//! connection: the account goes offline rather than online without its tunnel.

use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

use base64::Engine as _;
use boringtun::{
    noise::{errors::WireGuardError, Tunn, TunnResult},
    x25519,
};
use serde::Serialize;
use smoltcp::{
    iface::{Config as IfaceConfig, Interface, SocketHandle, SocketSet},
    phy::{Device, DeviceCapabilities, Medium, RxToken, TxToken},
    socket::{dns, tcp},
    wire::{DnsQueryType, HardwareAddress, IpAddress, IpCidr},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream, UdpSocket},
    sync::{mpsc, oneshot, Notify},
};

/// The site a check opens through the tunnel.
const CHECK_HOST: &str = "web.max.ru";
/// DNS inside the tunnel when the config names none.
const FALLBACK_DNS: Ipv4Addr = Ipv4Addr::new(1, 1, 1, 1);
const TCP_RX: usize = 256 * 1024;
const TCP_TX: usize = 128 * 1024;
/// A TCP connection that is not open by then fails.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const DNS_TIMEOUT: Duration = Duration::from_secs(8);
/// boringtun's timers (handshake retries, keepalive) want a tick about this often.
const TIMER_TICK: Duration = Duration::from_millis(250);
const CHUNK: usize = 16 * 1024;

// ---------- config ----------

/// The parts of a wg-quick `.conf` that a tunnel needs. AllowedIPs are not used: everything the
/// account opens goes through the tunnel.
#[derive(Clone, PartialEq)]
pub struct Config {
    private_key: [u8; 32],
    peer_public: [u8; 32],
    preshared: Option<[u8; 32]>,
    /// host:port as written
    pub endpoint: String,
    keepalive: Option<u16>,
    addresses: Vec<(IpAddr, u8)>,
    dns: Vec<IpAddr>,
    mtu: usize,
}

/// What the interface shows about a config (never the keys).
#[derive(Clone, Serialize, PartialEq, Debug)]
pub struct Summary {
    pub endpoint: String,
    pub address: String,
}

/// Never prints the keys.
impl std::fmt::Debug for Config {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "WireGuard {} ({})",
            self.endpoint,
            self.summary().address
        )
    }
}

impl Config {
    pub fn summary(&self) -> Summary {
        Summary {
            endpoint: self.endpoint.clone(),
            address: self
                .addresses
                .iter()
                .map(|(a, p)| format!("{a}/{p}"))
                .collect::<Vec<_>>()
                .join(", "),
        }
    }

    fn v4(&self) -> Option<Ipv4Addr> {
        self.addresses.iter().find_map(|(a, _)| match a {
            IpAddr::V4(v) => Some(*v),
            _ => None,
        })
    }

    fn v6(&self) -> Option<Ipv6Addr> {
        self.addresses.iter().find_map(|(a, _)| match a {
            IpAddr::V6(v) => Some(*v),
            _ => None,
        })
    }
}

fn key(value: &str, what: &str) -> Result<[u8; 32], String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value.trim())
        .map_err(|_| format!("{what}: это не ключ WireGuard (ожидается 44 символа base64)"))?;
    bytes
        .try_into()
        .map_err(|_| format!("{what}: ключ WireGuard должен быть 32 байта"))
}

/// Reads a wg-quick config (the `.conf` a WireGuard server or VPN service gives out).
pub fn parse(text: &str) -> Result<Config, String> {
    let mut section = String::new();
    let mut peers = 0;
    let (mut private_key, mut peer_public, mut preshared) = (None, None, None);
    let (mut endpoint, mut keepalive, mut mtu) = (None, None, None);
    let (mut addresses, mut dns) = (Vec::new(), Vec::new());
    for raw in text.lines() {
        let line = raw.split(['#', ';']).next().unwrap_or_default().trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_ascii_lowercase();
            if section == "peer" {
                peers += 1;
            }
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let (k, v) = (k.trim().to_ascii_lowercase(), v.trim());
        // only the first [Peer]: one server per account
        if section == "peer" && peers > 1 {
            continue;
        }
        match (section.as_str(), k.as_str()) {
            ("interface", "privatekey") => private_key = Some(key(v, "PrivateKey")?),
            ("interface", "address") => {
                for part in v.split(',').map(str::trim).filter(|p| !p.is_empty()) {
                    let (ip, prefix) = match part.split_once('/') {
                        Some((ip, p)) => (ip, p.parse::<u8>().ok()),
                        None => (part, None),
                    };
                    let ip: IpAddr = ip
                        .trim()
                        .parse()
                        .map_err(|_| format!("Address: не понял адрес «{part}»"))?;
                    let prefix = prefix.unwrap_or(if ip.is_ipv4() { 32 } else { 128 });
                    addresses.push((ip, prefix));
                }
            }
            ("interface", "dns") => {
                // DNS may also hold search domains: only addresses are used
                dns.extend(v.split(',').filter_map(|p| p.trim().parse::<IpAddr>().ok()));
            }
            ("interface", "mtu") => mtu = v.parse::<usize>().ok(),
            ("peer", "publickey") => peer_public = Some(key(v, "PublicKey")?),
            ("peer", "presharedkey") => preshared = Some(key(v, "PresharedKey")?),
            ("peer", "endpoint") => endpoint = Some(v.to_string()),
            ("peer", "persistentkeepalive") => keepalive = v.parse::<u16>().ok().filter(|k| *k > 0),
            _ => {}
        }
    }
    let private_key = private_key.ok_or("В конфиге нет PrivateKey в разделе [Interface]")?;
    let peer_public = peer_public.ok_or("В конфиге нет раздела [Peer] с PublicKey")?;
    let endpoint = endpoint.ok_or("В конфиге нет Endpoint (адрес сервера) в разделе [Peer]")?;
    if endpoint
        .rsplit_once(':')
        .and_then(|(_, p)| p.parse::<u16>().ok())
        .is_none()
    {
        return Err(format!(
            "Endpoint «{endpoint}»: нужен адрес с портом, например 1.2.3.4:51820"
        ));
    }
    if addresses.is_empty() {
        return Err("В конфиге нет Address в разделе [Interface]".into());
    }
    Ok(Config {
        private_key,
        peer_public,
        preshared,
        endpoint,
        keepalive,
        addresses,
        dns,
        mtu: mtu.unwrap_or(1420).clamp(1280, 1500),
    })
}

// ---------- status ----------

#[derive(Clone, Serialize, PartialEq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// no tunnel for this account
    #[default]
    Off,
    /// started, no handshake with the server yet
    Connecting,
    /// the server answered
    Up,
    /// cannot start (endpoint not found, no UDP)
    Failed,
}

#[derive(Clone, Serialize, Default, Debug)]
pub struct Status {
    pub state: State,
    /// seconds since the last handshake
    pub handshake_ago: Option<u64>,
    pub rx: u64,
    pub tx: u64,
    pub error: Option<String>,
}

// ---------- the user-space network ----------

/// IP packets between smoltcp and the tunnel.
struct Pipe {
    inbound: VecDeque<Vec<u8>>,
    outbound: VecDeque<Vec<u8>>,
    mtu: usize,
}

struct PipeRx(Vec<u8>);
struct PipeTx<'a>(&'a mut VecDeque<Vec<u8>>);

impl RxToken for PipeRx {
    fn consume<R, F: FnOnce(&[u8]) -> R>(self, f: F) -> R {
        f(&self.0)
    }
}

impl TxToken for PipeTx<'_> {
    fn consume<R, F: FnOnce(&mut [u8]) -> R>(self, len: usize, f: F) -> R {
        let mut buf = vec![0; len];
        let r = f(&mut buf);
        self.0.push_back(buf);
        r
    }
}

impl Device for Pipe {
    type RxToken<'a> = PipeRx;
    type TxToken<'a> = PipeTx<'a>;

    fn receive(
        &mut self,
        _: smoltcp::time::Instant,
    ) -> Option<(Self::RxToken<'_>, Self::TxToken<'_>)> {
        let p = self.inbound.pop_front()?;
        Some((PipeRx(p), PipeTx(&mut self.outbound)))
    }

    fn transmit(&mut self, _: smoltcp::time::Instant) -> Option<Self::TxToken<'_>> {
        Some(PipeTx(&mut self.outbound))
    }

    fn capabilities(&self) -> DeviceCapabilities {
        let mut c = DeviceCapabilities::default();
        c.medium = Medium::Ip;
        c.max_transmission_unit = self.mtu;
        c
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fail {
    /// the name did not resolve inside the tunnel
    Dns,
    /// no answer / refused / no route
    Connect,
    /// the tunnel is not running
    Down,
}

enum Target {
    Ip(IpAddr),
    Host(String),
}

struct Opened {
    to_net: mpsc::Sender<Vec<u8>>,
    from_net: mpsc::Receiver<Vec<u8>>,
}

struct Connect {
    target: Target,
    port: u16,
    reply: oneshot::Sender<Result<Opened, Fail>>,
}

struct Conn {
    reply: Option<oneshot::Sender<Result<Opened, Fail>>>,
    started: Instant,
    /// what the browser sent and the socket has not taken yet
    from_client: mpsc::Receiver<Vec<u8>>,
    pending: Vec<u8>,
    client_done: bool,
    to_client: Option<mpsc::Sender<Vec<u8>>>,
    /// the browser side, handed over once the connection is open
    handoff: Option<Opened>,
}

struct Lookup {
    query: dns::QueryHandle,
    v6_next: bool,
    host: String,
    port: u16,
    started: Instant,
    reply: oneshot::Sender<Result<Opened, Fail>>,
}

/// A running tunnel: send it connections, drop it (or `stop`) to end it.
#[derive(Clone)]
struct Stack {
    cmd: mpsc::Sender<Connect>,
    stop: Arc<Notify>,
    status: Arc<Mutex<Status>>,
    /// connections nudge the stack through this when they have data or room again
    wake: Arc<Notify>,
}

impl Stack {
    fn start(rt: &tokio::runtime::Handle, cfg: Config) -> Stack {
        let (tx, rx) = mpsc::channel(64);
        let stop = Arc::new(Notify::new());
        let status = Arc::new(Mutex::new(Status {
            state: State::Connecting,
            ..Status::default()
        }));
        let wake = Arc::new(Notify::new());
        let (st, sp, wk) = (status.clone(), stop.clone(), wake.clone());
        rt.spawn(async move {
            if let Err(e) = run(cfg, rx, sp, st.clone(), wk).await {
                let mut s = st.lock().unwrap();
                s.state = State::Failed;
                s.error = Some(e);
            }
        });
        Stack {
            cmd: tx,
            stop,
            status,
            wake,
        }
    }

    async fn open(&self, target: Target, port: u16) -> Result<Opened, Fail> {
        let (reply, rx) = oneshot::channel();
        self.cmd
            .send(Connect {
                target,
                port,
                reply,
            })
            .await
            .map_err(|_| Fail::Down)?;
        rx.await.unwrap_or(Err(Fail::Down))
    }

    fn shut(&self) {
        self.stop.notify_one();
        let mut s = self.status.lock().unwrap();
        s.state = State::Off;
    }
}

async fn resolve_endpoint(endpoint: &str) -> Result<SocketAddr, String> {
    let mut found: Vec<SocketAddr> = tokio::net::lookup_host(endpoint)
        .await
        .map_err(|_| format!("Не нашёл сервер WireGuard «{endpoint}»"))?
        .collect();
    // IPv4 first: more networks have it
    found.sort_by_key(|a| a.is_ipv6());
    found
        .into_iter()
        .next()
        .ok_or_else(|| format!("Не нашёл сервер WireGuard «{endpoint}»"))
}

fn ip_to_smol(ip: IpAddr) -> IpAddress {
    match ip {
        IpAddr::V4(v) => IpAddress::Ipv4(v),
        IpAddr::V6(v) => IpAddress::Ipv6(v),
    }
}

/// The tunnel's loop: UDP from the server, connections from the browser, timers.
async fn run(
    cfg: Config,
    mut cmds: mpsc::Receiver<Connect>,
    stop: Arc<Notify>,
    status: Arc<Mutex<Status>>,
    wake: Arc<Notify>,
) -> Result<(), String> {
    let server = resolve_endpoint(&cfg.endpoint).await?;
    let bind: SocketAddr = if server.is_ipv6() {
        (Ipv6Addr::UNSPECIFIED, 0).into()
    } else {
        (Ipv4Addr::UNSPECIFIED, 0).into()
    };
    let udp = UdpSocket::bind(bind)
        .await
        .map_err(|e| format!("Не открылся UDP-порт для WireGuard: {e}"))?;
    udp.connect(server)
        .await
        .map_err(|e| format!("Сервер WireGuard недоступен: {e}"))?;

    let mut index = [0u8; 4];
    let _ = getrandom::getrandom(&mut index);
    let mut tunn = Tunn::new(
        x25519::StaticSecret::from(cfg.private_key),
        x25519::PublicKey::from(cfg.peer_public),
        cfg.preshared,
        cfg.keepalive,
        u32::from_le_bytes(index) >> 8,
        None,
    )
    .map_err(|e| format!("Ключи WireGuard не подошли: {e}"))?;

    let mut pipe = Pipe {
        inbound: VecDeque::new(),
        outbound: VecDeque::new(),
        mtu: cfg.mtu,
    };
    let now = smoltcp::time::Instant::now;
    let mut iface = Interface::new(IfaceConfig::new(HardwareAddress::Ip), &mut pipe, now());
    iface.update_ip_addrs(|addrs| {
        for (ip, prefix) in &cfg.addresses {
            let _ = addrs.push(IpCidr::new(ip_to_smol(*ip), *prefix));
        }
    });
    // everything goes into the tunnel: on an IP medium the "gateway" is only a marker
    if let Some(v4) = cfg.v4() {
        let _ = iface.routes_mut().add_default_ipv4_route(v4);
    }
    if let Some(v6) = cfg.v6() {
        let _ = iface.routes_mut().add_default_ipv6_route(v6);
    }
    let mut sockets = SocketSet::new(vec![]);
    let dns_server = cfg
        .dns
        .iter()
        .find(|d| d.is_ipv4() == cfg.v4().is_some())
        .copied()
        .unwrap_or(IpAddr::V4(FALLBACK_DNS));
    let dns_handle = sockets.add(dns::Socket::new(
        &[ip_to_smol(dns_server)],
        (0..16).map(|_| None).collect::<Vec<_>>(),
    ));

    let mut conns: HashMap<SocketHandle, Conn> = HashMap::new();
    let mut lookups: Vec<Lookup> = Vec::new();
    // a random start: a tunnel started again must not reuse the ports of the previous one, which the
    // server may still remember
    let mut next_port: u16 = 20000 + u16::from_le_bytes([index[0], index[1]]) % 40000;
    let mut out = vec![0u8; 65536];
    let mut inb = vec![0u8; 65536];
    let mut last_tick = Instant::now();

    // say hello at once, so the status shows the server's answer before the first page loads
    if let TunnResult::WriteToNetwork(p) = tunn.format_handshake_initiation(&mut out, false) {
        let _ = udp.send(p).await;
    }

    loop {
        // smoltcp ⇄ tunnel, then the connections, until nothing moves
        for _ in 0..8 {
            iface.poll(now(), &mut pipe, &mut sockets);
            let mut sent = false;
            while let Some(p) = pipe.outbound.pop_front() {
                sent = true;
                if let TunnResult::WriteToNetwork(w) = tunn.encapsulate(&p, &mut out) {
                    let _ = udp.send(w).await;
                }
            }
            let moved = service(
                &mut iface,
                &mut sockets,
                &mut conns,
                &mut lookups,
                dns_handle,
                &mut next_port,
                &cfg,
            );
            if !moved && !sent {
                break;
            }
        }
        {
            let (hs, _, _, _, _) = tunn.stats();
            let mut s = status.lock().unwrap();
            if hs.is_some() {
                s.state = State::Up;
            }
            s.handshake_ago = hs.map(|d| d.as_secs());
        }
        let delay = iface
            .poll_delay(now(), &sockets)
            .map(|d| Duration::from_micros(d.total_micros()))
            .unwrap_or(TIMER_TICK)
            .min(TIMER_TICK);

        tokio::select! {
            _ = stop.notified() => return Ok(()),
            r = udp.recv(&mut inb) => {
                let Ok(n) = r else { continue };
                status.lock().unwrap().rx += n as u64;
                let mut res = tunn.decapsulate(Some(server.ip()), &inb[..n], &mut out);
                loop {
                    match res {
                        TunnResult::WriteToNetwork(w) => {
                            status.lock().unwrap().tx += w.len() as u64;
                            let _ = udp.send(w).await;
                            // more may be queued (packets waiting for the handshake)
                            res = tunn.decapsulate(None, &[], &mut out);
                        }
                        TunnResult::WriteToTunnelV4(p, _) | TunnResult::WriteToTunnelV6(p, _) => {
                            if !p.is_empty() {
                                pipe.inbound.push_back(p.to_vec());
                            }
                            break;
                        }
                        TunnResult::Done | TunnResult::Err(_) => break,
                    }
                }
            }
            c = cmds.recv() => {
                let Some(c) = c else { return Ok(()) };
                match c.target {
                    Target::Ip(ip) => open_tcp(&mut iface, &mut sockets, &mut conns, &mut next_port, ip, c.port, c.reply),
                    Target::Host(host) => {
                        if let Ok(ip) = host.parse::<IpAddr>() {
                            open_tcp(&mut iface, &mut sockets, &mut conns, &mut next_port, ip, c.port, c.reply);
                        } else {
                            let v6_only = cfg.v4().is_none();
                            let ty = if v6_only { DnsQueryType::Aaaa } else { DnsQueryType::A };
                            match sockets.get_mut::<dns::Socket>(dns_handle).start_query(iface.context(), &host, ty) {
                                Ok(query) => lookups.push(Lookup {
                                    query,
                                    v6_next: !v6_only && cfg.v6().is_some(),
                                    host,
                                    port: c.port,
                                    started: Instant::now(),
                                    reply: c.reply,
                                }),
                                Err(_) => { let _ = c.reply.send(Err(Fail::Dns)); }
                            }
                        }
                    }
                }
            }
            _ = wake.notified() => {}
            _ = tokio::time::sleep(delay) => {}
        }

        if last_tick.elapsed() >= TIMER_TICK {
            last_tick = Instant::now();
            match tunn.update_timers(&mut out) {
                TunnResult::WriteToNetwork(w) => {
                    let _ = udp.send(w).await;
                }
                // no handshake for a long time: start again when something needs the tunnel
                TunnResult::Err(WireGuardError::ConnectionExpired)
                    if !conns.is_empty() || !lookups.is_empty() =>
                {
                    if let TunnResult::WriteToNetwork(w) =
                        tunn.format_handshake_initiation(&mut out, false)
                    {
                        let _ = udp.send(w).await;
                    }
                }
                _ => {}
            }
        }
    }
}

fn open_tcp(
    iface: &mut Interface,
    sockets: &mut SocketSet<'static>,
    conns: &mut HashMap<SocketHandle, Conn>,
    next_port: &mut u16,
    ip: IpAddr,
    port: u16,
    reply: oneshot::Sender<Result<Opened, Fail>>,
) {
    let mut sock = tcp::Socket::new(
        tcp::SocketBuffer::new(vec![0; TCP_RX]),
        tcp::SocketBuffer::new(vec![0; TCP_TX]),
    );
    sock.set_nagle_enabled(false);
    sock.set_keep_alive(Some(smoltcp::time::Duration::from_secs(30)));
    sock.set_timeout(Some(smoltcp::time::Duration::from_secs(120)));
    *next_port = if *next_port >= 65000 {
        20000
    } else {
        *next_port + 1
    };
    if sock
        .connect(iface.context(), (ip_to_smol(ip), port), *next_port)
        .is_err()
    {
        let _ = reply.send(Err(Fail::Connect));
        return;
    }
    let handle = sockets.add(sock);
    let (to_net, from_client) = mpsc::channel::<Vec<u8>>(16);
    let (to_client, from_net) = mpsc::channel::<Vec<u8>>(16);
    conns.insert(
        handle,
        Conn {
            reply: Some(reply),
            started: Instant::now(),
            from_client,
            pending: Vec::new(),
            client_done: false,
            to_client: Some(to_client),
            handoff: Some(Opened { to_net, from_net }),
        },
    );
}

/// Moves data between the sockets and the browser's connections. True if anything changed.
#[allow(clippy::too_many_arguments)]
fn service(
    iface: &mut Interface,
    sockets: &mut SocketSet<'static>,
    conns: &mut HashMap<SocketHandle, Conn>,
    lookups: &mut Vec<Lookup>,
    dns_handle: SocketHandle,
    next_port: &mut u16,
    cfg: &Config,
) -> bool {
    let mut moved = false;

    // finished name lookups open their connections
    let mut i = 0;
    while i < lookups.len() {
        let res = sockets
            .get_mut::<dns::Socket>(dns_handle)
            .get_query_result(lookups[i].query);
        match res {
            Err(dns::GetQueryResultError::Pending)
                if lookups[i].started.elapsed() < DNS_TIMEOUT =>
            {
                i += 1;
            }
            Ok(addrs) if !addrs.is_empty() => {
                let l = lookups.swap_remove(i);
                let ip = match addrs[0] {
                    IpAddress::Ipv4(v) => IpAddr::V4(v),
                    IpAddress::Ipv6(v) => IpAddr::V6(v),
                };
                open_tcp(iface, sockets, conns, next_port, ip, l.port, l.reply);
                moved = true;
            }
            other => {
                let mut l = lookups.swap_remove(i);
                if let Err(dns::GetQueryResultError::Pending) = other {
                    sockets
                        .get_mut::<dns::Socket>(dns_handle)
                        .cancel_query(l.query);
                }
                // no IPv4 address: try IPv6 when the tunnel has it
                if l.v6_next && cfg.v6().is_some() {
                    if let Ok(q) = sockets.get_mut::<dns::Socket>(dns_handle).start_query(
                        iface.context(),
                        &l.host,
                        DnsQueryType::Aaaa,
                    ) {
                        l.query = q;
                        l.v6_next = false;
                        l.started = Instant::now();
                        lookups.push(l);
                        continue;
                    }
                }
                let _ = l.reply.send(Err(Fail::Dns));
                moved = true;
            }
        }
    }

    let mut done = Vec::new();
    for (&h, c) in conns.iter_mut() {
        let s = sockets.get_mut::<tcp::Socket>(h);
        if let Some(reply) = c.reply.take() {
            match s.state() {
                tcp::State::Established => {
                    let opened = c.handoff.take().expect("handoff once");
                    if reply.send(Ok(opened)).is_err() {
                        s.abort();
                    }
                    moved = true;
                }
                tcp::State::Closed | tcp::State::TimeWait => {
                    let _ = reply.send(Err(Fail::Connect));
                    done.push(h);
                    continue;
                }
                _ if c.started.elapsed() > CONNECT_TIMEOUT => {
                    let _ = reply.send(Err(Fail::Connect));
                    s.abort();
                    done.push(h);
                    continue;
                }
                _ => {
                    c.reply = Some(reply);
                    continue;
                }
            }
        }

        // browser → server
        loop {
            if c.pending.is_empty() {
                if c.client_done {
                    break;
                }
                match c.from_client.try_recv() {
                    Ok(v) => c.pending = v,
                    Err(mpsc::error::TryRecvError::Empty) => break,
                    Err(mpsc::error::TryRecvError::Disconnected) => {
                        c.client_done = true;
                        s.close();
                        moved = true;
                        break;
                    }
                }
            }
            if !s.can_send() {
                break;
            }
            match s.send_slice(&c.pending) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    c.pending.drain(..n);
                    moved = true;
                }
            }
        }

        // server → browser (what the browser has not taken stays in the socket: its window closes)
        let mut gone = false;
        while s.can_recv() {
            let Some(tx) = &c.to_client else { break };
            match tx.try_reserve() {
                Ok(permit) => {
                    let mut buf = Vec::new();
                    let _ = s.recv(|b| {
                        let n = b.len().min(CHUNK);
                        buf.extend_from_slice(&b[..n]);
                        (n, ())
                    });
                    if buf.is_empty() {
                        break;
                    }
                    permit.send(buf);
                    moved = true;
                }
                Err(mpsc::error::TrySendError::Full(_)) => break,
                Err(mpsc::error::TrySendError::Closed(_)) => {
                    s.abort();
                    gone = true;
                    break;
                }
            }
        }
        if gone {
            c.to_client = None;
        }
        // the server closed its side and everything was handed over
        if !s.may_recv() && !s.can_recv() && c.to_client.is_some() {
            c.to_client = None;
            moved = true;
        }
        if s.state() == tcp::State::Closed {
            done.push(h);
        }
    }
    for h in done {
        conns.remove(&h);
        sockets.remove(h);
    }
    moved
}

// ---------- SOCKS5 for the browser ----------

async fn socks(mut c: TcpStream, stack: Option<Stack>) {
    let _ = c.set_nodelay(true);
    let mut head = [0u8; 2];
    if c.read_exact(&mut head).await.is_err() || head[0] != 5 {
        return;
    }
    let mut methods = vec![0u8; head[1] as usize];
    if c.read_exact(&mut methods).await.is_err() || !methods.contains(&0) {
        let _ = c.write_all(&[5, 0xff]).await;
        return;
    }
    if c.write_all(&[5, 0]).await.is_err() {
        return;
    }
    let mut req = [0u8; 4];
    if c.read_exact(&mut req).await.is_err() || req[0] != 5 {
        return;
    }
    let target = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            if c.read_exact(&mut a).await.is_err() {
                return;
            }
            Target::Ip(IpAddr::from(a))
        }
        4 => {
            let mut a = [0u8; 16];
            if c.read_exact(&mut a).await.is_err() {
                return;
            }
            Target::Ip(IpAddr::from(a))
        }
        3 => {
            let mut n = [0u8; 1];
            if c.read_exact(&mut n).await.is_err() {
                return;
            }
            let mut name = vec![0u8; n[0] as usize];
            if c.read_exact(&mut name).await.is_err() {
                return;
            }
            Target::Host(String::from_utf8_lossy(&name).into_owned())
        }
        _ => return,
    };
    let mut port = [0u8; 2];
    if c.read_exact(&mut port).await.is_err() {
        return;
    }
    let port = u16::from_be_bytes(port);
    // only CONNECT (TCP): the browser needs nothing else
    if req[1] != 1 {
        let _ = c.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await;
        return;
    }
    let Some(stack) = stack else {
        let _ = c.write_all(&[5, 1, 0, 1, 0, 0, 0, 0, 0, 0]).await;
        return;
    };
    let opened = tokio::time::timeout(CONNECT_TIMEOUT + DNS_TIMEOUT, stack.open(target, port))
        .await
        .unwrap_or(Err(Fail::Connect));
    let Opened {
        to_net,
        mut from_net,
    } = match opened {
        Ok(o) => o,
        Err(f) => {
            let code = match f {
                Fail::Dns => 4,
                Fail::Connect => 5,
                Fail::Down => 1,
            };
            let _ = c.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await;
            return;
        }
    };
    if c.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await.is_err() {
        return;
    }
    let wake = stack.wake.clone();
    let (mut rd, mut wr) = c.into_split();
    let w1 = wake.clone();
    let up = async move {
        let mut buf = vec![0u8; CHUNK];
        loop {
            match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if to_net.send(buf[..n].to_vec()).await.is_err() {
                        break;
                    }
                    w1.notify_one();
                }
            }
        }
        drop(to_net);
        w1.notify_one();
    };
    let down = async move {
        while let Some(v) = from_net.recv().await {
            // room again in the channel: the stack may hand over more
            wake.notify_one();
            if wr.write_all(&v).await.is_err() {
                break;
            }
        }
        let _ = wr.shutdown().await;
        wake.notify_one();
    };
    tokio::join!(up, down);
}

// ---------- tunnels of the accounts ----------

struct Entry {
    port: u16,
    config: Option<Config>,
    stack: Arc<Mutex<Option<Stack>>>,
}

fn table() -> &'static Mutex<HashMap<String, Entry>> {
    static T: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

/// Starts (or keeps, or replaces) the account's tunnel and returns the local SOCKS5 port its browser
/// uses. The port stays the same for the whole run of the app, whatever the config: the browser takes
/// its proxy once, when it starts.
pub fn ensure(rt: &tokio::runtime::Handle, id: &str, cfg: &Config) -> Result<u16, String> {
    let mut t = table().lock().unwrap();
    if let Some(e) = t.get_mut(id) {
        if e.config.as_ref() != Some(cfg) || e.stack.lock().unwrap().is_none() {
            let mut slot = e.stack.lock().unwrap();
            if let Some(old) = slot.take() {
                old.shut();
            }
            *slot = Some(Stack::start(rt, cfg.clone()));
            e.config = Some(cfg.clone());
        }
        return Ok(e.port);
    }
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|e| format!("Не удалось открыть локальный порт для WireGuard: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let stack = Arc::new(Mutex::new(Some(Stack::start(rt, cfg.clone()))));
    let slot = stack.clone();
    rt.spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else {
            return;
        };
        loop {
            let Ok((c, from)) = listener.accept().await else {
                continue;
            };
            // the port is on 127.0.0.1 only; a connection from elsewhere is not ours
            if !from.ip().is_loopback() {
                continue;
            }
            let current = slot.lock().unwrap().clone();
            tokio::spawn(socks(c, current));
        }
    });
    t.insert(
        id.to_string(),
        Entry {
            port,
            config: Some(cfg.clone()),
            stack,
        },
    );
    Ok(port)
}

/// Ends the account's tunnel. Its port stays and refuses every connection.
pub fn stop(id: &str) {
    if let Some(e) = table().lock().unwrap().get_mut(id) {
        if let Some(s) = e.stack.lock().unwrap().take() {
            s.shut();
        }
        e.config = None;
    }
}

pub fn status(id: &str) -> Status {
    table()
        .lock()
        .unwrap()
        .get(id)
        .and_then(|e| {
            e.stack
                .lock()
                .unwrap()
                .as_ref()
                .map(|s| s.status.lock().unwrap().clone())
        })
        .unwrap_or_default()
}

/// Tries a config before it is saved: a tunnel of its own, a connection to web.max.ru through it.
/// Returns how long the connection took, in milliseconds.
pub async fn check(cfg: Config) -> Result<u64, String> {
    check_target(cfg, Target::Host(CHECK_HOST.into()), 443).await
}

async fn check_target(cfg: Config, target: Target, port: u16) -> Result<u64, String> {
    let stack = Stack::start(&tokio::runtime::Handle::current(), cfg);
    let t0 = Instant::now();
    let res = tokio::time::timeout(Duration::from_secs(15), stack.open(target, port)).await;
    let status = stack.status.lock().unwrap().clone();
    stack.shut();
    match res {
        Ok(Ok(_)) => Ok(t0.elapsed().as_millis() as u64),
        _ if status.state == State::Failed => {
            Err(status.error.unwrap_or_else(|| "Туннель не запустился".into()))
        }
        _ if status.handshake_ago.is_none() => Err(
            "Сервер WireGuard не ответил. Проверьте Endpoint и ключи; если сеть закрывает UDP, туннель не поднимется."
                .into(),
        ),
        Ok(Err(Fail::Dns)) => Err("Туннель поднят, но DNS в нём не отвечает (строка DNS в конфиге).".into()),
        _ => Err(format!("Туннель поднят, но {CHECK_HOST} через него не открывается.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONF: &str = "[Interface]\nPrivateKey = yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=\nAddress = 10.8.0.2/32, fd00::2/128\nDNS = 1.1.1.1, example.lan\nMTU = 1380\n\n[Peer]\nPublicKey = xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=\n# comment\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn.example.com:51820\nPersistentKeepalive = 25\n";

    #[test]
    fn parses_wg_quick_config() {
        let c = parse(CONF).unwrap();
        assert_eq!(c.endpoint, "vpn.example.com:51820");
        assert_eq!(c.mtu, 1380);
        assert_eq!(c.keepalive, Some(25));
        assert_eq!(c.dns, vec!["1.1.1.1".parse::<IpAddr>().unwrap()]);
        assert_eq!(c.v4(), Some(Ipv4Addr::new(10, 8, 0, 2)));
        assert!(c.v6().is_some());
        assert_eq!(c.summary().address, "10.8.0.2/32, fd00::2/128");
    }

    #[test]
    fn explains_what_is_missing() {
        assert!(parse("").unwrap_err().contains("PrivateKey"));
        let no_peer = CONF.split("[Peer]").next().unwrap();
        assert!(parse(no_peer).unwrap_err().contains("[Peer]"));
        let bad_key = CONF.replace("yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=", "abc");
        assert!(parse(&bad_key).unwrap_err().contains("PrivateKey"));
        let no_port = CONF.replace("vpn.example.com:51820", "vpn.example.com");
        assert!(parse(&no_port).unwrap_err().contains("порт"));
    }

    /// A WireGuard server in the test: boringtun + smoltcp with an echo service on 10.8.0.1:7 and a
    /// DNS server on 10.8.0.1:53 that answers every name with 10.8.0.1.
    async fn fake_server(server_secret: [u8; 32], client_public: [u8; 32]) -> SocketAddr {
        let udp = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = udp.local_addr().unwrap();
        tokio::spawn(async move {
            let mut tunn = Tunn::new(
                x25519::StaticSecret::from(server_secret),
                x25519::PublicKey::from(client_public),
                None,
                None,
                7,
                None,
            )
            .unwrap();
            let mut pipe = Pipe {
                inbound: VecDeque::new(),
                outbound: VecDeque::new(),
                mtu: 1420,
            };
            let now = smoltcp::time::Instant::now;
            let mut iface = Interface::new(IfaceConfig::new(HardwareAddress::Ip), &mut pipe, now());
            iface.update_ip_addrs(|a| {
                let _ = a.push(IpCidr::new(IpAddress::v4(10, 8, 0, 1), 24));
            });
            let mut sockets = SocketSet::new(vec![]);
            let mut listeners = Vec::new();
            let add_listener = |sockets: &mut SocketSet<'static>| {
                let mut s = tcp::Socket::new(
                    tcp::SocketBuffer::new(vec![0; 65536]),
                    tcp::SocketBuffer::new(vec![0; 65536]),
                );
                s.listen(7).unwrap();
                sockets.add(s)
            };
            for _ in 0..4 {
                listeners.push(add_listener(&mut sockets));
            }
            let udp_dns = sockets.add(smoltcp::socket::udp::Socket::new(
                smoltcp::socket::udp::PacketBuffer::new(
                    vec![smoltcp::socket::udp::PacketMetadata::EMPTY; 8],
                    vec![0; 4096],
                ),
                smoltcp::socket::udp::PacketBuffer::new(
                    vec![smoltcp::socket::udp::PacketMetadata::EMPTY; 8],
                    vec![0; 4096],
                ),
            ));
            sockets
                .get_mut::<smoltcp::socket::udp::Socket>(udp_dns)
                .bind(53)
                .unwrap();
            let mut peer: Option<SocketAddr> = None;
            let mut out = vec![0u8; 65536];
            let mut inb = vec![0u8; 65536];
            loop {
                for _ in 0..4 {
                    iface.poll(now(), &mut pipe, &mut sockets);
                    // echo
                    for &h in &listeners {
                        let s = sockets.get_mut::<tcp::Socket>(h);
                        let room = s.send_capacity() - s.send_queue();
                        if s.can_recv() && room > 0 {
                            let data = s
                                .recv(|b| {
                                    let n = b.len().min(room);
                                    (n, b[..n].to_vec())
                                })
                                .unwrap();
                            s.send_slice(&data).unwrap();
                        }
                        if s.state() == tcp::State::CloseWait {
                            s.close();
                        }
                        if s.state() == tcp::State::Closed {
                            s.listen(7).unwrap();
                        }
                    }
                    // DNS: copy the question, answer with 10.8.0.1
                    let us = sockets.get_mut::<smoltcp::socket::udp::Socket>(udp_dns);
                    if let Ok((q, meta)) = us.recv() {
                        let mut a = q.to_vec();
                        a[2] = 0x81;
                        a[3] = 0x80;
                        a[7] = 1; // one answer
                        a.extend_from_slice(&[
                            0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 10, 8, 0, 1,
                        ]);
                        us.send_slice(&a, meta.endpoint).unwrap();
                    }
                    iface.poll(now(), &mut pipe, &mut sockets);
                    while let Some(p) = pipe.outbound.pop_front() {
                        if let (TunnResult::WriteToNetwork(w), Some(to)) =
                            (tunn.encapsulate(&p, &mut out), peer)
                        {
                            udp.send_to(w, to).await.unwrap();
                        }
                    }
                }
                tokio::select! {
                    r = udp.recv_from(&mut inb) => {
                        let (n, from) = r.unwrap();
                        peer = Some(from);
                        let mut res = tunn.decapsulate(Some(from.ip()), &inb[..n], &mut out);
                        loop {
                            match res {
                                TunnResult::WriteToNetwork(w) => {
                                    udp.send_to(w, from).await.unwrap();
                                    res = tunn.decapsulate(None, &[], &mut out);
                                }
                                TunnResult::WriteToTunnelV4(p, _) | TunnResult::WriteToTunnelV6(p, _) => {
                                    if !p.is_empty() { pipe.inbound.push_back(p.to_vec()); }
                                    break;
                                }
                                _ => break,
                            }
                        }
                    }
                    _ = tokio::time::sleep(Duration::from_millis(20)) => {
                        if let TunnResult::WriteToNetwork(w) = tunn.update_timers(&mut out) {
                            if let Some(to) = peer { udp.send_to(w, to).await.unwrap(); }
                        }
                    }
                }
            }
        });
        addr
    }

    fn keypair() -> ([u8; 32], [u8; 32]) {
        let mut s = [0u8; 32];
        getrandom::getrandom(&mut s).unwrap();
        let p = x25519::PublicKey::from(&x25519::StaticSecret::from(s));
        (s, *p.as_bytes())
    }

    fn conf_for(client_secret: [u8; 32], server_public: [u8; 32], endpoint: SocketAddr) -> Config {
        let b = base64::engine::general_purpose::STANDARD;
        parse(&format!(
            "[Interface]\nPrivateKey={}\nAddress=10.8.0.2/32\nDNS=10.8.0.1\n[Peer]\nPublicKey={}\nEndpoint={endpoint}\n",
            b.encode(client_secret),
            b.encode(server_public)
        ))
        .unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn browser_goes_through_the_tunnel() {
        let (server_s, server_p) = keypair();
        let (client_s, client_p) = keypair();
        let endpoint = fake_server(server_s, client_p).await;
        let cfg = conf_for(client_s, server_p, endpoint);

        // the check: a connection by name (DNS inside the tunnel) to the echo port
        let ms = check_target(cfg.clone(), Target::Host("echo.test".into()), 7).await;
        assert!(ms.is_ok(), "{ms:?}");

        // the browser's way: SOCKS5 on 127.0.0.1, a host name, data both ways, twice in parallel
        let port = ensure(&tokio::runtime::Handle::current(), "t1", &cfg).unwrap();
        let mut tasks = Vec::new();
        for n in 0..2u8 {
            tasks.push(tokio::spawn(async move {
                let mut c = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                    .await
                    .unwrap();
                c.write_all(&[5, 1, 0]).await.unwrap();
                let mut r = [0u8; 2];
                c.read_exact(&mut r).await.unwrap();
                assert_eq!(r, [5, 0]);
                let host = b"echo.test";
                let mut req = vec![5, 1, 0, 3, host.len() as u8];
                req.extend_from_slice(host);
                req.extend_from_slice(&7u16.to_be_bytes());
                c.write_all(&req).await.unwrap();
                let mut rep = [0u8; 10];
                c.read_exact(&mut rep).await.unwrap();
                assert_eq!(rep[1], 0, "SOCKS5 reply {rep:?}");
                // 300 KB: more than one socket buffer, so the flow control is exercised
                let data: Vec<u8> = (0..300_000u32).map(|i| (i as u8) ^ n).collect();
                let (mut rd, mut wr) = c.into_split();
                let send = data.clone();
                let w = tokio::spawn(async move {
                    wr.write_all(&send).await.unwrap();
                    wr
                });
                let mut got = vec![0u8; data.len()];
                rd.read_exact(&mut got).await.unwrap();
                let _wr = w.await.unwrap();
                assert!(got == data, "echo differs");
            }));
        }
        for t in tasks {
            tokio::time::timeout(Duration::from_secs(30), t)
                .await
                .unwrap()
                .unwrap();
        }
        assert_eq!(status("t1").state, State::Up);

        // stopped: the port stays but refuses, nothing goes around the tunnel
        stop("t1");
        let mut c = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .unwrap();
        c.write_all(&[5, 1, 0, 5, 1, 0, 1, 10, 8, 0, 1, 0, 7])
            .await
            .unwrap();
        let mut rep = [0u8; 12];
        c.read_exact(&mut rep).await.unwrap();
        assert_eq!(rep[3], 1, "refused while the tunnel is off: {rep:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn silent_server_is_explained() {
        let (_, server_p) = keypair();
        let (client_s, _) = keypair();
        // a UDP port where nobody answers
        let quiet = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let cfg = conf_for(client_s, server_p, quiet.local_addr().unwrap());
        let err = check(cfg).await.unwrap_err();
        assert!(err.contains("не ответил"), "{err}");
    }
}
