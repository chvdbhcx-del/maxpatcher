// Hivo Max: several Max (web.max.ru) accounts in one window.
//
// web.max.ru forbids being framed (X-Frame-Options: DENY, frame-ancestors 'none'), so unlike
// Hivogram (one iframe per account) every account here is a native child webview of the main
// window. Each account has its own browsing-data profile (cookies, localStorage, IndexedDB,
// Cache Storage, Service Workers): on Windows a WebView2 named profile inside the app's data
// directory (`profile_identifier`), elsewhere a separate data directory. Profiles live on disk
// and survive restarts, so the session stays signed in after a reboot.
//
// Only our two local pages get IPC: the rail (left strip) and the settings panel. The Max pages
// are remote and have no capability. The app itself never reads the user's files, and the Max
// pages get as little of the device as a messenger can work with (see guard.rs).
//
// Sleep mode (as in Hivogram, docs/ARCHITECTURE.md «Спящий режим»): only the active account, the
// last few used ones and accounts marked «Не усыплять» stay loaded; the rest are unloaded
// (about:blank) and woken in the background in turns to refresh their unread counters.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod guard;
mod update;

use guard::FilesMode;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder},
    webview::{
        DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse, WebviewBuilder,
    },
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewUrl,
    WindowEvent,
};
use tauri_plugin_notification::NotificationExt;

const APP_NAME: &str = "Hivo Max";
const MAX_URL: &str = "https://web.max.ru/";
const BLANK: &str = "about:blank";
const RAIL_LABEL: &str = "rail";
const PANEL_LABEL: &str = "panel";
const RAIL_WIDTH: f64 = 72.0;
const ACCOUNT_PREFIX: &str = "acc-";
const MAX_ACCOUNTS: usize = 30;
/// How long a sleeping account stays loaded for a background check.
const CHECK_SECS: u64 = 75;
/// Sleeping accounts checked per cycle.
const CHECK_BATCH: usize = 2;

/// Hosts a Max page may navigate to inside its own webview (sign-in, CDN, VK ID).
/// Anything else opens in the system browser.
const ALLOWED_HOSTS: &[&str] = &[
    "max.ru",
    "oneme.ru",
    "vk.ru",
    "vk.com",
    "vkontakte.ru",
    "ok.ru",
    "okcdn.ru",
    "mycdn.me",
    "vkuser.net",
    "userapi.com",
    "mail.ru",
    "gosuslugi.ru",
];

#[derive(Clone, Serialize, Deserialize)]
struct Account {
    /// 32 hex chars = the 16-byte profile identifier.
    id: String,
    name: String,
    color: String,
    /// Never put to sleep.
    #[serde(default)]
    keep_awake: bool,
}

/// Settings shared by all accounts.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
struct Settings {
    files: FilesMode,
    sleep: bool,
    /// Last used accounts kept loaded besides the active one.
    keep_recent: u32,
    /// An account not used for this long falls asleep.
    sleep_after_min: u32,
    /// Sleeping accounts are checked this often.
    check_every_min: u32,
    /// Page zoom for every Max page, percent.
    zoom: u32,
    notifications: bool,
    autostart: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            files: FilesMode::Picker,
            sleep: true,
            keep_recent: 3,
            sleep_after_min: 10,
            check_every_min: 10,
            zoom: 100,
            notifications: true,
            autostart: false,
        }
    }
}

impl Settings {
    fn clamp(mut self) -> Self {
        self.keep_recent = self.keep_recent.min(20);
        self.sleep_after_min = self.sleep_after_min.clamp(1, 24 * 60);
        self.check_every_min = self.check_every_min.clamp(2, 24 * 60);
        self.zoom = self.zoom.clamp(50, 200);
        self
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    accounts: Vec<Account>,
    active: Option<String>,
    #[serde(default)]
    settings: Settings,
}

/// What only lives while the app runs.
struct Live {
    /// When the user last had it open (or it was loaded at start); `None` = not in this run.
    last_used: Option<Instant>,
    asleep: bool,
    /// Loaded for a background check until then.
    wake_until: Option<Instant>,
    last_check: Option<Instant>,
    /// Wall-clock time of the last fresh unread counter (shown as «проверено в …»).
    checked_at: Option<u64>,
}

#[derive(Default)]
struct State {
    store: Mutex<Store>,
    unread: Mutex<HashMap<String, u32>>,
    live: Mutex<HashMap<String, Live>>,
    update: Mutex<Option<update::Update>>,
    panel_open: Mutex<bool>,
    last_cycle: Mutex<Option<Instant>>,
    /// One webview is built at a time, so two clicks never build the same label twice.
    building: Mutex<()>,
}

#[derive(Clone, Serialize)]
struct AccountView {
    id: String,
    name: String,
    color: String,
    unread: u32,
    keep_awake: bool,
    asleep: bool,
    checking: bool,
    checked_at: Option<u64>,
}

#[derive(Clone, Serialize)]
struct Snapshot {
    accounts: Vec<AccountView>,
    active: Option<String>,
    update: Option<update::Update>,
    settings: Settings,
    panel_open: bool,
    version: String,
    build: u64,
}

const COLORS: &[&str] = &[
    "#f7891f", "#e5574d", "#7b61ff", "#2a9df4", "#22b07d", "#d1499b", "#00a7b5", "#8a6a4f",
];

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

// ---------- storage ----------

fn store_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data dir")
        .join("accounts.json")
}

/// Shared WebView2 data directory; named profiles live inside it (Windows).
fn webview_root<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .expect("no app local data dir")
        .join("webview")
}

/// Per-account data directory on systems without WebView2 profiles.
#[cfg(not(windows))]
fn profile_dir<R: Runtime>(app: &AppHandle<R>, id: &str) -> PathBuf {
    app.path()
        .app_local_data_dir()
        .expect("no app local data dir")
        .join("profiles")
        .join(id)
}

fn load_store<R: Runtime>(app: &AppHandle<R>) -> Store {
    let path = store_path(app);
    let read =
        |p: &PathBuf| -> Option<Store> { serde_json::from_slice(&std::fs::read(p).ok()?).ok() };
    let mut store = read(&path)
        .or_else(|| read(&path.with_extension("json.bak")))
        .unwrap_or_default();
    store.settings = store.settings.clone().clamp();
    store
}

fn save_store<R: Runtime>(app: &AppHandle<R>, store: &Store) {
    let path = store_path(app);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(data) = serde_json::to_vec_pretty(store) else {
        return;
    };
    // Write to a temp file, keep the previous copy as .bak, then swap.
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, &data).is_err() {
        return;
    }
    if path.exists() {
        let _ = std::fs::copy(&path, path.with_extension("json.bak"));
    }
    let _ = std::fs::rename(&tmp, &path);
}

fn new_id() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::getrandom(&mut bytes).is_err() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        bytes = (nanos ^ ((std::process::id() as u128) << 64)).to_le_bytes();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg_attr(not(windows), allow(dead_code))]
fn id_bytes(id: &str) -> Option<[u8; 16]> {
    if id.len() != 32 {
        return None;
    }
    let mut out = [0u8; 16];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(id.get(i * 2..i * 2 + 2)?, 16).ok()?;
    }
    Some(out)
}

fn settings<R: Runtime>(app: &AppHandle<R>) -> Settings {
    app.state::<State>().store.lock().unwrap().settings.clone()
}

// ---------- webviews ----------

/// Demo mode for screenshots (`HIVOMAX_DEMO=1`): accounts show a local demo page with made-up
/// chats instead of web.max.ru, nothing goes to the network.
fn demo() -> bool {
    std::env::var("HIVOMAX_DEMO").is_ok_and(|v| v == "1")
}

/// The page an awake account shows.
fn account_url<R: Runtime>(app: &AppHandle<R>, id: &str) -> Url {
    if demo() {
        if let Some(Ok(mut u)) = app.get_webview(RAIL_LABEL).map(|w| w.url()) {
            u.set_path("/demo.html");
            u.set_fragment(Some(id));
            return u;
        }
    }
    MAX_URL.parse().expect("valid url")
}

fn label_of(id: &str) -> String {
    format!("{ACCOUNT_PREFIX}{id}")
}

fn host_allowed(url: &Url) -> bool {
    match url.scheme() {
        "http" | "https" => {}
        // about:blank, blob:, data: and the like stay inside the page.
        _ => return true,
    }
    let Some(host) = url.host_str() else {
        return true;
    };
    ALLOWED_HOSTS
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// Opens a link in the default browser. Only http(s), so a page cannot launch programs.
fn open_external(url: &Url) {
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let s = url.as_str().to_string();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &s])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&s).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(&s).spawn();
    }
}

/// "(3) MAX", "MAX (3)" → 3.
fn parse_unread(title: &str) -> u32 {
    if let Some(start) = title.find('(') {
        if let Some(end) = title[start + 1..].find(')') {
            let inner: String = title[start + 1..start + 1 + end]
                .chars()
                .filter(|c| c.is_ascii_digit())
                .collect();
            if let Ok(n) = inner.parse() {
                return n;
            }
        }
    }
    0
}

fn window_size<R: Runtime>(app: &AppHandle<R>) -> Option<LogicalSize<f64>> {
    let window = app.get_window("main")?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    (size.width >= 1.0 && size.height >= 1.0).then_some(size)
}

fn content_bounds<R: Runtime>(app: &AppHandle<R>) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let size = window_size(app).unwrap_or(LogicalSize::new(1280.0, 820.0));
    (
        LogicalPosition::new(RAIL_WIDTH, 0.0),
        LogicalSize::new((size.width - RAIL_WIDTH).max(100.0), size.height.max(100.0)),
    )
}

fn layout<R: Runtime>(app: &AppHandle<R>) {
    let Some(size) = window_size(app) else {
        return; // minimized
    };
    if let Some(rail) = app.get_webview(RAIL_LABEL) {
        let _ = rail.set_position(LogicalPosition::new(0.0, 0.0));
        let _ = rail.set_size(LogicalSize::new(RAIL_WIDTH, size.height));
    }
    let (pos, sz) = content_bounds(app);
    for (label, webview) in app.webviews() {
        if label.starts_with(ACCOUNT_PREFIX) || label == PANEL_LABEL {
            let _ = webview.set_position(pos);
            let _ = webview.set_size(sz);
        }
    }
}

fn local_page<R: Runtime>(app: &AppHandle<R>, label: &str, page: &str) -> WebviewBuilder<R> {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut b =
        WebviewBuilder::new(label, WebviewUrl::App(page.into())).disable_drag_drop_handler();
    // Same WebView2 environment as the accounts: one browser process for everything.
    #[cfg(windows)]
    {
        b = b.data_directory(webview_root(app));
    }
    #[cfg(not(windows))]
    let _ = app;
    b
}

fn permission<R: Runtime>(webview: &Webview<R>, kind: PermissionKind) -> PermissionResponse {
    if kind == PermissionKind::Notifications && !settings(webview.app_handle()).notifications {
        return PermissionResponse::Deny;
    }
    guard::permission(kind)
}

/// Registers an account in the live table. A sleeping account gets no webview until it wakes.
fn ensure_live<R: Runtime>(app: &AppHandle<R>, id: &str, asleep: bool) {
    app.state::<State>()
        .live
        .lock()
        .unwrap()
        .entry(id.to_string())
        .or_insert(Live {
            last_used: (!asleep).then(Instant::now),
            asleep,
            wake_until: None,
            last_check: None,
            checked_at: None,
        });
}

/// Builds the account's webview on first load. Sleeping accounts are only registered.
fn create_account_webview<R: Runtime>(app: &AppHandle<R>, id: &str, visible: bool, asleep: bool) {
    ensure_live(app, id, asleep);
    if asleep {
        return;
    }
    let label = label_of(id);
    let state = app.state::<State>();
    let _building = state.building.lock().unwrap();
    if app.get_webview(&label).is_some() {
        return;
    }
    let Some(window) = app.get_window("main") else {
        return;
    };
    let url = account_url(app, id);
    let settings = settings(app);
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .initialization_script_for_all_frames(guard::init_script(settings.files))
        .on_permission_request(|webview, kind| permission(&webview, kind))
        .on_download(|webview, event| match event {
            DownloadEvent::Requested { destination, .. } => {
                match download_target(webview.app_handle(), destination) {
                    Some(path) => {
                        *destination = path;
                        true
                    }
                    None => false,
                }
            }
            _ => true,
        })
        // HTML5 drag-and-drop of files into a chat, like in a browser.
        .disable_drag_drop_handler()
        .on_navigation(|url| {
            if demo() || host_allowed(url) {
                true
            } else {
                open_external(url);
                false
            }
        })
        .on_new_window(|url, _features| {
            if host_allowed(&url) && url.host_str().is_some_and(|h| !h.ends_with("max.ru")) {
                // VK ID / Gosuslugi sign-in popups: same profile, inside the app.
                NewWindowResponse::Allow
            } else {
                open_external(&url);
                NewWindowResponse::Deny
            }
        })
        .on_document_title_changed({
            let id = id.to_string();
            move |webview: Webview<R>, title: String| on_title(webview.app_handle(), &id, &title)
        });

    #[cfg(windows)]
    {
        builder = builder.data_directory(webview_root(app));
        if let Some(bytes) = id_bytes(id) {
            builder = builder.profile_identifier(bytes);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = webview_root(app);
        builder = builder.data_directory(profile_dir(app, id));
    }

    let (pos, size) = content_bounds(app);
    match window.add_child(builder, pos, size) {
        Ok(webview) => {
            if !visible {
                let _ = webview.hide();
            }
            if settings.zoom != 100 {
                let _ = webview.set_zoom(settings.zoom as f64 / 100.0);
            }
        }
        Err(e) => eprintln!("cannot create webview for {id}: {e}"),
    }
}

fn on_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) {
    let state = app.state::<State>();
    {
        let live = state.live.lock().unwrap();
        // An unloaded page says nothing about the account: keep its last known counter.
        if live.get(id).is_none_or(|l| l.asleep) || title.is_empty() || title == BLANK {
            return;
        }
    }
    let n = parse_unread(title);
    let previous = state.unread.lock().unwrap().insert(id.to_string(), n);
    let checking = {
        let mut live = state.live.lock().unwrap();
        let l = live.get_mut(id);
        let checking = l
            .as_ref()
            .is_some_and(|l| l.wake_until.is_some_and(|t| t > Instant::now()));
        if let Some(l) = l {
            l.checked_at = Some(now_secs());
        }
        checking
    };
    // A background check found new messages: one summary toast per account
    // (a loaded Max page shows its own notifications).
    if checking && n > previous.unwrap_or(0) && settings(app).notifications {
        let name = state
            .store
            .lock()
            .unwrap()
            .accounts
            .iter()
            .find(|a| a.id == id)
            .map(|a| a.name.clone())
            .unwrap_or_default();
        let _ = app
            .notification()
            .builder()
            .title(format!("{APP_NAME} · {name}"))
            .body(format!("Непрочитанных: {n}"))
            .show();
    }
    if previous != Some(n) || checking {
        notify_changed(app);
    }
}

/// Shows the active account (or the settings panel), hides everything else.
fn show_current<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<State>();
    let panel_open = *state.panel_open.lock().unwrap();
    let want = state.store.lock().unwrap().active.as_deref().map(label_of);
    for (label, webview) in app.webviews() {
        if label == PANEL_LABEL {
            if panel_open {
                let _ = webview.show();
                let _ = webview.set_focus();
            } else {
                let _ = webview.hide();
            }
        } else if label.starts_with(ACCOUNT_PREFIX) {
            if !panel_open && Some(&label) == want.as_ref() {
                let _ = webview.show();
                let _ = webview.set_focus();
            } else {
                let _ = webview.hide();
            }
        }
    }
}

fn set_asleep<R: Runtime>(app: &AppHandle<R>, id: &str, asleep: bool) {
    {
        let state = app.state::<State>();
        let mut live = state.live.lock().unwrap();
        let Some(l) = live.get_mut(id) else {
            return;
        };
        if l.asleep == asleep {
            return;
        }
        l.asleep = asleep;
    }
    let Some(webview) = app.get_webview(&label_of(id)) else {
        if !asleep {
            // Not loaded since start: build it now, hidden (show_current decides what is shown).
            create_account_webview(app, id, false, false);
            show_current(app);
        }
        return;
    };
    let url = if asleep {
        BLANK.parse().expect("valid url")
    } else {
        account_url(app, id)
    };
    let _ = webview.navigate(url);
}

/// Which accounts stay loaded right now.
fn awake_set(store: &Store, live: &HashMap<String, Live>, now: Instant) -> Vec<String> {
    let s = &store.settings;
    if !s.sleep {
        return store.accounts.iter().map(|a| a.id.clone()).collect();
    }
    let mut recent: Vec<(&String, Instant)> = live
        .iter()
        .filter(|(id, _)| Some(*id) != store.active.as_ref())
        .filter_map(|(id, l)| Some((id, l.last_used?)))
        .collect();
    recent.sort_by_key(|r| std::cmp::Reverse(r.1));
    let recent: Vec<&String> = recent
        .into_iter()
        .take(s.keep_recent as usize)
        .map(|(id, _)| id)
        .collect();
    let idle = Duration::from_secs(s.sleep_after_min as u64 * 60);
    store
        .accounts
        .iter()
        .filter(|a| {
            let l = live.get(&a.id);
            Some(&a.id) == store.active.as_ref()
                || a.keep_awake
                || recent.contains(&&a.id)
                || l.is_some_and(|l| l.wake_until.is_some_and(|t| t > now))
                || l.is_some_and(|l| {
                    !l.asleep && l.last_used.is_some_and(|t| now.duration_since(t) < idle)
                })
        })
        .map(|a| a.id.clone())
        .collect()
}

/// Puts accounts to sleep / wakes them so the loaded set matches `awake_set`.
fn reconcile<R: Runtime>(app: &AppHandle<R>) {
    let now = Instant::now();
    let (awake, ids) = {
        let state = app.state::<State>();
        let store = state.store.lock().unwrap();
        let live = state.live.lock().unwrap();
        (
            awake_set(&store, &live, now),
            store
                .accounts
                .iter()
                .map(|a| a.id.clone())
                .collect::<Vec<_>>(),
        )
    };
    let mut changed = false;
    for id in ids {
        let should_sleep = !awake.contains(&id);
        let was = app
            .state::<State>()
            .live
            .lock()
            .unwrap()
            .get(&id)
            .map(|l| l.asleep);
        if was.is_some_and(|w| w != should_sleep) {
            set_asleep(app, &id, should_sleep);
            changed = true;
        }
    }
    if changed {
        notify_changed(app);
    }
}

/// Every check interval: loads the sleeping accounts checked longest ago, for `CHECK_SECS`.
fn sleep_tick<R: Runtime>(app: &AppHandle<R>, force: bool) {
    let s = settings(app);
    let state = app.state::<State>();
    let now = Instant::now();
    let due = {
        let mut last = state.last_cycle.lock().unwrap();
        let interval = Duration::from_secs(s.check_every_min as u64 * 60);
        let due = force || last.is_none_or(|t| now.duration_since(t) >= interval);
        if due {
            *last = Some(now);
        }
        due
    };
    if s.sleep && due {
        let mut live = state.live.lock().unwrap();
        let mut sleeping: Vec<(&String, &mut Live)> =
            live.iter_mut().filter(|(_, l)| l.asleep).collect();
        sleeping.sort_by_key(|(_, l)| l.last_check);
        let batch = if force { usize::MAX } else { CHECK_BATCH };
        for (_, l) in sleeping.into_iter().take(batch) {
            l.wake_until = Some(now + Duration::from_secs(CHECK_SECS));
            l.last_check = Some(now);
        }
    }
    reconcile(app);
}

fn downloads_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let base = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Downloads")))
        .ok()?;
    Some(base.join(APP_NAME))
}

/// Every download lands in Downloads\Hivo Max under the name the page suggested (cleaned),
/// never over an existing file.
fn download_target<R: Runtime>(app: &AppHandle<R>, suggested: &std::path::Path) -> Option<PathBuf> {
    let dir = downloads_dir(app)?;
    std::fs::create_dir_all(&dir).ok()?;
    let name = guard::safe_file_name(
        &suggested
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    let path = std::path::Path::new(&name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut candidate = dir.join(&name);
    let mut i = 1;
    while candidate.exists() && i < 1000 {
        candidate = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    Some(candidate)
}

/// Re-creates every account webview, so a changed init script takes effect.
fn rebuild_webviews<R: Runtime>(app: &AppHandle<R>) {
    let ids: Vec<(String, bool)> = {
        let state = app.state::<State>();
        let store = state.store.lock().unwrap();
        let live = state.live.lock().unwrap();
        store
            .accounts
            .iter()
            .map(|a| (a.id.clone(), live.get(&a.id).is_some_and(|l| l.asleep)))
            .collect()
    };
    for (label, webview) in app.webviews() {
        if label.starts_with(ACCOUNT_PREFIX) {
            let _ = webview.close();
        }
    }
    let app = app.clone();
    // Closing is asynchronous: give WebView2 a moment before the same labels are used again.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        for (id, asleep) in &ids {
            create_account_webview(&app, id, false, *asleep);
        }
        show_current(&app);
    });
}

fn open_folder(path: &std::path::Path) {
    let _ = std::fs::create_dir_all(path);
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(path).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(path).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

/// «Запускать вместе с Windows»: HKCU\...\Run, nothing else is touched.
fn set_autostart(on: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let mut cmd = std::process::Command::new("reg");
        if on {
            let Ok(exe) = std::env::current_exe() else {
                return;
            };
            cmd.args([
                "add",
                KEY,
                "/v",
                APP_NAME,
                "/t",
                "REG_SZ",
                "/d",
                &format!("\"{}\"", exe.display()),
                "/f",
            ]);
        } else {
            cmd.args(["delete", KEY, "/v", APP_NAME, "/f"]);
        }
        let _ = cmd.creation_flags(CREATE_NO_WINDOW).status();
    }
    #[cfg(not(windows))]
    let _ = on;
}

/// Checks for an update off the UI thread; `manual` also reports "no update" / errors.
fn check_update<R: Runtime>(app: &AppHandle<R>, manual: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        let result = update::check();
        match &result {
            Ok(found) => {
                *app.state::<State>().update.lock().unwrap() = found.clone();
                notify_changed(&app);
            }
            Err(e) => eprintln!("update check failed: {e}"),
        }
        if manual {
            let text = match result {
                Ok(Some(u)) => format!(
                    "Есть обновление: {} (сборка {}). Нажмите «Обновить».",
                    u.version, u.build
                ),
                Ok(None) => format!(
                    "Установлена последняя версия: {} (сборка {}).",
                    update::current_version(),
                    update::current_build()
                ),
                Err(e) => format!("Не удалось проверить обновления: {e}"),
            };
            let _ = app.emit("notice", text);
        }
    });
}

fn snapshot<R: Runtime>(app: &AppHandle<R>) -> Snapshot {
    let state = app.state::<State>();
    let store = state.store.lock().unwrap();
    let unread = state.unread.lock().unwrap();
    let live = state.live.lock().unwrap();
    let pending = state.update.lock().unwrap().clone();
    let panel_open = *state.panel_open.lock().unwrap();
    let now = Instant::now();
    Snapshot {
        accounts: store
            .accounts
            .iter()
            .map(|a| {
                let l = live.get(&a.id);
                AccountView {
                    id: a.id.clone(),
                    name: a.name.clone(),
                    color: a.color.clone(),
                    unread: unread.get(&a.id).copied().unwrap_or(0),
                    keep_awake: a.keep_awake,
                    asleep: l.is_some_and(|l| l.asleep),
                    checking: l.is_some_and(|l| l.wake_until.is_some_and(|t| t > now)),
                    checked_at: l.and_then(|l| l.checked_at),
                }
            })
            .collect(),
        active: store.active.clone(),
        update: pending,
        settings: store.settings.clone(),
        panel_open,
        version: update::current_version().to_string(),
        build: update::current_build(),
    }
}

fn notify_changed<R: Runtime>(app: &AppHandle<R>) {
    let snap = snapshot(app);
    let total: u32 = snap.accounts.iter().map(|a| a.unread).sum();
    if let Some(window) = app.get_window("main") {
        let title = if total > 0 {
            format!("{APP_NAME} ({total})")
        } else {
            APP_NAME.to_string()
        };
        let _ = window.set_title(&title);
    }
    let _ = app.emit_to(RAIL_LABEL, "state", snap.clone());
    let _ = app.emit_to(PANEL_LABEL, "state", snap);
}

// ---------- commands (our local pages only) ----------

fn from_ui<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    if webview.label() == RAIL_LABEL || webview.label() == PANEL_LABEL {
        Ok(())
    } else {
        Err("forbidden".into())
    }
}

#[tauri::command(async)]
fn state_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<Snapshot, String> {
    from_ui(&webview)?;
    Ok(snapshot(&app))
}

fn select<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let state = app.state::<State>();
    {
        let mut store = state.store.lock().unwrap();
        if let Some(prev) = store.active.clone() {
            if let Some(l) = state.live.lock().unwrap().get_mut(&prev) {
                l.last_used = Some(Instant::now());
            }
        }
        store.active = Some(id.to_string());
        save_store(app, &store);
    }
    *state.panel_open.lock().unwrap() = false;
    if let Some(l) = state.live.lock().unwrap().get_mut(id) {
        l.last_used = Some(Instant::now());
    }
    set_asleep(app, id, false);
    show_current(app);
    reconcile(app);
    notify_changed(app);
}

#[tauri::command(async)]
fn account_add<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<String, String> {
    from_ui(&webview)?;
    let state = app.state::<State>();
    let id = {
        let mut store = state.store.lock().unwrap();
        if store.accounts.len() >= MAX_ACCOUNTS {
            return Err(format!("Не больше {MAX_ACCOUNTS} аккаунтов"));
        }
        let id = new_id();
        let n = store.accounts.len();
        store.accounts.push(Account {
            id: id.clone(),
            name: format!("Аккаунт {}", n + 1),
            color: COLORS[n % COLORS.len()].to_string(),
            keep_awake: false,
        });
        save_store(&app, &store);
        id
    };
    create_account_webview(&app, &id, false, false);
    select(&app, &id);
    Ok(id)
}

#[tauri::command(async)]
fn account_select<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    if !app
        .state::<State>()
        .store
        .lock()
        .unwrap()
        .accounts
        .iter()
        .any(|a| a.id == id)
    {
        return Err("unknown account".into());
    }
    create_account_webview(&app, &id, false, false);
    select(&app, &id);
    Ok(())
}

#[derive(Deserialize)]
struct AccountPatch {
    name: Option<String>,
    color: Option<String>,
    keep_awake: Option<bool>,
}

#[tauri::command(async)]
fn account_update<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    patch: AccountPatch,
) -> Result<(), String> {
    from_ui(&webview)?;
    {
        let state = app.state::<State>();
        let mut store = state.store.lock().unwrap();
        let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) else {
            return Err("unknown account".into());
        };
        if let Some(name) = patch.name {
            let name: String = name.trim().chars().take(40).collect();
            if !name.is_empty() {
                a.name = name;
            }
        }
        if let Some(color) = patch.color {
            let ok = color.len() == 7
                && color.starts_with('#')
                && color[1..].chars().all(|c| c.is_ascii_hexdigit());
            if ok {
                a.color = color;
            }
        }
        if let Some(k) = patch.keep_awake {
            a.keep_awake = k;
        }
        save_store(&app, &store);
    }
    reconcile(&app);
    notify_changed(&app);
    Ok(())
}

#[tauri::command(async)]
fn account_reload<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    reload(&app, &id);
    Ok(())
}

fn reload<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let asleep = app
        .state::<State>()
        .live
        .lock()
        .unwrap()
        .get(id)
        .is_some_and(|l| l.asleep);
    if !asleep {
        if let Some(w) = app.get_webview(&label_of(id)) {
            let _ = w.navigate(account_url(app, id));
        }
    }
}

/// Moves the account to position `to` (drag-and-drop in the rail, arrows in settings).
#[tauri::command(async)]
fn account_move<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    to: usize,
) -> Result<(), String> {
    from_ui(&webview)?;
    {
        let state = app.state::<State>();
        let mut store = state.store.lock().unwrap();
        if let Some(i) = store.accounts.iter().position(|a| a.id == id) {
            let a = store.accounts.remove(i);
            let to = to.min(store.accounts.len());
            store.accounts.insert(to, a);
            save_store(&app, &store);
        }
    }
    notify_changed(&app);
    Ok(())
}

/// Removes the account and deletes its profile (sign-out on this computer).
#[tauri::command]
async fn account_remove<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    let next = {
        let state = app.state::<State>();
        let mut store = state.store.lock().unwrap();
        store.accounts.retain(|a| a.id != id);
        if store.active.as_deref() == Some(id.as_str()) {
            store.active = store.accounts.first().map(|a| a.id.clone());
        }
        save_store(&app, &store);
        state.unread.lock().unwrap().remove(&id);
        state.live.lock().unwrap().remove(&id);
        store.active.clone()
    };
    if let Some(w) = app.get_webview(&label_of(&id)) {
        let _ = w.clear_all_browsing_data();
        let _ = w.close();
    }
    #[cfg(windows)]
    if let Some(bytes) = id_bytes(&id) {
        // The profile is gone once no webview uses it; WebView2 may hold it a moment longer.
        let _ = app.remove_profile(bytes).await;
    }
    #[cfg(not(windows))]
    {
        let _ = std::fs::remove_dir_all(profile_dir(&app, &id));
    }
    if let Some(next) = next {
        create_account_webview(&app, &next, false, false);
        select(&app, &next);
    } else {
        show_current(&app);
        notify_changed(&app);
    }
    Ok(())
}

/// Native context menu for an account tile (a page menu could not draw over the Max webview).
#[tauri::command(async)]
fn account_menu<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    let (keep, asleep) = {
        let state = app.state::<State>();
        let keep = state
            .store
            .lock()
            .unwrap()
            .accounts
            .iter()
            .find(|a| a.id == id)
            .is_some_and(|a| a.keep_awake);
        let asleep = state
            .live
            .lock()
            .unwrap()
            .get(&id)
            .is_some_and(|l| l.asleep);
        (keep, asleep)
    };
    let e = |e: tauri::Error| e.to_string();
    let item = |key: &str, text: &str| {
        MenuItemBuilder::with_id(format!("{key}:{id}"), text)
            .build(&app)
            .map_err(e)
    };
    let keep_item = CheckMenuItemBuilder::with_id(format!("keep:{id}"), "Не усыплять")
        .checked(keep)
        .build(&app)
        .map_err(e)?;
    let mut menu = MenuBuilder::new(&app)
        .item(&item("edit", "Изменить…")?)
        .item(&item("reload", "Перезагрузить")?)
        .item(&keep_item);
    if !asleep {
        menu = menu.item(&item("sleep", "Усыпить сейчас")?);
    }
    let menu = menu
        .separator()
        .item(&item("remove", "Удалить аккаунт…")?)
        .build()
        .map_err(e)?;
    if let Some(window) = app.get_window("main") {
        window.popup_menu(&menu).map_err(e)?;
    }
    Ok(())
}

/// Builds the settings page if it is not there yet (hidden unless the panel is open).
/// Returns true if it was built now.
fn ensure_panel<R: Runtime>(app: &AppHandle<R>, focus: Option<&str>) -> bool {
    let state = app.state::<State>();
    let _building = state.building.lock().unwrap();
    if app.get_webview(PANEL_LABEL).is_some() {
        return false;
    }
    let Some(window) = app.get_window("main") else {
        return false;
    };
    let (pos, size) = content_bounds(app);
    let page = match focus {
        Some(id) => format!("settings.html#account={id}"),
        None => "settings.html".into(),
    };
    match window.add_child(local_page(app, PANEL_LABEL, &page), pos, size) {
        Ok(w) => {
            if !*state.panel_open.lock().unwrap() {
                let _ = w.hide();
            }
            true
        }
        Err(e) => {
            eprintln!("cannot create the settings page: {e}");
            false
        }
    }
}

fn open_panel<R: Runtime>(app: &AppHandle<R>, focus: Option<String>) {
    *app.state::<State>().panel_open.lock().unwrap() = true;
    if ensure_panel(app, focus.as_deref()) {
        // Just built: the page reads the focused account from its URL.
    } else if let Some(id) = focus {
        let _ = app.emit_to(PANEL_LABEL, "focus-account", id);
    } else {
        let _ = app.emit_to(PANEL_LABEL, "opened", ());
    }
    show_current(app);
    notify_changed(app);
}

#[tauri::command(async)]
fn panel_open<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    account: Option<String>,
) -> Result<(), String> {
    from_ui(&webview)?;
    open_panel(&app, account);
    Ok(())
}

#[tauri::command(async)]
fn panel_close<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    *app.state::<State>().panel_open.lock().unwrap() = false;
    show_current(&app);
    notify_changed(&app);
    Ok(())
}

#[tauri::command(async)]
fn settings_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    settings: Settings,
) -> Result<(), String> {
    from_ui(&webview)?;
    let new = settings.clamp();
    let old = {
        let state = app.state::<State>();
        let mut store = state.store.lock().unwrap();
        let old = store.settings.clone();
        store.settings = new.clone();
        save_store(&app, &store);
        old
    };
    if old.files != new.files {
        rebuild_webviews(&app);
    }
    if old.zoom != new.zoom {
        for (label, w) in app.webviews() {
            if label.starts_with(ACCOUNT_PREFIX) {
                let _ = w.set_zoom(new.zoom as f64 / 100.0);
            }
        }
    }
    if old.autostart != new.autostart {
        set_autostart(new.autostart);
    }
    reconcile(&app);
    notify_changed(&app);
    Ok(())
}

#[tauri::command(async)]
fn check_sleeping_now<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    sleep_tick(&app, true);
    notify_changed(&app);
    Ok(())
}

#[tauri::command(async)]
fn downloads_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    if let Some(dir) = downloads_dir(&app) {
        open_folder(&dir);
    }
    Ok(())
}

#[tauri::command(async)]
fn update_check<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    check_update(&app, true);
    Ok(())
}

/// Downloads, checks and starts the update found by `check_update`; the app quits after.
#[tauri::command]
async fn update_install<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    let found = app
        .state::<State>()
        .update
        .lock()
        .unwrap()
        .clone()
        .ok_or("Обновление не найдено")?;
    let path = tauri::async_runtime::spawn_blocking(move || update::download(&found))
        .await
        .map_err(|e| e.to_string())??;
    std::process::Command::new(&path)
        .args(["/P", "/R"])
        .spawn()
        .map_err(|e| format!("не удалось запустить установщик: {e}"))?;
    app.exit(0);
    Ok(())
}

#[derive(Clone, Serialize)]
struct MenuAction {
    action: String,
    id: String,
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    let Some((action, id)) = raw.split_once(':') else {
        return;
    };
    match action {
        "reload" => reload(app, id),
        "edit" => open_panel(app, Some(id.to_string())),
        "sleep" => {
            let state = app.state::<State>();
            let active = state.store.lock().unwrap().active.clone();
            if active.as_deref() != Some(id) {
                if let Some(l) = state.live.lock().unwrap().get_mut(id) {
                    l.last_used = None;
                    l.wake_until = None;
                }
                set_asleep(app, id, true);
                notify_changed(app);
            }
        }
        "keep" => {
            {
                let state = app.state::<State>();
                let mut store = state.store.lock().unwrap();
                if let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) {
                    a.keep_awake = !a.keep_awake;
                }
                save_store(app, &store);
            }
            reconcile(app);
            notify_changed(app);
        }
        _ => {
            let _ = app.emit_to(
                RAIL_LABEL,
                "menu",
                MenuAction {
                    action: action.to_string(),
                    id: id.to_string(),
                },
            );
        }
    }
}

pub fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second copy would fight over the same profiles: focus the running one.
            if let Some(w) = app.get_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(State::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let mut store = load_store(&handle);
            store.active = store
                .active
                .clone()
                .filter(|id| store.accounts.iter().any(|a| &a.id == id))
                .or_else(|| store.accounts.first().map(|a| a.id.clone()));
            // At start: the active account, «Не усыплять» and the next ones in rail order up to
            // `keep_recent` load now; the rest start asleep and are checked in turns.
            let mut budget = store.settings.keep_recent as usize;
            let plan: Vec<(String, bool)> = store
                .accounts
                .iter()
                .map(|a| {
                    let awake = !store.settings.sleep
                        || Some(&a.id) == store.active.as_ref()
                        || a.keep_awake
                        || (budget > 0 && {
                            budget -= 1;
                            true
                        });
                    (a.id.clone(), !awake)
                })
                .collect();
            *handle.state::<State>().store.lock().unwrap() = store;

            let window = tauri::window::WindowBuilder::new(app, "main")
                .title(APP_NAME)
                .inner_size(1280.0, 820.0)
                .min_inner_size(600.0, 440.0)
                .build()?;
            let size = window
                .inner_size()?
                .to_logical::<f64>(window.scale_factor()?);
            window.add_child(
                local_page(&handle, RAIL_LABEL, "index.html"),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(RAIL_WIDTH, size.height),
            )?;

            // The window shows right away with the rail; pages load behind it, one by one:
            // the open account first, then the settings page (hidden, so the gear opens it
            // instantly), then the other awake accounts. Sleeping accounts get no webview at all
            // until they are opened or checked.
            for (id, asleep) in &plan {
                ensure_live(&handle, id, *asleep);
            }
            let h = handle.clone();
            std::thread::spawn(move || {
                let active = h.state::<State>().store.lock().unwrap().active.clone();
                if let Some(id) = &active {
                    create_account_webview(&h, id, false, false);
                    show_current(&h);
                }
                ensure_panel(&h, None);
                for (id, asleep) in &plan {
                    if *asleep || Some(id) == active.as_ref() {
                        continue;
                    }
                    std::thread::sleep(Duration::from_millis(1500));
                    create_account_webview(&h, id, false, false);
                    show_current(&h);
                }
            });

            let h = handle.clone();
            window.on_window_event(move |event| {
                if matches!(
                    event,
                    WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
                ) {
                    layout(&h);
                }
            });
            layout(&handle);

            // Sleep mode: first check 30 s after start, then every `check_every_min`.
            *handle.state::<State>().last_cycle.lock().unwrap() = Some(
                Instant::now() - Duration::from_secs(settings(&handle).check_every_min as u64 * 60)
                    + Duration::from_secs(30),
            );
            let h = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(10));
                sleep_tick(&h, false);
            });

            // Cloud updates: 20 s after start, then every 6 hours.
            let h = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(20));
                loop {
                    check_update(&h, false);
                    std::thread::sleep(Duration::from_secs(6 * 3600));
                }
            });
            Ok(())
        })
        .on_menu_event(|app, event| {
            // Off the menu callback: "edit" may build the settings page.
            let app = app.clone();
            let raw = event.id().as_ref().to_string();
            std::thread::spawn(move || on_menu(&app, &raw));
        })
        .invoke_handler(tauri::generate_handler![
            state_get,
            account_add,
            account_select,
            account_update,
            account_reload,
            account_move,
            account_remove,
            account_menu,
            panel_open,
            panel_close,
            settings_set,
            check_sleeping_now,
            downloads_open,
            update_check,
            update_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hivo Max");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acc(id: &str, keep: bool) -> Account {
        Account {
            id: id.into(),
            name: id.into(),
            color: "#000000".into(),
            keep_awake: keep,
        }
    }

    fn live(asleep: bool, used_ago: u64, now: Instant) -> Live {
        Live {
            last_used: Some(now - Duration::from_secs(used_ago)),
            asleep,
            wake_until: None,
            last_check: None,
            checked_at: None,
        }
    }

    #[test]
    fn sleep_keeps_active_recent_and_pinned() {
        let now = Instant::now() + Duration::from_secs(100_000);
        let store = Store {
            accounts: vec![
                acc("a", false),
                acc("b", false),
                acc("c", true),
                acc("d", false),
            ],
            active: Some("a".into()),
            settings: Settings {
                keep_recent: 1,
                sleep_after_min: 10,
                ..Settings::default()
            },
        };
        let mut l = HashMap::new();
        l.insert("a".to_string(), live(false, 5000, now));
        l.insert("b".to_string(), live(false, 4000, now)); // most recent other
        l.insert("c".to_string(), live(true, 9000, now)); // pinned
        l.insert("d".to_string(), live(false, 5000, now)); // idle > 10 min
        let mut awake = awake_set(&store, &l, now);
        awake.sort();
        assert_eq!(awake, vec!["a", "b", "c"]);

        // A background check keeps a sleeping account loaded for a while.
        l.get_mut("d").unwrap().wake_until = Some(now + Duration::from_secs(30));
        assert!(awake_set(&store, &l, now).contains(&"d".to_string()));

        // Sleep off: everything stays loaded.
        let store = Store {
            settings: Settings {
                sleep: false,
                ..Settings::default()
            },
            ..store
        };
        assert_eq!(awake_set(&store, &l, now).len(), 4);
    }

    #[test]
    fn unread_from_title() {
        assert_eq!(parse_unread("(3) MAX"), 3);
        assert_eq!(parse_unread("MAX (12)"), 12);
        assert_eq!(parse_unread("MAX"), 0);
    }

    #[test]
    fn old_settings_files_load() {
        let s: Store = serde_json::from_str(r##"{"accounts":[{"id":"x","name":"n","color":"#fff000"}],"active":null,"files":"off"}"##).unwrap();
        assert!(s.settings.sleep);
        assert!(!s.accounts[0].keep_awake);
    }
}
