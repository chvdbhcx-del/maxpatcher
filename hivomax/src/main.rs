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
// Calls (media.rs): Max calls work right in the page (WebRTC). Microphone, camera and screen
// sharing are allowed, refused or asked per account; Hivo Max shows its own prompt above the page
// (the `ask` webview) and Settings → «Звонки и микрофон» says where to switch them on.
//
// Network (net.rs, wg.rs): the whole app and, if needed, each account separately goes online
// straight, through a proxy (SOCKS5 / HTTP, with a login) or through WireGuard (a tunnel inside the
// app: no driver, no admin rights). A proxied browser only knows a local SOCKS5 port of ours. A proxy
// is set for a whole WebView2 browser, so an account with a setting of its own gets a browser of its
// own; its profile moves there with the sign-in. Calls go through the proxy too: WebRTC may only use
// the proxy (TURN over TCP, which Max offers), and WebTransport is off in proxied pages.
//
// Sleep mode (as in Hivogram, docs/ARCHITECTURE.md «Спящий режим»): only the active account, the
// last few used ones and accounts marked «Не усыплять» stay loaded; the rest are unloaded
// (about:blank) and woken in the background in turns to refresh their unread counters.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod aihelp;
mod autoreply;
mod broadcast;
mod groups;
mod guard;
mod inbox;
mod lock;
mod media;
mod net;
mod night;
mod photos;
mod pool;
mod remind;
mod repeat;
mod update;
mod wg;

use groups::Groups;
use guard::FilesMode;
use media::{Access, Ask, Device, Media};
use net::Net;

use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::{
        DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse, WebviewBuilder,
    },
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewUrl,
    WindowEvent,
};
use tauri_plugin_notification::NotificationExt;

/// `Mutex::lock` that survives a panic in another thread: a thread that panicked while holding a
/// lock leaves it «poisoned», and `.lock().unwrap()` would then bring down every later caller (the
/// whole app). The data is still usable (each update is small and whole), so take it anyway.
pub(crate) trait Lk<T> {
    fn lk(&self) -> std::sync::MutexGuard<'_, T>;
}

impl<T> Lk<T> for Mutex<T> {
    fn lk(&self) -> std::sync::MutexGuard<'_, T> {
        self.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Writes every panic (thread, message, place) to `crash.log` in the app's data folder, then lets the
/// default hook run. The log is kept small: over 256 KB it starts again (the old one as crash.log.old).
fn install_panic_log(dir: PathBuf) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = (|| -> std::io::Result<()> {
            use std::io::Write;
            std::fs::create_dir_all(&dir)?;
            let path = dir.join("crash.log");
            if std::fs::metadata(&path).is_ok_and(|m| m.len() > 256 * 1024) {
                let _ = std::fs::rename(&path, dir.join("crash.log.old"));
            }
            let mut f = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&path)?;
            let thread = std::thread::current();
            let msg = info
                .payload()
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| info.payload().downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "?".into());
            let place = info
                .location()
                .map(|l| format!("{}:{}", l.file(), l.line()))
                .unwrap_or_default();
            writeln!(
                f,
                "{} v{} [{}] panic at {place}: {msg}",
                now_secs(),
                env!("CARGO_PKG_VERSION"),
                thread.name().unwrap_or("?")
            )
        })();
        previous(info);
    }));
}

const APP_NAME: &str = "Hivo Max";
const MAX_URL: &str = "https://web.max.ru/";
const BLANK: &str = "about:blank";
const RAIL_LABEL: &str = "rail";
const PANEL_LABEL: &str = "panel";
/// Hivo Max's own microphone / camera prompt, above the Max page.
const ASK_LABEL: &str = "ask";
const ASK_WIDTH: f64 = 400.0;
const ASK_HEIGHT: f64 = 184.0;
/// Where Max asks for the microphone and camera (the profile keeps the choice per origin).
#[cfg_attr(not(windows), allow(dead_code))]
const MAX_ORIGINS: &[&str] = &["https://web.max.ru", "https://max.ru"];
/// Entry / exit animations for the Max page (shared with the Android app).
const MOTION_SCRIPT: &str = include_str!("../ui/motion.js");
/// «/» templates in the message field (src/templates.js), the list put in at start.
/// Nunito for our own elements in the page (src/font.js), made from the bytes: no request.
static FONT_SCRIPT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
    use base64::Engine;
    include_str!("font.js").replace(
        "__FONT__",
        &base64::engine::general_purpose::STANDARD
            .encode(include_bytes!("../ui/fonts/Nunito.woff2")),
    )
});
const TEMPLATES_SCRIPT: &str = include_str!("templates.js");
/// Метки, статусы и заметки: kept in each account page's own storage.
/// Max page helpers (src/maxdom.js) that labels.js, templates.js, personal.js and repeat.js use.
const MAXDOM_SCRIPT: &str = include_str!("maxdom.js");
/// A number typed as «7 9XX…» in Max's phone fields and search (src/phone.js).
const PHONE_SCRIPT: &str = include_str!("phone.js");
const NUMBER_TAG: &str = "\u{2063}HVN:";
/// The name the account has in Max itself, as other people see it (src/phone.js).
const PROFILE_TAG: &str = "\u{2063}HVU:";
const LABELS_SCRIPT: &str = include_str!("labels.js");
/// Фото обычными файлами: Max's «Скачать» and «Выгрузить фото» (src/photos.js, photos.rs).
const PHOTOS_SCRIPT: &str = include_str!("photos.js");
/// «Только личные сообщения» of one account.
const PERSONAL_SCRIPT: &str = include_str!("personal.js");
/// Most templates kept, and the longest text.
const TEMPLATES_MAX: usize = 200;
const TEMPLATE_TEXT_MAX: usize = 4000;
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
    /// «Только личные сообщения»: the counter and notifications count private chats only.
    #[serde(default)]
    personal_only: bool,
    /// Its own phone number, digits only, as its page told (src/phone.js); empty = not known yet.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    phone: String,
    /// The name in its Max profile, as other people see it (src/phone.js); empty = not known yet.
    /// `name` is the user's own caption and is never sent to Max.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    max_name: String,
    /// Microphone, camera and screen sharing for calls.
    #[serde(default)]
    media: Media,
    /// Its own network (proxy, WireGuard, or straight while the app uses a proxy); `None` = as the
    /// app. Never sent to our pages as it is (passwords, keys), only `net::View`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    net: Option<Net>,
    /// Its data is in a WebView2 browser of its own (`own_root`); else in the shared one. Differs
    /// from `wants_own` until the profile has moved (place_profile).
    #[serde(default, alias = "wg_home")]
    own_home: bool,
    /// A WireGuard config from the first test build: becomes `net`.
    #[serde(default, rename = "wg", skip_serializing)]
    legacy_wg: Option<String>,
    /// Takes an exit from «Пул VPN и прокси» (pool.rs), which changes every few days; wins over
    /// `net` while on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pool: bool,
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
    /// «Тихие часы»: no notifications of new messages from `quiet_from` till `quiet_to` by the computer's clock.
    quiet: bool,
    quiet_from: String,
    quiet_to: String,
    autostart: bool,
    /// «Сворачивать в трей»: the close button hides the window, the accounts go on in the background.
    close_to_tray: bool,
    /// With a proxy or WireGuard, calls go straight (the computer's IP) instead of only through the
    /// proxy. For when calls through the proxy do not connect. Applies after a restart.
    calls_direct: bool,
    /// The module buttons on top of the rail («Кнопки на полосе»): hidden ones open from the settings card.
    rail_inbox: bool,
    rail_chats: bool,
    rail_bcast: bool,
    rail_ai: bool,
    rail_repeat: bool,
}

/// Module buttons of the rail that can be hidden: settings key and the name on the button.
const RAIL_BUTTONS: [(&str, &str); 5] = [
    ("rail_inbox", "Входящие"),
    ("rail_chats", "Все чаты"),
    ("rail_bcast", "Рассылка"),
    ("rail_ai", "Автоответы"),
    ("rail_repeat", "Автоповтор"),
];

impl Settings {
    fn rail_set(&mut self, key: &str, on: bool) -> bool {
        let slot = match key {
            "rail_inbox" => &mut self.rail_inbox,
            "rail_chats" => &mut self.rail_chats,
            "rail_bcast" => &mut self.rail_bcast,
            "rail_ai" => &mut self.rail_ai,
            "rail_repeat" => &mut self.rail_repeat,
            _ => return false,
        };
        *slot = on;
        true
    }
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
            quiet: false,
            quiet_from: "22:00".into(),
            quiet_to: "08:00".into(),
            autostart: false,
            close_to_tray: false,
            calls_direct: false,
            rail_inbox: true,
            rail_chats: true,
            rail_bcast: true,
            rail_ai: true,
            rail_repeat: true,
        }
    }
}

impl Settings {
    fn clamp(mut self) -> Self {
        self.keep_recent = self.keep_recent.min(20);
        self.sleep_after_min = self.sleep_after_min.clamp(1, 24 * 60);
        self.check_every_min = self.check_every_min.clamp(2, 24 * 60);
        self.zoom = self.zoom.clamp(50, 200);
        (self.quiet_from, self.quiet_to) = night::clean_hours(&self.quiet_from, &self.quiet_to);
        self
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    accounts: Vec<Account>,
    active: Option<String>,
    #[serde(default)]
    settings: Settings,
    /// 1 = microphone / camera defaults moved from «Спрашивать» to «Разрешить» (0.1.5).
    #[serde(default)]
    media_v: u32,
    /// The network of the whole app (`None` = straight). Accounts without a setting of their own
    /// follow it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    net: Option<Net>,
    /// «Пул VPN и прокси»: the exits and which account has which.
    #[serde(default)]
    pool: pool::Pool,
    /// Шаблоны: «/» in the message field of any account.
    #[serde(default)]
    templates: Vec<Template>,
    /// Сортировка чатов: our order of Max's chat list (labels.js draws it).
    #[serde(default)]
    sort: SortConfig,
    /// «Группы аккаунтов» (groups.rs).
    #[serde(default)]
    groups: Groups,
    /// Метки, статусы и заметки of each account, as its page last reported them (labels.js keeps the
    /// working copy in the page): for the backup file, and to give a fresh profile its data back.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    meta: BTreeMap<String, serde_json::Value>,
    /// Напоминания по чату already shown (remind.rs): "<account>|<chat>|<at>" → when
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    told: BTreeMap<String, u64>,
    /// The saved file and its .bak could not be read at start: this run starts empty and saves
    /// nothing, so the accounts in the file are not overwritten (the file is also kept as .bad).
    #[serde(skip)]
    load_failed: bool,
}

/// The chat list's order: rules applied top to bottom, then the time of the last message.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct SortConfig {
    #[serde(default = "yes")]
    enabled: bool,
    #[serde(default = "SortConfig::default_rules")]
    rules: Vec<SortRule>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct SortRule {
    id: String,
    #[serde(default)]
    on: bool,
}

/// pinned: Max's pinned chats first; unread: chats with unread messages; status: Срочно → Открыт → В
/// работе → Ждёт клиента → none; labels: chats with a label; done: «Готово» to the end.
const SORT_RULES: &[(&str, bool)] = &[
    ("pinned", true),
    ("unread", true),
    ("status", true),
    ("labels", false),
    ("done", true),
];

fn yes() -> bool {
    true
}

impl SortConfig {
    fn default_rules() -> Vec<SortRule> {
        SORT_RULES
            .iter()
            .map(|(id, on)| SortRule {
                id: id.to_string(),
                on: *on,
            })
            .collect()
    }

    /// Known rules only, each once, in the user's order; a rule they never saw is added at its
    /// default place at the end.
    fn normalized(mut self) -> Self {
        let mut seen = std::collections::HashSet::new();
        self.rules
            .retain(|r| SORT_RULES.iter().any(|(id, _)| *id == r.id) && seen.insert(r.id.clone()));
        for (id, on) in SORT_RULES {
            if !seen.contains(*id) {
                self.rules.push(SortRule {
                    id: id.to_string(),
                    on: *on,
                });
            }
        }
        self
    }
}

impl Default for SortConfig {
    fn default() -> Self {
        SortConfig {
            enabled: true,
            rules: Self::default_rules(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
struct Template {
    #[serde(default)]
    title: String,
    #[serde(default)]
    text: String,
}

fn personal_only<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    app.state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .any(|a| a.id == id && a.personal_only)
}

fn labels_script<R: Runtime>(app: &AppHandle<R>, id: &str) -> String {
    let meta = {
        let state = app.state::<State>();
        let store = state.store.lk();
        meta_for_page(&store.meta, id)
    };
    LABELS_SCRIPT.replace(
        "__META__",
        &meta.map(|m| m.to_string()).unwrap_or_else(|| "null".into()),
    )
}

/// Largest copy of one account's labels and notes kept (a page title carries it).
const META_MAX: usize = 512 * 1024;

/// The user's own statuses (labels.js `statusEdit`): one set for all accounts, so the newest list wins.
fn newest_statuses(meta: &BTreeMap<String, serde_json::Value>) -> Option<(serde_json::Value, u64)> {
    meta.values()
        .filter_map(|m| {
            let list = m.get("statuses").filter(|l| l.is_array())?;
            Some((list, m.get("statusesAt")?.as_u64()?))
        })
        .max_by_key(|(_, at)| *at)
        .map(|(list, at)| (list.clone(), at))
}

/// What a page gets at its start: its own copy, with the newest statuses of all accounts.
fn meta_for_page(
    meta: &BTreeMap<String, serde_json::Value>,
    id: &str,
) -> Option<serde_json::Value> {
    let own = meta.get(id).cloned();
    let Some((list, at)) = newest_statuses(meta) else {
        return own;
    };
    let mut m = own.unwrap_or_else(|| serde_json::json!({"chats": {}, "labels": []}));
    m["statuses"] = list;
    m["statusesAt"] = at.into();
    Some(m)
}

/// labels.js reports the account's labels, statuses and notes after every change.
fn meta_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    let Some(json) = title.strip_prefix("\u{2063}HVM:") else {
        return false;
    };
    if json.len() > META_MAX {
        return true;
    }
    let Ok(v) = serde_json::from_str::<serde_json::Value>(json) else {
        return true;
    };
    if !v.get("chats").is_some_and(|c| c.is_object()) {
        return true;
    }
    // the other accounts, when this one has changed the statuses
    let mut others = Vec::new();
    let newest = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        if !store.accounts.iter().any(|a| a.id == id) || store.meta.get(id) == Some(&v) {
            return true;
        }
        let before = newest_statuses(&store.meta).map_or(0, |(_, at)| at);
        store.meta.insert(id.to_string(), v);
        let newest = newest_statuses(&store.meta).filter(|(_, at)| *at > before);
        if let Some((list, at)) = &newest {
            others = store
                .accounts
                .iter()
                .map(|a| a.id.clone())
                .filter(|x| x != id)
                .collect();
            for m in store.meta.values_mut().filter(|m| m.is_object()) {
                m["statuses"] = list.clone();
                m["statusesAt"] = (*at).into();
            }
        }
        save_store(app, &store);
        newest
    };
    if let Some((list, at)) = newest {
        for w in others.iter().filter_map(|x| app.get_webview(&label_of(x))) {
            let _ = w.eval(format!(
                "window.__hvStatusesSet && window.__hvStatusesSet({list}, {at})"
            ));
        }
    }
    true
}

/// The digits of a phone number in phone.js's report, `None` = something else.
fn number_of(title: &str) -> Option<&str> {
    title
        .strip_prefix(NUMBER_TAG)
        .filter(|d| (8..=15).contains(&d.len()) && d.bytes().all(|b| b.is_ascii_digit()))
}

/// phone.js tells the account's own number: kept for the list in the settings.
fn number_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    if !title.starts_with(NUMBER_TAG) {
        return false;
    }
    if let Some(digits) = number_of(title) {
        {
            let state = app.state::<State>();
            let mut store = state.store.lk();
            let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) else {
                return true;
            };
            if a.phone == digits {
                return true;
            }
            a.phone = digits.to_string();
            save_store(app, &store);
        }
        notify_changed(app);
    }
    true
}

/// The profile name in phone.js's report, `None` = something else.
fn profile_name_of(title: &str) -> Option<&str> {
    title
        .strip_prefix(PROFILE_TAG)
        .map(str::trim)
        .filter(|n| !n.is_empty() && n.chars().count() <= 64 && !n.chars().any(char::is_control))
}

/// phone.js tells the name the account has in Max: shown next to the user's own caption.
fn profile_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    if !title.starts_with(PROFILE_TAG) {
        return false;
    }
    if let Some(name) = profile_name_of(title) {
        {
            let state = app.state::<State>();
            let mut store = state.store.lk();
            let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) else {
                return true;
            };
            if a.max_name == name {
                return true;
            }
            a.max_name = name.to_string();
            save_store(app, &store);
        }
        notify_changed(app);
    }
    true
}

// ---------- Резервная копия ----------

/// The backup file: accounts (without their sign-in: Max asks for the QR code again), their
/// proxies with passwords, the settings, templates, the chat order, labels, statuses and notes.
#[derive(Serialize, Deserialize)]
struct Backup {
    app: String,
    version: u32,
    saved_at: u64,
    accounts: Vec<BackupAccount>,
    #[serde(default)]
    settings: Option<Settings>,
    #[serde(default)]
    templates: Vec<Template>,
    #[serde(default)]
    sort: Option<SortConfig>,
    #[serde(default)]
    meta: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    groups: Groups,
}

#[derive(Serialize, Deserialize)]
struct BackupAccount {
    id: String,
    name: String,
    color: String,
    #[serde(default)]
    keep_awake: bool,
    #[serde(default)]
    personal_only: bool,
    #[serde(default)]
    media: Media,
    #[serde(default)]
    net: Option<Net>,
}

const BACKUP_APP: &str = "Hivo Max";

fn backup_of(store: &Store) -> Backup {
    Backup {
        app: BACKUP_APP.into(),
        version: 1,
        saved_at: now_secs(),
        accounts: store
            .accounts
            .iter()
            .map(|a| BackupAccount {
                id: a.id.clone(),
                name: a.name.clone(),
                color: a.color.clone(),
                keep_awake: a.keep_awake,
                personal_only: a.personal_only,
                media: a.media,
                net: a.net.clone(),
            })
            .collect(),
        settings: Some(store.settings.clone()),
        templates: store.templates.clone(),
        sort: Some(store.sort.clone()),
        meta: store.meta.clone(),
        groups: store.groups.clone(),
    }
}

/// What a restore changes. An account of the file that is here (same id) gets its name, colour and
/// options (its network stays: changing it moves the profile, do it in its settings); one that is
/// not here is added and asks for the QR code. Accounts here that are not in the file stay.
/// Returns (added, updated).
fn restore_into(store: &mut Store, b: Backup) -> Result<(usize, usize), String> {
    if b.app != BACKUP_APP || b.version != 1 {
        return Err("Это не файл резервной копии Hivo Max.".into());
    }
    let (mut added, mut updated) = (0, 0);
    // A file from Android carries 16-hex ids; such accounts get a new id here and
    // their labels and notes follow them.
    let mut ids: HashMap<String, String> = HashMap::new();
    for a in b.accounts {
        let name: String = a.name.trim().chars().take(40).collect();
        let color = if COLORS.contains(&a.color.as_str())
            || (a.color.len() == 7
                && a.color.starts_with('#')
                && a.color[1..].chars().all(|c| c.is_ascii_hexdigit()))
        {
            a.color
        } else {
            COLORS[0].to_string()
        };
        if let Some(mine) = store.accounts.iter_mut().find(|x| x.id == a.id) {
            if !name.is_empty() {
                mine.name = name;
            }
            mine.color = color;
            mine.keep_awake = a.keep_awake;
            mine.personal_only = a.personal_only;
            mine.media = a.media;
            updated += 1;
        } else {
            if store.accounts.len() >= MAX_ACCOUNTS {
                continue; // no room for a new one; the ones that are here still get their data
            }
            let id = if id_bytes(&a.id).is_some() {
                a.id.clone()
            } else {
                new_id()
            };
            ids.insert(a.id, id.clone());
            let net = a.net.map(Net::normalized).transpose().unwrap_or(None);
            store.accounts.push(Account {
                id,
                name: if name.is_empty() {
                    format!("Аккаунт {}", store.accounts.len() + 1)
                } else {
                    name
                },
                color,
                keep_awake: a.keep_awake,
                personal_only: a.personal_only,
                phone: String::new(),
                max_name: String::new(),
                media: a.media,
                net,
                own_home: false,
                legacy_wg: None,
                pool: false,
            });
            added += 1;
        }
    }
    if let Some(s) = b.settings {
        store.settings = s.clamp();
    }
    if !b.templates.is_empty() {
        store.templates = b.templates.into_iter().take(TEMPLATES_MAX).collect();
    }
    if let Some(s) = b.sort {
        store.sort = s.normalized();
    }
    if !b.groups.list.is_empty() {
        store.groups = b.groups.renamed(&ids);
        store.clean_groups();
    }
    for (id, m) in b.meta {
        let id = ids.get(&id).cloned().unwrap_or(id);
        if store.accounts.iter().any(|a| a.id == id)
            && m.get("chats").is_some_and(|c| c.is_object())
        {
            store.meta.insert(id, m);
        }
    }
    Ok((added, updated))
}

/// «Сохранить в файл»: writes the backup into Downloads\Hivo Max and says where.
#[tauri::command(async)]
fn backup_export<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<String, String> {
    from_ui(&webview)?;
    let json = {
        let state = app.state::<State>();
        let store = state.store.lk();
        serde_json::to_string_pretty(&backup_of(&store)).map_err(|e| e.to_string())?
    };
    let dir = downloads_dir(&app).ok_or("Не нашлась папка «Загрузки»")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (y, m, d) = civil_date(now_secs());
    let mut path = dir.join(format!("HivoMax-копия-{y:04}-{m:02}-{d:02}.json"));
    let mut n = 2;
    while path.exists() {
        path = dir.join(format!("HivoMax-копия-{y:04}-{m:02}-{d:02} ({n}).json"));
        n += 1;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// «Восстановить из файла»: the page reads the file the user picked and hands its text here.
#[tauri::command(async)]
fn backup_restore<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    json: String,
) -> Result<String, String> {
    from_ui(&webview)?;
    if json.len() > 20 * 1024 * 1024 {
        return Err("Файл слишком большой для резервной копии.".into());
    }
    let b: Backup = serde_json::from_str(&json)
        .map_err(|_| "Это не файл резервной копии Hivo Max.".to_string())?;
    let (added, updated, metas) = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let (added, updated) = restore_into(&mut store, b)?;
        save_store(&app, &store);
        (added, updated, store.meta.clone())
    };
    // the pages already open get their labels and notes at once, the sleeping ones when they load
    for (id, m) in metas {
        if let Some(w) = app.get_webview(&label_of(&id)) {
            let _ = w.eval(format!(
                "window.__hvMetaRestore && window.__hvMetaRestore({m})"
            ));
        }
    }
    rebuild_webviews(&app);
    notify_changed(&app);
    Ok(format!(
        "Восстановлено. Новых аккаунтов: {added}, обновлено: {updated}. В новые аккаунты нужно войти по QR-коду."
    ))
}

/// Year, month, day (UTC) of a Unix time.
fn civil_date(secs: u64) -> (i64, u32, u32) {
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

fn templates_script<R: Runtime>(app: &AppHandle<R>) -> String {
    let list = app.state::<State>().store.lk().templates.clone();
    TEMPLATES_SCRIPT.replace(
        "__TPL__",
        &serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()),
    )
}

#[tauri::command(async)]
fn tpl_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<Vec<Template>, String> {
    from_ui(&webview)?;
    Ok(app.state::<State>().store.lk().templates.clone())
}

/// Saves the templates and hands them to every loaded account page at once.
#[tauri::command(async)]
fn tpl_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    list: Vec<Template>,
) -> Result<Vec<Template>, String> {
    from_ui(&webview)?;
    let list: Vec<Template> = list
        .into_iter()
        .map(|t| Template {
            title: t.title.trim().chars().take(80).collect(),
            text: t.text.trim().chars().take(TEMPLATE_TEXT_MAX).collect(),
        })
        .filter(|t| !t.text.is_empty())
        .take(TEMPLATES_MAX)
        .collect();
    let ids: Vec<String> = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        store.templates = list.clone();
        save_store(&app, &store);
        store.accounts.iter().map(|a| a.id.clone()).collect()
    };
    let js = format!(
        "window.__hvTplSet && window.__hvTplSet({});",
        serde_json::to_string(&list).unwrap_or_else(|_| "[]".into())
    );
    for id in ids {
        if let Some(w) = app.get_webview(&label_of(&id)) {
            let _ = w.eval(&js);
        }
    }
    Ok(list)
}

/// What only lives while the app runs.
#[derive(Default)]
struct Live {
    /// When the user last had it open (or it was loaded at start); `None` = not in this run.
    last_used: Option<Instant>,
    asleep: bool,
    /// Loaded for a background check until then.
    wake_until: Option<Instant>,
    last_check: Option<Instant>,
    /// Wall-clock time of the last fresh unread counter (shown as «проверено в …»).
    checked_at: Option<u64>,
    /// The page plays sound (a call, a voice message): it is not put to sleep meanwhile.
    audio: bool,
    /// The broadcast sends from this account: kept loaded until it stops.
    broadcast: bool,
    /// The AI auto-reply answers in this account: kept loaded while it is on (autoreply.rs).
    autoreply: bool,
    /// Автоповтор watches this account: kept loaded while it is on (repeat.rs).
    repeat: bool,
    /// The page was last (re)loaded then (the watchdog's grace counts from here); `None` = not loaded.
    loaded_at: Option<Instant>,
    /// The last sign of life from the page (a `\u{2063}` title report: the watchdog ping or a script).
    beat: Option<Instant>,
    /// The watchdog last asked the page for a sign of life.
    pinged: Option<Instant>,
    /// `navigator.onLine` in the page's last answer.
    online: Option<bool>,
    /// Failed again and again (crashes, a page that stays blank): left alone until then, or until
    /// the user opens it.
    held_until: Option<Instant>,
    /// Put to sleep because the computer ran short of memory: stays asleep until it is opened.
    memory_slept: bool,
}

#[derive(Default)]
struct State {
    store: Mutex<Store>,
    /// Pictures the pages are handing over (photos.rs).
    #[cfg_attr(not(windows), allow(dead_code))]
    photos: Mutex<photos::Photos>,
    unread: Mutex<HashMap<String, u32>>,
    live: Mutex<HashMap<String, Live>>,
    update: Mutex<Option<update::Update>>,
    panel_open: Mutex<bool>,
    /// The panel shows «Рассылка по базе» (the rail button) instead of the settings.
    panel_broadcast: Mutex<bool>,
    /// The panel shows «Автоответы» (the rail's «Автоответы») instead of the settings.
    panel_ai: Mutex<bool>,
    /// The panel shows «Автоповтор» (the rail's «Повтор»).
    panel_repeat: Mutex<bool>,
    /// The panel shows «Входящие» (the rail's «Входящие»).
    panel_inbox: Mutex<bool>,
    /// the inbox page shows «Все чаты» (every chat), not only the ones that wait
    panel_all: Mutex<bool>,
    /// The page shown in the content area last time (an account's label or the panel), so that a
    /// newly shown one plays its entry animation once.
    shown: Mutex<Option<String>>,
    last_cycle: Mutex<Option<Instant>>,
    /// One webview is built at a time, so two clicks never build the same label twice.
    building: Mutex<()>,
    /// Open microphone / camera prompts, oldest first.
    asks: Mutex<Vec<Ask>>,
    #[cfg_attr(not(windows), allow(dead_code))]
    ask_seq: AtomicU64,
    /// Рассылка по базе (broadcast.rs).
    broadcast: broadcast::Engine,
    /// Автоответы (autoreply.rs).
    autoreply: autoreply::Engine,
    /// Автоповтор (repeat.rs).
    repeat: repeat::Engine,
    /// «Входящие» (inbox.rs).
    inbox: inbox::Engine,
    /// «Блокировка» (lock.rs).
    lock: lock::Engine,
    /// Account → who drives its page now ("broadcast" / "autoreply"): never both at once.
    page_jobs: Mutex<HashMap<String, &'static str>>,
    /// The network changed, but WebView2 still holds the account's profile: it moves at the next
    /// start of the app.
    net_restart: Mutex<std::collections::HashSet<String>>,
    /// Fixed for the run: the shared browser goes through `net::APP_LANE` (the app had a proxy or
    /// WireGuard when it started), and how its calls go.
    root: Mutex<Root>,
    /// Pool accounts whose change is due but waits (account → why), and those the pool has no exit
    /// for. Only for the settings page.
    pool_wait: Mutex<HashMap<String, String>>,
    pool_short: Mutex<HashMap<String, pool::Short>>,
    /// One check of exits' IPs at a time.
    pool_probe: Mutex<()>,
    /// Account → recent page failures (crashes, stuck pages): `MAX_FAILURES` within `FAILURE_WINDOW`
    /// hold the account.
    failures: Mutex<HashMap<String, Vec<Instant>>>,
    /// Sleeping accounts waiting for their background check («Проверить сейчас» queues all of them):
    /// at most `WAKE_AT_ONCE` load at a time.
    check_queue: Mutex<std::collections::VecDeque<String>>,
    /// The checks of sleeping accounts stopped for memory (from `CHECK_MEMORY`, again below
    /// `CHECK_RESUME`).
    checks_paused: std::sync::atomic::AtomicBool,
}

#[derive(Default, Clone, Copy)]
struct Root {
    /// the local port of the shared browser's proxy, if it has one
    port: Option<u16>,
    calls_direct: bool,
}

#[derive(Clone, Serialize)]
struct AccountView {
    id: String,
    name: String,
    color: String,
    unread: u32,
    keep_awake: bool,
    personal_only: bool,
    phone: String,
    max_name: String,
    asleep: bool,
    checking: bool,
    checked_at: Option<u64>,
    media: Media,
    /// Sound is playing (a call in progress).
    audio: bool,
    /// Its own network setting (`None` = as the app), without passwords or keys.
    net: Option<net::View>,
    /// What it uses now.
    net_now: net::View,
    /// The profile still has to move for a network change: the account stays closed till then.
    net_waiting: bool,
    /// ...and it can only move after a restart of Hivo Max.
    net_restart: bool,
    /// The AI auto-reply in this account (`None` = off).
    ai: Option<autoreply::Badge>,
    /// It takes part in «Пул VPN и прокси»: its exit and when it changes (`None` = not in the pool).
    pool: Option<pool::Badge>,
}

#[derive(Clone, Serialize)]
struct Snapshot {
    accounts: Vec<AccountView>,
    active: Option<String>,
    groups: Groups,
    update: Option<update::Update>,
    settings: Settings,
    panel_open: bool,
    panel_broadcast: bool,
    panel_ai: bool,
    panel_repeat: bool,
    panel_inbox: bool,
    panel_all: bool,
    /// «Входящие»: unread chats in all loaded accounts.
    inbox_unread: u32,
    /// «Блокировка»: a password is set, and after how many minutes the app locks itself.
    lock: lock::View,
    /// Автоповтор: on, chats waiting.
    repeat: repeat::Summary,
    /// A broadcast is sending (trial or full run).
    broadcasting: bool,
    /// The network of the whole app.
    app_net: net::View,
    /// How calls go in this run (the setting applies after a restart).
    calls_direct_now: bool,
    /// «Пул VPN и прокси», without passwords or keys.
    pool: pool::View,
    version: String,
    build: u64,
    /// The app's files are not being saved: why (empty = all is well).
    save_problem: String,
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

/// Accounts with a network of their own (Windows): a WebView2 browser of their own, since a proxy
/// is set for a whole browser. The account's named profile lives inside it,
/// `EBWebView/WV2Profile_<id>`.
#[cfg_attr(not(windows), allow(dead_code))]
fn own_root<R: Runtime>(app: &AppHandle<R>, id: &str) -> PathBuf {
    let base = app
        .path()
        .app_local_data_dir()
        .expect("no app local data dir");
    let dir = base.join("net").join(id);
    // the first test build kept them in wg\<id>
    let old = base.join("wg").join(id);
    if !dir.exists() && old.exists() {
        let _ = std::fs::create_dir_all(base.join("net"));
        let _ = std::fs::rename(&old, &dir);
    }
    dir
}

/// The account's own network: its exit from the pool when it takes part and has one, else what
/// was set for it by hand.
fn own_net<'a>(store: &'a Store, a: &'a Account) -> Option<&'a Net> {
    if a.pool {
        if let Some(n) = store.pool.net_of(&a.id) {
            return Some(n);
        }
    }
    a.net.as_ref()
}

/// What the account uses now: its own setting, else the app's.
fn effective(store: &Store, a: &Account) -> Net {
    own_net(store, a)
        .cloned()
        .or_else(|| store.net.clone())
        .unwrap_or(Net::Direct)
}

/// Whether the account needs a browser of its own. The shared browser goes through the app's lane
/// when the app started with a proxy, else straight: an account that differs from that has its own.
fn wants_own(store: &Store, a: &Account, root: Root) -> bool {
    if root.port.is_some() {
        own_net(store, a).is_some()
    } else {
        !effective(store, a).is_direct()
    }
}

fn root<R: Runtime>(app: &AppHandle<R>) -> Root {
    *app.state::<State>().root.lk()
}

/// WebView2's arguments for a browser: wry's own, and for a proxied one its local port and calls
/// only through the proxy (TURN over TCP), unless the user let calls go straight.
#[cfg_attr(not(windows), allow(dead_code))]
fn browser_args(port: Option<u16>, calls_direct: bool) -> String {
    // the HTTP cache of each browser at most 64 MB: with dozens of accounts the default (a share of
    // the free disk each) fills gigabytes
    let mut a = String::from(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --disk-cache-size=67108864",
    );
    if let Some(port) = port {
        a.push_str(&format!(" --proxy-server=socks5://127.0.0.1:{port}"));
        a.push_str(if calls_direct {
            " --force-webrtc-ip-handling-policy=default_public_interface_only"
        } else {
            " --force-webrtc-ip-handling-policy=disable_non_proxied_udp"
        });
    }
    a
}

/// In a proxied page: Max's call signalling would use WebTransport (QUIC over UDP), which no proxy
/// carries. Without it Max uses its WebSocket, which goes through the proxy.
const NO_WEBTRANSPORT: &str = "try{Object.defineProperty(window,'WebTransport',{value:undefined,writable:false,configurable:false})}catch(e){}";

/// Moves a named profile from one WebView2 data directory to another (same disk: a rename). With
/// `with_key` the target also gets the source's «Local State», which holds the key the saved
/// sign-in (cookies) is encrypted with, so the account stays signed in. Fails while a browser still
/// has the profile open.
#[cfg_attr(not(windows), allow(dead_code))]
fn move_profile(
    from: &std::path::Path,
    to: &std::path::Path,
    id: &str,
    with_key: bool,
) -> std::io::Result<()> {
    let from_eb = from.join("EBWebView");
    let to_eb = to.join("EBWebView");
    let src = from_eb.join(format!("WV2Profile_{id}"));
    std::fs::create_dir_all(&to_eb)?;
    if with_key {
        let key = from_eb.join("Local State");
        if key.exists() {
            std::fs::copy(&key, to_eb.join("Local State"))?;
        }
    }
    if !src.exists() {
        return Ok(()); // a new account: nothing to move yet
    }
    let dst = to_eb.join(format!("WV2Profile_{id}"));
    if dst.exists() {
        std::fs::remove_dir_all(&dst)?;
    }
    std::fs::rename(&src, &dst)
}

/// Brings the account's data to where its network setting wants it: the shared browser, or a
/// browser of its own. Only while the account has no webview. True when the data is in place.
#[cfg(windows)]
fn place_profile<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let root = root(app);
    let (want, home) = {
        let state = app.state::<State>();
        let store = state.store.lk();
        match store.accounts.iter().find(|a| a.id == id) {
            Some(a) => (wants_own(&store, a, root), a.own_home),
            None => return false,
        }
    };
    if want == home {
        return true;
    }
    let own = own_root(app, id);
    let moved = if want {
        move_profile(&webview_root(app), &own, id, true)
    } else {
        move_profile(&own, &webview_root(app), id, false).map(|_| {
            let _ = std::fs::remove_dir_all(&own);
        })
    };
    if let Err(e) = &moved {
        eprintln!("network: profile of {id} not moved yet: {e}");
        return false;
    }
    let state = app.state::<State>();
    let mut store = state.store.lk();
    if let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) {
        a.own_home = want;
    }
    save_store(app, &store);
    true
}

/// Elsewhere every account already has a data directory of its own.
#[cfg(not(windows))]
fn place_profile<R: Runtime>(_app: &AppHandle<R>, _id: &str) -> bool {
    true
}

fn load_store<R: Runtime>(app: &AppHandle<R>) -> Store {
    let path = store_path(app);
    let mut store = match read_json::<Store>(&path) {
        Ok(store) => store,
        Err(why) => {
            app_log(
                app,
                &format!(
                    "{} and its .bak cannot be read ({why}): starting without saving",
                    path.display()
                ),
            );
            Store {
                load_failed: true,
                ..Store::default()
            }
        }
    };
    store.settings = store.settings.clone().clamp();
    let mut changed = migrate_media(&mut store);
    for a in &mut store.accounts {
        if let Some(conf) = a.legacy_wg.take() {
            a.net.get_or_insert(Net::Wg { conf });
            changed = true;
        }
    }
    if changed {
        save_store(app, &store);
    }
    store
}

/// Why the app's files are not being saved now (a full or write-protected disk, a file that could not
/// be read at start); empty = all is well. The settings page and the rail tell the user.
static SAVE_PROBLEM: Mutex<String> = Mutex::new(String::new());

fn file_name(path: &std::path::Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

pub(crate) fn save_problem(text: String) {
    *SAVE_PROBLEM.lock().unwrap_or_else(|e| e.into_inner()) = text;
}

/// A module's file could not be read at start and is left as it is in this run.
pub(crate) fn note_unreadable(path: &std::path::Path) {
    save_problem(format!(
        "Файл {} повреждён. Hivo Max его не перезаписывает, поэтому изменения после перезапуска пропадут.",
        file_name(path)
    ));
}

/// A JSON file of the app (accounts, broadcast, autoreply, repeat), else its .bak (the save before).
/// No file at all: a fresh start. A file
/// that cannot be read (held by another program, a disk error) is tried a few times; a broken one is
/// kept as .bad. Err when neither the file nor the .bak gives a state: the caller must not save over it.
pub(crate) fn read_json<T: serde::de::DeserializeOwned + Default>(
    path: &std::path::Path,
) -> Result<T, String> {
    fn bytes(p: &std::path::Path) -> std::io::Result<Vec<u8>> {
        let mut tries = 0;
        loop {
            match std::fs::read(p) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound && tries < 3 => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(100));
                }
                other => return other,
            }
        }
    }
    let bak = path.with_extension("json.bak");
    let why = match bytes(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !bak.exists() => {
            return Ok(T::default());
        }
        Err(e) => e.to_string(),
        Ok(data) => match serde_json::from_slice::<T>(&data) {
            Ok(v) => return Ok(v),
            Err(e) => {
                let _ = std::fs::write(path.with_extension("json.bad"), &data);
                e.to_string()
            }
        },
    };
    bytes(&bak)
        .map_err(|e| e.to_string())
        .and_then(|data| serde_json::from_slice::<T>(&data).map_err(|e| e.to_string()))
        .map_err(|e| {
            note_unreadable(path);
            format!("{why}; .bak: {e}")
        })
}

/// Writes a JSON file of the app: to a temp file first, the previous one stays as `.json.bak`.
pub(crate) fn save_json(path: &std::path::Path, data: &[u8]) {
    if let Err(e) = write_json(path, data) {
        eprintln!("hivomax: {} is not saved: {e}", path.display());
        save_problem(format!(
            "Не удалось сохранить {}: {e}. Проверьте место на диске.",
            file_name(path)
        ));
        return;
    }
    let mut p = SAVE_PROBLEM.lock().unwrap_or_else(|e| e.into_inner());
    if p.starts_with("Не удалось сохранить") {
        p.clear();
    }
}

fn write_json(path: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, data)?;
    if path.exists() {
        let _ = std::fs::copy(path, path.with_extension("json.bak"));
    }
    std::fs::rename(&tmp, path)
}

/// A line in `hivomax.log` in the app's data folder (the app has no console). Kept small.
fn app_log<R: Runtime>(app: &AppHandle<R>, line: &str) {
    use std::io::Write;
    eprintln!("hivomax: {line}");
    let Ok(dir) = app.path().app_data_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("hivomax.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 256 * 1024) {
        let _ = std::fs::rename(&path, dir.join("hivomax.log.old"));
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(f, "{} {line}", now_secs());
    }
}

/// 0.1.4 asked before every call, and Max showed its own «Разрешите доступ к микрофону в
/// настройках браузера» on top: calls now just work; «Запретить» stays as chosen.
/// Returns true if something changed.
fn migrate_media(store: &mut Store) -> bool {
    if store.media_v >= 1 {
        return false;
    }
    for a in &mut store.accounts {
        for d in [Device::Mic, Device::Camera] {
            if a.media.get(d) == Access::Ask {
                a.media.set(d, Access::Allow);
            }
        }
    }
    store.media_v = 1;
    !store.accounts.is_empty()
}

fn save_store<R: Runtime>(app: &AppHandle<R>, store: &Store) {
    static REFUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if store.load_failed {
        if !REFUSED.swap(true, Ordering::Relaxed) {
            app_log(
                app,
                "the saved state could not be read at start: it is not overwritten in this run",
            );
        }
        return;
    }
    let Ok(data) = serde_json::to_vec_pretty(store) else {
        return;
    };
    save_json(&store_path(app), &data);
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
    app.state::<State>().store.lk().settings.clone()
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

/// Schemes a page may navigate to inside the webview.
fn page_scheme(url: &Url) -> bool {
    matches!(
        url.scheme(),
        "http" | "https" | "about" | "blob" | "data" | "tauri"
    )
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

/// web.max.ru itself: the messenger, not a link that belongs in the browser.
fn is_web_max(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str() == Some("web.max.ru")
}

/// A request from an account's page to open Max in a new window: switches to that account
/// in the main window and, for a deep link (a chat), opens it there.
fn open_in_app<R: Runtime>(app: &AppHandle<R>, id: &str, url: Url) {
    let app = app.clone();
    let id = id.to_string();
    // Called from a WebView2 event: never touch webviews from inside it.
    std::thread::spawn(move || {
        if let Some(w) = app.get_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        let known = app
            .state::<State>()
            .store
            .lk()
            .accounts
            .iter()
            .any(|a| a.id == id);
        if !known {
            return;
        }
        select(&app, &id);
        if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
            if let Some(webview) = app.get_webview(&label_of(&id)) {
                if webview.url().ok().as_ref() != Some(&url) {
                    let _ = webview.navigate(url);
                }
            }
        }
    });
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
    if let Some(w) = app.get_webview(lock::LABEL) {
        let _ = w.set_position(LogicalPosition::new(0.0, 0.0));
        let _ = w.set_size(size);
    }
    let (pos, sz) = content_bounds(app);
    for (label, webview) in app.webviews() {
        if label.starts_with(ACCOUNT_PREFIX) || label == PANEL_LABEL {
            let _ = webview.set_position(pos);
            let _ = webview.set_size(sz);
        } else if label == ASK_LABEL {
            let (p, s) = ask_bounds(pos, sz);
            let _ = webview.set_position(p);
            let _ = webview.set_size(s);
        }
    }
}

/// The prompt sits in the top right corner of the Max page, like a browser's.
fn ask_bounds(
    pos: LogicalPosition<f64>,
    size: LogicalSize<f64>,
) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let w = ASK_WIDTH.min((size.width - 24.0).max(200.0));
    let h = ASK_HEIGHT.min(size.height.max(120.0));
    (
        LogicalPosition::new(pos.x + (size.width - w - 12.0).max(0.0), pos.y + 12.0),
        LogicalSize::new(w, h),
    )
}

fn local_page<R: Runtime>(app: &AppHandle<R>, label: &str, page: &str) -> WebviewBuilder<R> {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut b = WebviewBuilder::new(label, WebviewUrl::App(page.into()))
        .disable_drag_drop_handler()
        // «Проверить микрофон / камеру» in the settings page; nothing else of ours needs devices.
        .on_permission_request(|webview, kind| match kind {
            PermissionKind::Microphone | PermissionKind::Camera
                if webview.label() == PANEL_LABEL =>
            {
                PermissionResponse::Allow
            }
            PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Deny,
            _ => PermissionResponse::Default,
        });
    // Same WebView2 environment (and so the same arguments) as the accounts that follow the app's
    // network; accounts with a network of their own have browsers of their own.
    #[cfg(windows)]
    {
        let root = root(app);
        b = b
            .data_directory(webview_root(app))
            .additional_browser_args(&browser_args(root.port, root.calls_direct));
    }
    #[cfg(not(windows))]
    let _ = app;
    b
}

impl Store {
    fn clean_groups(&mut self) {
        let known = self.accounts.iter().map(|a| a.id.clone()).collect();
        self.groups = std::mem::take(&mut self.groups).cleaned(&known);
    }
}

/// «Тихие часы» of one account, in minutes of the day: its group's, else the common ones.
fn silence<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<(u32, u32)> {
    let state = app.state::<State>();
    let store = state.store.lk();
    let s = &store.settings;
    let common = night::hours(&s.quiet_from, &s.quiet_to).filter(|_| s.quiet);
    groups::silence(store.groups.of(id), common)
}

/// The same for the page: personal.js keeps back its notifications between these minutes of the day.
fn quiet_script<R: Runtime>(app: &AppHandle<R>, id: &str) -> String {
    match silence(app, id) {
        Some((from, to)) => format!("window.__hvQuiet = [{from}, {to}];"),
        None => "window.__hvQuiet = null;".into(),
    }
}

/// Every loaded page learns its quiet hours again (the settings or the groups have changed).
fn push_quiet<R: Runtime>(app: &AppHandle<R>) {
    for (label, w) in app.webviews() {
        if let Some(id) = label.strip_prefix(ACCOUNT_PREFIX) {
            let _ = w.eval(quiet_script(app, id));
        }
    }
}

/// It is «Тихие часы» now: a sleeping account's new messages raise no notification either.
fn quiet_now<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    silence(app, id)
        .is_some_and(|(from, to)| night::window_key(from, to, night::clock_min()).is_some())
}

fn permission<R: Runtime>(webview: &Webview<R>, kind: PermissionKind) -> PermissionResponse {
    let app = webview.app_handle();
    if kind == PermissionKind::Notifications && !settings(app).notifications {
        return PermissionResponse::Deny;
    }
    let id = webview
        .label()
        .strip_prefix(ACCOUNT_PREFIX)
        .unwrap_or_default();
    guard::permission(kind, &account_media(app, id))
}

fn account_media<R: Runtime>(app: &AppHandle<R>, id: &str) -> Media {
    app.state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .find(|a| a.id == id)
        .map(|a| a.media)
        .unwrap_or_default()
}

// ---------- calls: microphone / camera prompt ----------

/// Our WebView2 handler asks here what to do with a microphone / camera request of account `id`.
#[cfg(windows)]
fn media_decide<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    device: Device,
    origin: &str,
) -> media::win::Decision {
    use media::win::Decision;
    // Only Max itself (web.max.ru and its call frames), never a page it linked to.
    let trusted = Url::parse(origin)
        .ok()
        .is_some_and(|u| u.scheme() == "https" && host_allowed(&u));
    if !trusted {
        return Decision::Deny;
    }
    match account_media(app, id).get(device) {
        Access::Allow => Decision::Allow,
        Access::Block => {
            ask_push(app, id, device, true, false, false);
            Decision::Deny
        }
        Access::Ask => Decision::Wait(ask_push(app, id, device, false, false, false)),
    }
}

/// The page could not get a device although the account allows it (guard.rs waits a few seconds
/// first, so a fallback that Max's call code tries next, such as another microphone, is not
/// reported). Only when Windows' own privacy switch is off does the hint say Windows refused;
/// otherwise the device is busy, missing or held by another program (Krisp, another call app),
/// and the hint says that. `media-ok` (the page got the device after all) takes the hint away.
#[cfg(windows)]
fn media_error<R: Runtime>(app: &AppHandle<R>, id: &str, source: &str, text: &str) {
    let trusted = Url::parse(source)
        .ok()
        .is_some_and(|u| u.scheme() == "https" && host_allowed(&u));
    if !trusted {
        return;
    }
    let mut parts = text.split(':').skip(1);
    let (Some(what), Some(dev)) = (parts.next(), parts.next()) else {
        return;
    };
    let device = match dev {
        "camera" => Device::Camera,
        _ => Device::Mic,
    };
    match what {
        "media-ok" => hints_drop(app, id, device),
        "media-error" if account_media(app, id).get(device) == Access::Allow => {
            let busy = !privacy::denied(device);
            ask_push(app, id, device, false, true, busy);
        }
        _ => {}
    }
}

/// Takes away the Windows / busy hints of one account and device.
#[cfg(windows)]
fn hints_drop<R: Runtime>(app: &AppHandle<R>, id: &str, device: Device) {
    let state = app.state::<State>();
    let changed = {
        let mut asks = state.asks.lk();
        let n = asks.len();
        asks.retain(|a| !(a.system && a.account == id && a.device == device));
        asks.len() != n
    };
    if changed {
        asks_changed(app);
    }
}

/// Windows' own privacy switches, as Settings → Privacy → Microphone / Camera keeps them.
#[cfg(windows)]
mod privacy {
    use super::Device;
    use winreg::{
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE},
        RegKey, HKEY,
    };

    const STORE: &str =
        r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore";

    fn deny(root: HKEY, path: &str) -> bool {
        RegKey::predef(root)
            .open_subkey(path)
            .and_then(|k| k.get_value::<String, _>("Value"))
            .is_ok_and(|v| v.eq_ignore_ascii_case("Deny"))
    }

    /// True when Windows turns the device off for desktop apps: for the whole computer, for this
    /// user, or «Разрешить классическим приложениям доступ».
    pub fn denied(device: Device) -> bool {
        let base = format!(
            r"{STORE}\{}",
            match device {
                Device::Mic => "microphone",
                Device::Camera => "webcam",
            }
        );
        deny(HKEY_LOCAL_MACHINE, &base)
            || deny(HKEY_CURRENT_USER, &base)
            || deny(HKEY_CURRENT_USER, &format!(r"{base}\NonPackaged"))
    }
}

/// Puts the account's microphone / camera choice where the page sees it at once: its WebView2
/// profile and `navigator.permissions` (guard.rs).
fn apply_media<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Some(w) = app.get_webview(&label_of(id)) else {
        return;
    };
    let media = account_media(app, id);
    let _ = w.eval(format!(
        "window.__hvMedia && window.__hvMedia({})",
        media::page_state(&media)
    ));
    #[cfg(windows)]
    let _ = w.with_webview(move |pw| {
        if let Ok(core) = unsafe { pw.controller().CoreWebView2() } {
            media::win::sync_profile(&core, MAX_ORIGINS, &media);
        }
    });
}

/// Adds a prompt (or, for a refused request, a hint) and shows the prompt view. Returns its id.
#[cfg_attr(not(windows), allow(dead_code))]
fn ask_push<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    device: Device,
    blocked: bool,
    system: bool,
    busy: bool,
) -> u64 {
    let state = app.state::<State>();
    let (name, color) = state
        .store
        .lk()
        .accounts
        .iter()
        .find(|a| a.id == id)
        .map(|a| (a.name.clone(), a.color.clone()))
        .unwrap_or_default();
    let seq = state.ask_seq.fetch_add(1, Ordering::Relaxed) + 1;
    {
        let mut asks = state.asks.lk();
        // One hint per account and device is enough.
        if (blocked || system)
            && asks.iter().any(|a| {
                a.blocked == blocked
                    && a.system == system
                    && a.busy == busy
                    && a.account == id
                    && a.device == device
            })
        {
            return seq;
        }
        // A newer system hint replaces the older one (busy ↔ Windows refused).
        if system {
            asks.retain(|a| !(a.system && a.account == id && a.device == device));
        }
        asks.push(Ask {
            id: seq,
            account: id.to_string(),
            name,
            color,
            device,
            blocked,
            system,
            busy,
        });
    }
    asks_changed(app);
    seq
}

/// Shows or removes the prompt view to match the open prompts.
fn asks_changed<R: Runtime>(app: &AppHandle<R>) {
    let asks = app.state::<State>().asks.lk().clone();
    // locked: the prompt waits until the password is entered
    if asks.is_empty() || lock::is_locked(app) {
        if let Some(w) = app.get_webview(ASK_LABEL) {
            let _ = w.close();
        }
        return;
    }
    if app.get_webview(ASK_LABEL).is_some() {
        let _ = app.emit_to(ASK_LABEL, "asks", asks);
        return;
    }
    // Built off the current thread: this may run inside a WebView2 event, and building a webview
    // there would wait for the very thread it blocks. Built anew each time, so it is above every
    // Max page (they are created later, on demand).
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<State>();
        let _building = state.building.lk();
        if app.get_webview(ASK_LABEL).is_some() || lock::is_locked(&app) {
            return;
        }
        let Some(window) = app.get_window("main") else {
            return;
        };
        let (pos, size) = content_bounds(&app);
        let (p, s) = ask_bounds(pos, size);
        if let Ok(w) = window.add_child(local_page(&app, ASK_LABEL, "ask.html"), p, s) {
            let _ = w.set_focus();
        }
    });
}

/// Drops the prompts of an account whose page went away (asleep, reloaded, removed).
fn asks_drop_account<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let state = app.state::<State>();
    let dropped: Vec<u64> = {
        let mut asks = state.asks.lk();
        let ids = asks
            .iter()
            .filter(|a| a.account == id)
            .map(|a| a.id)
            .collect();
        asks.retain(|a| a.account != id);
        ids
    };
    if !dropped.is_empty() {
        finish_requests(app, dropped, false);
        asks_changed(app);
    }
}

/// Answers the waiting WebView2 requests (on the UI thread, where they live).
#[cfg_attr(not(windows), allow(unused_variables))]
fn finish_requests<R: Runtime>(app: &AppHandle<R>, ids: Vec<u64>, allow: bool) {
    #[cfg(windows)]
    let _ = app.run_on_main_thread(move || {
        for id in ids {
            media::win::answer(id, allow);
        }
    });
}

/// Registers an account in the live table. A sleeping account gets no webview until it wakes.
fn ensure_live<R: Runtime>(app: &AppHandle<R>, id: &str, asleep: bool) {
    app.state::<State>()
        .live
        .lk()
        .entry(id.to_string())
        .or_insert(Live {
            last_used: (!asleep).then(Instant::now),
            asleep,
            ..Live::default()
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
    let _building = state.building.lk();
    if app.get_webview(&label).is_some() {
        return;
    }
    let Some(window) = app.get_window("main") else {
        return;
    };
    // A proxy or WireGuard: the account goes online only through it. If it cannot start or the
    // profile cannot move yet, the account stays closed rather than going online without it.
    let root = root(app);
    let (eff, own) = {
        let state = app.state::<State>();
        let store = state.store.lk();
        match store.accounts.iter().find(|a| a.id == id) {
            Some(a) => (effective(&store, a), wants_own(&store, a, root)),
            None => return,
        }
    };
    if !place_profile(app, id) {
        return;
    }
    let rt = tauri::async_runtime::handle();
    // its own lane (Windows: when it has a browser of its own; elsewhere every account has one)
    let own_lane = if cfg!(windows) { own } else { !eff.is_direct() };
    let lane_port = if own_lane && !demo() {
        match net::set_lane(rt.inner(), id, Some(&eff)) {
            Ok(port) => Some(port),
            Err(e) => {
                eprintln!("network: {id}: {e}");
                return;
            }
        }
    } else {
        None
    };
    let proxied = lane_port.is_some() || (cfg!(windows) && !own && root.port.is_some());
    let url = account_url(app, id);
    let settings = settings(app);
    let media = account_media(app, id);
    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .initialization_script_for_all_frames(guard::init_script(settings.files, &media))
        // Smooth transitions for what Max shows without one (ui/motion.js); top frame only.
        .initialization_script(MOTION_SCRIPT)
        // «/» templates in the message field (src/templates.js); top frame only.
        .initialization_script(FONT_SCRIPT.as_str())
        .initialization_script(MAXDOM_SCRIPT)
        .initialization_script(PHONE_SCRIPT)
        .initialization_script(PHOTOS_SCRIPT)
        .initialization_script(templates_script(app))
        .initialization_script(labels_script(app, id))
        .initialization_script(quiet_script(app, id))
        .initialization_script(lock::script(lock::is_locked(app)))
        .initialization_script(PERSONAL_SCRIPT.replace(
            "__PERSONAL__",
            if personal_only(app, id) {
                "true"
            } else {
                "false"
            },
        ))
        .initialization_script_for_all_frames(if proxied { NO_WEBTRANSPORT } else { "" })
        .on_permission_request(|webview, kind| permission(&webview, kind))
        .on_download(|webview, event| match event {
            DownloadEvent::Requested { url, destination } => {
                let name = destination.file_name().unwrap_or_default();
                if photos::wants_normal(&url, &name.to_string_lossy()) {
                    save_photo(&webview, &url);
                    return false;
                }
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
        // A reloaded page runs the scripts it was made with: what has changed since is said again.
        .on_page_load(|webview, _| {
            let app = webview.app_handle();
            let id = webview
                .label()
                .strip_prefix(ACCOUNT_PREFIX)
                .unwrap_or_default();
            let _ = webview.eval(quiet_script(app, id));
            let _ = webview.eval(lock::script(lock::is_locked(app)));
        })
        .on_navigation(|url| {
            if !page_scheme(url) {
                // max://, ms-…: and other app links would start another program (the
                // desktop MAX app) next to Hivo Max.
                false
            } else if demo() || host_allowed(url) {
                true
            } else {
                open_external(url);
                false
            }
        })
        .on_new_window({
            let app = app.clone();
            let id = id.to_string();
            move |url, _features| {
                if is_web_max(&url) {
                    // The Max page asks for another Max window (a click on its notification,
                    // «open in new tab»): show this account in the app instead of a second
                    // Max in a browser / popup window.
                    open_in_app(&app, &id, url);
                    NewWindowResponse::Deny
                } else if url.scheme() == "https"
                    && host_allowed(&url)
                    && url.host_str().is_some_and(|h| !h.ends_with("max.ru"))
                {
                    // VK ID / Gosuslugi sign-in popups: same profile, inside the app.
                    NewWindowResponse::Allow
                } else {
                    open_external(&url);
                    NewWindowResponse::Deny
                }
            }
        })
        .on_document_title_changed({
            let id = id.to_string();
            move |webview: Webview<R>, title: String| {
                if !page_report(webview.app_handle(), &id, &title) {
                    on_title(webview.app_handle(), &id, &title)
                }
            }
        });

    #[cfg(windows)]
    {
        builder = if own {
            // a browser of its own, whose only way out is the account's lane
            let calls_direct = settings.calls_direct || eff.is_direct();
            builder
                .data_directory(own_root(app, id))
                .additional_browser_args(&browser_args(lane_port, calls_direct))
        } else {
            builder
                .data_directory(webview_root(app))
                .additional_browser_args(&browser_args(root.port, root.calls_direct))
        };
        if let Some(bytes) = id_bytes(id) {
            builder = builder.profile_identifier(bytes);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (webview_root(app), own);
        builder = builder.data_directory(profile_dir(app, id));
        if let Some(port) = lane_port {
            if let Ok(url) = format!("socks5://127.0.0.1:{port}").parse() {
                builder = builder.proxy_url(url);
            }
        }
    }

    let (pos, size) = content_bounds(app);
    match window.add_child(builder, pos, size) {
        Ok(webview) => {
            mark_loading(app, id);
            if !visible {
                let _ = webview.hide();
            }
            if settings.zoom != 100 {
                let _ = webview.set_zoom(settings.zoom as f64 / 100.0);
            }
            #[cfg(windows)]
            hook_media(app, &webview, id);
            #[cfg(windows)]
            watch_process_failures(app, &webview, id);
        }
        Err(e) => eprintln!("cannot create webview for {id}: {e}"),
    }
}

/// What our own scripts in an account page say through its title (or, when it is long, through
/// `__hvSay`, guard.rs). True = it was ours, not a title. Every module has a tag of its own; the
/// first one that knows the tag takes the report.
fn page_report<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    (title.starts_with('\u{2063}') && beat_title(app, id, title))
        || broadcast::on_title(app, title)
        || autoreply::on_title(app, title)
        || autoreply::on_help(app, id, title)
        || repeat::on_title(app, title)
        || inbox::on_title(app, id, title)
        || hotkey_title(app, title)
        || meta_title(app, id, title)
        || number_title(app, id, title)
        || profile_title(app, id, title)
}

/// Our microphone / camera handler and the «sound is playing» flag for an account page.
#[cfg(windows)]
fn hook_media<R: Runtime>(app: &AppHandle<R>, webview: &Webview<R>, id: &str) {
    let app = app.clone();
    let id = id.to_string();
    let _ = webview.with_webview(move |pw| {
        let Ok(core) = (unsafe { pw.controller().CoreWebView2() }) else {
            return;
        };
        let (a1, id1) = (app.clone(), id.clone());
        let (a2, id2) = (app.clone(), id.clone());
        let media = account_media(&app, &id);
        media::win::attach(
            &core,
            MAX_ORIGINS,
            &media,
            move |device, origin| media_decide(&a1, &id1, device, origin),
            move |playing| {
                let changed = app
                    .state::<State>()
                    .live
                    .lk()
                    .get_mut(&id)
                    .is_some_and(|l| std::mem::replace(&mut l.audio, playing) != playing);
                if changed {
                    // Off the UI thread: reconcile may wake or put pages to sleep.
                    let app = app.clone();
                    std::thread::spawn(move || {
                        reconcile(&app);
                        notify_changed(&app);
                    });
                }
            },
            move |source, text| {
                if let Some(json) = text.strip_prefix("hivomax:photo:") {
                    photo_message(&a2, &id2, &source, json);
                } else if let Some(report) = text.strip_prefix("hivomax:say:") {
                    if from_max(&source) {
                        page_report(&a2, &id2, report);
                    }
                } else {
                    media_error(&a2, &id2, &source, &text);
                }
            },
        );
    });
}

/// Ctrl+K in an account page (labels.js reports it through the title): the account finder.
fn hotkey_title<R: Runtime>(app: &AppHandle<R>, title: &str) -> bool {
    if !title.starts_with("\u{2063}HVK:") {
        return false;
    }
    let app = app.clone();
    std::thread::spawn(move || open_panel_for(&app, None, Some("switch".into())));
    true
}

/// What to do when a page process of an account fails (WebView2 ProcessFailed), as in Hovi Space.
#[derive(Debug, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Recovery {
    /// the page process crashed, was killed (out of memory) or hangs: load the page again
    Reload,
    /// the account's browser process is gone: build the account's page again
    Restart,
    /// failed again and again within a few minutes: the account sleeps until it is opened
    Sleep,
    /// GPU, utility and other helper processes: WebView2 starts them again by itself
    Nothing,
}

/// Failures within this time count together; more than `MAX_FAILURES` put the account to sleep.
#[cfg_attr(not(windows), allow(dead_code))]
const FAILURE_WINDOW: Duration = Duration::from_secs(180);
const MAX_FAILURES: usize = 3;

#[cfg_attr(not(windows), allow(dead_code))]
fn recovery_for(kind: i32, recent_failures: usize) -> Recovery {
    // COREWEBVIEW2_PROCESS_FAILED_KIND: 0 browser exited, 1 render exited, 2 render unresponsive,
    // 3 frame render exited, 4 utility, 5 sandbox helper, 6 gpu, 7 ppapi plugin, 8 ppapi broker
    let base = match kind {
        0 => Recovery::Restart,
        1 | 2 => Recovery::Reload,
        _ => return Recovery::Nothing,
    };
    if recent_failures > MAX_FAILURES {
        Recovery::Sleep
    } else {
        base
    }
}

/// Without this a crashed or hung account page stays white or frozen until the app is restarted;
/// with many accounts Windows kills page processes when memory runs short. Other accounts never
/// notice: each has its own page process.
#[cfg(windows)]
fn watch_process_failures<R: Runtime>(app: &AppHandle<R>, webview: &Webview<R>, id: &str) {
    let app = app.clone();
    let id = id.to_string();
    let _ = webview.with_webview(move |pw| {
        use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND;
        use webview2_com::ProcessFailedEventHandler;
        let Ok(core) = (unsafe { pw.controller().CoreWebView2() }) else {
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            unsafe { args.ProcessFailedKind(&mut kind)? };
            let recent = if matches!(kind.0, 0..=2) {
                note_failure(&app, &id)
            } else {
                0
            };
            match recovery_for(kind.0, recent) {
                Recovery::Nothing => {}
                Recovery::Reload => {
                    if let Some(core) = sender {
                        mark_loading(&app, &id);
                        unsafe {
                            let _ = core.Reload();
                        }
                    }
                }
                Recovery::Restart => {
                    let (app, id) = (app.clone(), id.clone());
                    std::thread::spawn(move || rebuild_account(&app, &id));
                }
                Recovery::Sleep => {
                    let (app, id) = (app.clone(), id.clone());
                    std::thread::spawn(move || hold_account(&app, &id));
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        unsafe {
            let _ = core.add_ProcessFailed(&handler, &mut token);
        }
    });
}

fn on_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) {
    let state = app.state::<State>();
    {
        let live = state.live.lk();
        // An unloaded page says nothing about the account: keep its last known counter.
        if live.get(id).is_none_or(|l| l.asleep) || title.is_empty() || title == BLANK {
            return;
        }
    }
    let n = parse_unread(title);
    let previous = state.unread.lk().insert(id.to_string(), n);
    let checking = {
        let mut live = state.live.lk();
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
    if checking && n > previous.unwrap_or(0) && settings(app).notifications && !quiet_now(app, id) {
        let name = state
            .store
            .lk()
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

/// Напоминания по чату: a due reminder of any account becomes a notification, once (remind.rs).
fn remind_tick<R: Runtime>(app: &AppHandle<R>) {
    let now = now_secs() * 1000;
    let shown: Vec<(String, String)> = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let due = remind::due(&store.meta, &store.told, now);
        if due.is_empty() {
            return;
        }
        let mut shown = Vec::new();
        for d in due {
            let account = store
                .accounts
                .iter()
                .find(|a| a.id == d.account)
                .map(|a| a.name.clone())
                .unwrap_or_default();
            let title = format!(
                "Напоминание · {}",
                if d.chat.is_empty() { &account } else { &d.chat }
            );
            let body = if d.text.is_empty() {
                format!("Пора вернуться к чату ({account})")
            } else {
                format!("{} ({account})", d.text)
            };
            store.told.insert(d.key, now);
            shown.push((title, body));
        }
        remind::prune(&mut store.told, now);
        save_store(app, &store);
        shown
    };
    let locked = lock::is_locked(app);
    for (title, body) in shown {
        let (title, body) = if locked {
            ("Напоминание".into(), format!("Откройте {APP_NAME}"))
        } else {
            (title, body)
        };
        let _ = app.notification().builder().title(title).body(body).show();
    }
}

/// Shows the active account (or the settings panel), hides everything else.
fn show_current<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<State>();
    let panel_open = *state.panel_open.lk();
    let want = state.store.lk().active.as_deref().map(label_of);
    let locked = lock::is_locked(app);
    let target = if locked {
        None
    } else if panel_open {
        Some(PANEL_LABEL.to_string())
    } else {
        want.clone()
    };
    let changed = {
        let mut shown = state.shown.lk();
        let changed = *shown != target;
        shown.clone_from(&target);
        changed
    };
    for (label, webview) in app.webviews() {
        if label == RAIL_LABEL {
            let _ = if locked {
                webview.hide()
            } else {
                webview.show()
            };
        } else if label == PANEL_LABEL {
            if panel_open && !locked {
                let _ = webview.show();
                let _ = webview.set_focus();
            } else {
                let _ = webview.hide();
            }
        } else if label.starts_with(ACCOUNT_PREFIX) {
            if !panel_open && !locked && Some(&label) == want.as_ref() {
                let _ = webview.show();
                let _ = webview.set_focus();
                // another account or back from the settings: the page slides in (motion.js)
                if changed {
                    let _ = webview.eval("window.__hvEnter && window.__hvEnter()");
                }
            } else {
                let _ = webview.hide();
            }
        }
    }
}

fn set_asleep<R: Runtime>(app: &AppHandle<R>, id: &str, asleep: bool) {
    {
        let state = app.state::<State>();
        let mut live = state.live.lk();
        let Some(l) = live.get_mut(id) else {
            return;
        };
        if l.asleep == asleep {
            return;
        }
        l.asleep = asleep;
        l.audio = false;
        l.loaded_at = (!asleep).then(Instant::now);
        l.beat = None;
        l.online = None;
    }
    if asleep {
        asks_drop_account(app, id);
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
    // Held (failing) or put to sleep for memory: stays asleep, whatever else wants it, until opened.
    let kept_off = |id: &String| {
        Some(id) != store.active.as_ref()
            && live
                .get(id)
                .is_some_and(|l| l.memory_slept || l.held_until.is_some_and(|t| t > now))
    };
    let s = &store.settings;
    if !s.sleep {
        return store
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .filter(|id| !kept_off(id))
            .collect();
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
        .filter(|a| !kept_off(&a.id))
        .filter(|a| {
            let l = live.get(&a.id);
            Some(&a.id) == store.active.as_ref()
                || a.keep_awake
                || l.is_some_and(|l| l.audio && !l.asleep)
                || l.is_some_and(|l| l.broadcast)
                || l.is_some_and(|l| l.autoreply)
                || l.is_some_and(|l| l.repeat)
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
        let store = state.store.lk();
        let live = state.live.lk();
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
        let was = app.state::<State>().live.lk().get(&id).map(|l| l.asleep);
        if was.is_some_and(|w| w != should_sleep) {
            set_asleep(app, &id, should_sleep);
            changed = true;
        }
    }
    if changed {
        notify_changed(app);
    }
}

/// Every check interval: loads the sleeping accounts checked longest ago, for `CHECK_SECS`; at most
/// `WAKE_AT_ONCE` at a time («Проверить сейчас» queues all of them). Nothing is checked while the
/// computer is offline (a page could not load anyway) or while memory is short.
fn sleep_tick<R: Runtime>(app: &AppHandle<R>, force: bool) {
    let s = settings(app);
    let state = app.state::<State>();
    let now = Instant::now();
    if !s.sleep || is_offline(app) {
        if !s.sleep {
            state.check_queue.lk().clear();
        }
        reconcile(app);
        return;
    }
    let memory = memory_load();
    let paused = if memory.is_some_and(|m| m >= CHECK_MEMORY) {
        true
    } else if memory.is_none_or(|m| m < CHECK_RESUME) {
        false
    } else {
        state.checks_paused.load(Ordering::Relaxed)
    };
    state.checks_paused.store(paused, Ordering::Relaxed);
    let due = {
        let mut last = state.last_cycle.lk();
        let interval = Duration::from_secs(s.check_every_min as u64 * 60);
        let due = force || last.is_none_or(|t| now.duration_since(t) >= interval);
        if due {
            *last = Some(now);
        }
        due
    };
    if paused && !force {
        reconcile(app);
        return;
    }
    {
        let mut live = state.live.lk();
        let mut queue = state.check_queue.lk();
        if due {
            let mut sleeping: Vec<(&String, &Live)> = live
                .iter()
                .filter(|(id, l)| l.asleep && !queue.contains(id) && checkable(l, now))
                .collect();
            sleeping.sort_by_key(|(_, l)| l.last_check);
            let batch = if force { usize::MAX } else { CHECK_BATCH };
            queue.extend(sleeping.into_iter().take(batch).map(|(id, _)| id.clone()));
        }
        let at_once = if memory.is_some_and(|m| m >= CHECK_BUSY) {
            1
        } else {
            WAKE_AT_ONCE
        };
        let mut checking = live
            .values()
            .filter(|l| l.wake_until.is_some_and(|t| t > now))
            .count();
        while checking < at_once {
            let Some(id) = queue.pop_front() else {
                break;
            };
            // opened, removed or held meanwhile: nothing to check
            let Some(l) = live.get_mut(&id).filter(|l| l.asleep && checkable(l, now)) else {
                continue;
            };
            l.wake_until = Some(now + Duration::from_secs(CHECK_SECS));
            l.last_check = Some(now);
            checking += 1;
        }
    }
    reconcile(app);
}

/// A sleeping account that may be woken for a background check (not held, not slept for memory).
fn checkable(l: &Live, now: Instant) -> bool {
    !l.memory_slept && l.held_until.is_none_or(|t| t <= now)
}

/// Sleeping accounts loaded for a background check at the same time.
const WAKE_AT_ONCE: usize = 3;
/// Memory in use from which no background check starts, and again only below `CHECK_RESUME`; from
/// `CHECK_BUSY` one check at a time.
const CHECK_MEMORY: u32 = 75;
const CHECK_RESUME: u32 = 70;
const CHECK_BUSY: u32 = 65;
/// Memory in use from which awake accounts not opened for longest go to sleep, one every check.
const MEMORY_HIGH: u32 = 88;

/// Share of the computer's memory in use, in percent (Windows), or None where it is not known.
fn memory_load() -> Option<u32> {
    #[cfg(windows)]
    {
        #[repr(C)]
        #[allow(non_snake_case)]
        struct MemoryStatusEx {
            dwLength: u32,
            dwMemoryLoad: u32,
            ullTotalPhys: u64,
            ullAvailPhys: u64,
            ullTotalPageFile: u64,
            ullAvailPageFile: u64,
            ullTotalVirtual: u64,
            ullAvailVirtual: u64,
            ullAvailExtendedVirtual: u64,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
        }
        // SAFETY: a plain C struct of integers, its size given in dwLength as the API asks.
        let mut m: MemoryStatusEx = unsafe { std::mem::zeroed() };
        m.dwLength = std::mem::size_of::<MemoryStatusEx>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut m) } != 0 {
            return Some(m.dwMemoryLoad);
        }
    }
    None
}

/// May go to sleep to give memory back: not the open account, not «Не усыплять», no call and no
/// broadcast / auto-reply / Автоповтор working in it.
fn sleepable(store: &Store, id: &str, l: &Live) -> bool {
    !l.asleep
        && store.active.as_deref() != Some(id)
        && !store.accounts.iter().any(|a| a.id == id && a.keep_awake)
        && !l.audio
        && !l.broadcast
        && !l.autoreply
        && !l.repeat
}

/// Guards the computer against running out of memory with many awake accounts (even with the sleep
/// mode off), checked every 5 seconds: while memory use is high, background checks end first, then
/// at each check the least recently opened account that may sleep sleeps. It loads again when opened.
fn memory_guard<R: Runtime>(app: &AppHandle<R>) {
    let Some(load) = memory_load() else {
        return;
    };
    if load < MEMORY_HIGH {
        return;
    }
    let now = Instant::now();
    let state = app.state::<State>();
    let victim = {
        let jobs = state.page_jobs.lk().clone();
        let store = state.store.lk();
        let mut live = state.live.lk();
        state.check_queue.lk().clear();
        let mut ended = false;
        for (id, l) in live.iter_mut() {
            if l.wake_until.is_some_and(|t| t > now) && sleepable(&store, id, l) {
                l.wake_until = None;
                ended = true;
            }
        }
        if ended {
            None
        } else {
            let mut awake: Vec<(&String, &Live)> = live
                .iter()
                .filter(|(id, l)| sleepable(&store, id, l) && !jobs.contains_key(*id))
                .collect();
            awake.sort_by_key(|(_, l)| l.last_used);
            awake.first().map(|(id, _)| (*id).clone())
        }
    };
    if let Some(id) = &victim {
        if let Some(l) = state.live.lk().get_mut(id) {
            l.memory_slept = true;
        }
        app_log(
            app,
            &format!("memory {load}% in use: account {id} put to sleep"),
        );
    }
    reconcile(app);
}

// ---------- page watchdog ----------

/// Asks an account page for a sign of life: a page that shows something answers with a title report
/// (`\u{2063}HVP:` and `navigator.onLine`), put back at once. A blank page, one still loading or one
/// whose renderer hangs does not answer. Nothing here depends on Max's chat list (only visible chats
/// are in the DOM).
const PING_JS: &str = r#"(() => { try { const t = document.title; if (t.startsWith('\u2063')) return; const b = document.body; if (location.protocol !== 'https:' || document.readyState === 'loading' || !b) return; if (!((b.innerText || '').trim() || b.querySelector('svg,canvas,img,video'))) return; document.title = '\u2063HVP:' + (navigator.onLine ? 1 : 0); setTimeout(() => { if (document.title.startsWith('\u2063HVP:')) document.title = t; }, 30); } catch (_) {} })();"#;
/// How often the page on screen / the other loaded pages are asked.
const PING_VISIBLE: Duration = Duration::from_secs(10);
const PING_HIDDEN: Duration = Duration::from_secs(30);
/// No sign of life for this long after loading or the last answer: the page is stuck (blank, white,
/// frozen) and loads again. Grows with each recent failure (backoff).
const STUCK_VISIBLE: Duration = Duration::from_secs(45);
const STUCK_HIDDEN: Duration = Duration::from_secs(120);
/// Still on about:blank this long after it was woken: loads again.
const BLANK_STUCK: Duration = Duration::from_secs(20);
/// A held account is left alone this long (or until it is opened).
const HOLD: Duration = Duration::from_secs(600);

/// A page (re)loads now: the watchdog's grace starts again.
fn mark_loading<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(l) = app.state::<State>().live.lk().get_mut(id) {
        l.loaded_at = Some(Instant::now());
        l.beat = None;
    }
}

/// Any `\u{2063}` title report shows the page is alive. True = the watchdog's own answer (nothing
/// else to do with it).
fn beat_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    let online = title
        .strip_prefix("\u{2063}HVP:")
        .map(|v| v.starts_with('1'));
    if let Some(l) = app.state::<State>().live.lk().get_mut(id) {
        if !l.asleep {
            l.beat = Some(Instant::now());
            if online.is_some() {
                l.online = online;
            }
        }
    }
    online.is_some()
}

/// A failure of the account's page now; returns how many within `FAILURE_WINDOW`.
fn note_failure<R: Runtime>(app: &AppHandle<R>, id: &str) -> usize {
    let now = Instant::now();
    let state = app.state::<State>();
    let mut all = state.failures.lk();
    let list = all.entry(id.to_string()).or_default();
    list.retain(|t| now.duration_since(*t) < FAILURE_WINDOW);
    list.push(now);
    list.len()
}

fn recent_failures<R: Runtime>(app: &AppHandle<R>, id: &str) -> usize {
    let now = Instant::now();
    app.state::<State>().failures.lk().get(id).map_or(0, |l| {
        l.iter()
            .filter(|t| now.duration_since(**t) < FAILURE_WINDOW)
            .count()
    })
}

/// Failed again and again: the account sleeps (the open one stays, untouched) and is left alone for
/// `HOLD`, or until the user opens it.
fn hold_account<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let active = {
        let state = app.state::<State>();
        let active = state.store.lk().active.as_deref() == Some(id);
        if let Some(l) = state.live.lk().get_mut(id) {
            l.held_until = Some(Instant::now() + HOLD);
            l.wake_until = None;
        }
        active
    };
    app_log(
        app,
        &format!("account {id} keeps failing: left alone for a while"),
    );
    if !active {
        set_asleep(app, id, true);
    }
    notify_changed(app);
}

/// The computer is offline: the pages that answered lately all say so (and at least one answered).
fn is_offline<R: Runtime>(app: &AppHandle<R>) -> bool {
    let now = Instant::now();
    let state = app.state::<State>();
    let live = state.live.lk();
    let mut said = live
        .values()
        .filter(|l| {
            !l.asleep
                && l.beat
                    .is_some_and(|t| now.duration_since(t) < Duration::from_secs(90))
        })
        .filter_map(|l| l.online)
        .peekable();
    said.peek().is_some() && said.all(|o| !o)
}

/// What the watchdog does with one awake page.
#[derive(Debug, PartialEq)]
enum Watch {
    Fine,
    Ping,
    Reload,
}

/// `since`: loaded or last answered; `blank`: the page is on about:blank; `failures`: recent ones.
fn watch_verdict(
    now: Instant,
    since: Instant,
    pinged: Option<Instant>,
    visible: bool,
    blank: bool,
    failures: usize,
) -> Watch {
    let stuck = if visible { STUCK_VISIBLE } else { STUCK_HIDDEN } * (1 + failures as u32);
    let quiet = now.saturating_duration_since(since);
    if (blank && quiet >= BLANK_STUCK * (1 + failures as u32)) || quiet >= stuck {
        return Watch::Reload;
    }
    let every = if visible { PING_VISIBLE } else { PING_HIDDEN };
    if pinged.is_none_or(|t| now.saturating_duration_since(t) >= every) {
        Watch::Ping
    } else {
        Watch::Fine
    }
}

/// Every 5 seconds: asks the awake pages for a sign of life and loads again the ones that stay blank
/// or frozen; failing again and again holds the account (as for crashes: `MAX_FAILURES` within
/// `FAILURE_WINDOW`). Not while offline, during a call or while a job drives the page.
fn watchdog_tick<R: Runtime>(app: &AppHandle<R>, stood: bool) {
    let now = Instant::now();
    let state = app.state::<State>();
    let offline = is_offline(app);
    let pages: Vec<(String, Instant, Option<Instant>)> = {
        let mut live = state.live.lk();
        if stood {
            // the computer slept or the app stood still: nobody could answer, count afresh
            for l in live.values_mut().filter(|l| !l.asleep) {
                l.loaded_at = Some(now);
                l.beat = None;
                l.pinged = None;
            }
            return;
        }
        live.iter()
            .filter(|(_, l)| !l.asleep && !l.audio && l.held_until.is_none_or(|t| t <= now))
            .filter_map(|(id, l)| {
                let since = l.beat.max(l.loaded_at)?;
                Some((id.clone(), since, l.pinged))
            })
            .collect()
    };
    for (id, since, pinged) in pages {
        let Some(webview) = app.get_webview(&label_of(&id)) else {
            continue;
        };
        if state.page_jobs.lk().contains_key(&id) {
            continue;
        }
        let blank = webview.url().is_ok_and(|u| u.as_str() == BLANK);
        let visible = is_shown(app, &id);
        match watch_verdict(
            now,
            since,
            pinged,
            visible,
            blank,
            recent_failures(app, &id),
        ) {
            Watch::Fine => {}
            Watch::Ping => {
                if let Some(l) = state.live.lk().get_mut(&id) {
                    l.pinged = Some(now);
                }
                let _ = webview.eval(PING_JS);
            }
            Watch::Reload if offline => {}
            Watch::Reload => {
                let n = note_failure(app, &id);
                if recovery_for(1, n) == Recovery::Sleep {
                    hold_account(app, &id);
                } else {
                    app_log(
                        app,
                        &format!("account {id}: the page shows nothing, loading it again"),
                    );
                    reload(app, &id);
                }
            }
        }
    }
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
    // some Windows registries call image/jpeg «.jfif», which few programs open
    let ext = path
        .extension()
        .map(|e| match e.to_string_lossy() {
            e if e.eq_ignore_ascii_case("jfif") => ".jpg".into(),
            e => format!(".{e}"),
        })
        .unwrap_or_default();
    let mut candidate = dir.join(format!("{stem}{ext}"));
    let mut i = 1;
    while candidate.exists() && i < 1000 {
        candidate = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    Some(candidate)
}

/// «Сохранить изображение как…» of a webp photo: photos.js fetches it again and saves it as jpg.
fn save_photo<R: Runtime>(webview: &Webview<R>, url: &Url) {
    let webview = webview.clone();
    let arg = serde_json::Value::from(url.as_str()).to_string();
    // not inside WebView2's own download callback
    std::thread::spawn(move || {
        let _ = webview.eval(format!(
            "window.__hvPhotos && window.__hvPhotos.save({arg})"
        ));
    });
}

/// A `chrome.webview.postMessage` that Max's own page sent.
#[cfg(windows)]
fn from_max(source: &str) -> bool {
    Url::parse(source)
        .ok()
        .is_some_and(|u| MAX_ORIGINS.contains(&u.origin().ascii_serialization().as_str()))
}

/// A picture (or a piece of one) that photos.js hands over; written away from the UI thread.
#[cfg(windows)]
fn photo_message<R: Runtime>(app: &AppHandle<R>, id: &str, source: &str, json: &str) {
    if !from_max(source) {
        return;
    }
    let step = app.state::<State>().photos.lk().on_message(id, json);
    match step {
        photos::Step::Nothing => {}
        photos::Step::Write(photo, file) => {
            let app = app.clone();
            let label = label_of(id);
            std::thread::spawn(move || {
                let ok = file
                    .zip(downloads_dir(&app))
                    .is_some_and(|(f, base)| photos::write(&base, &f).is_some());
                if let Some(w) = app.get_webview(&label) {
                    let _ = w.eval(format!(
                        "window.__hvPhotos && window.__hvPhotos.done('{photo}', {ok})"
                    ));
                }
            });
        }
        photos::Step::Open(dir) => {
            if let Some(base) = downloads_dir(app) {
                let dir = photos::folder(&base, &dir);
                if dir.is_dir() {
                    open_folder(&dir);
                }
            }
        }
    }
}

/// Re-creates every account webview, so a changed init script takes effect.
fn rebuild_webviews<R: Runtime>(app: &AppHandle<R>) {
    let ids: Vec<(String, bool)> = {
        let state = app.state::<State>();
        let store = state.store.lk();
        let live = state.live.lk();
        store
            .accounts
            .iter()
            .map(|a| (a.id.clone(), live.get(&a.id).is_some_and(|l| l.asleep)))
            .collect()
    };
    for (id, _) in &ids {
        asks_drop_account(app, id);
    }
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

/// Re-creates one account's webview (its start script changed).
fn rebuild_account<R: Runtime>(app: &AppHandle<R>, id: &str) {
    asks_drop_account(app, id);
    let Some(w) = app.get_webview(&label_of(id)) else {
        return;
    };
    let _ = w.close();
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        let asleep = app
            .state::<State>()
            .live
            .lk()
            .get(&id)
            .is_some_and(|l| l.asleep);
        create_account_webview(&app, &id, false, asleep);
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

/// Brings the window back: from the tray, or for a second start of the app.
fn show_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
    lock::refocus(app);
}

/// The icon near the clock: a click opens the window, its menu also quits the app.
fn tray<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("tray_show", format!("Открыть {APP_NAME}")).build(app)?)
        .item(&MenuItemBuilder::with_id("tray_quit", "Выйти").build(app)?)
        .build()?;
    let mut icon = TrayIconBuilder::with_id("tray")
        .tooltip(APP_NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "tray_show" => show_window(app),
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show_window(tray.app_handle());
            }
        });
    if let Some(i) = app.default_window_icon().cloned() {
        icon = icon.icon(i);
    }
    icon.build(app)?;
    Ok(())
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
                *app.state::<State>().update.lk() = found.clone();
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
    let broadcasting = broadcast::is_live(app);
    // before the state locks: autoreply never takes them while holding its own
    let ai = autoreply::badges(app);
    let rp = repeat::summary(app);
    let inbox_unread = inbox::unread_chats(app);
    let state = app.state::<State>();
    let store = state.store.lk();
    let unread = state.unread.lk();
    let live = state.live.lk();
    let pending = state.update.lk().clone();
    let panel_open = *state.panel_open.lk();
    let panel_broadcast = *state.panel_broadcast.lk();
    let panel_ai = *state.panel_ai.lk();
    let panel_repeat = *state.panel_repeat.lk();
    let panel_inbox = *state.panel_inbox.lk();
    let panel_all = *state.panel_all.lk();
    let net_restart = state.net_restart.lk().clone();
    let root = *state.root.lk();
    let pool_wait = state.pool_wait.lk().clone();
    let pool_short = state.pool_short.lk().clone();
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
                    personal_only: a.personal_only,
                    phone: a.phone.clone(),
                    max_name: a.max_name.clone(),
                    asleep: l.is_some_and(|l| l.asleep),
                    checking: l.is_some_and(|l| l.wake_until.is_some_and(|t| t > now)),
                    checked_at: l.and_then(|l| l.checked_at),
                    media: a.media,
                    audio: l.is_some_and(|l| l.audio && !l.asleep),
                    net: a.net.as_ref().map(Net::view),
                    net_now: effective(&store, a).view(),
                    net_waiting: cfg!(windows) && wants_own(&store, a, root) != a.own_home,
                    net_restart: net_restart.contains(&a.id),
                    ai: ai.get(&a.id).cloned(),
                    pool: a.pool.then(|| {
                        store.pool.badge(
                            &a.id,
                            pool_short.get(&a.id).copied(),
                            pool_wait.get(&a.id).map(String::as_str),
                        )
                    }),
                }
            })
            .collect(),
        active: store.active.clone(),
        groups: store.groups.clone(),
        update: pending,
        settings: store.settings.clone(),
        panel_open,
        panel_broadcast,
        panel_ai,
        panel_repeat,
        panel_inbox,
        panel_all,
        save_problem: SAVE_PROBLEM
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone(),
        inbox_unread,
        lock: lock::view(app),
        repeat: rp,
        broadcasting,
        app_net: store.net.clone().unwrap_or(Net::Direct).view(),
        calls_direct_now: root.calls_direct,
        pool: store.pool.view(),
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

/// The account's page is shown on screen now (the active account, settings closed).
fn is_shown<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let state = app.state::<State>();
    let open = *state.panel_open.lk();
    !open && !lock::is_locked(app) && state.store.lk().active.as_deref() == Some(id)
}

/// Takes the account's page for one job of the broadcast or the auto-reply; false = the other one
/// has it.
fn page_claim<R: Runtime>(app: &AppHandle<R>, id: &str, who: &'static str) -> bool {
    let state = app.state::<State>();
    let mut jobs = state.page_jobs.lk();
    match jobs.get(id) {
        Some(w) => *w == who,
        None => {
            jobs.insert(id.to_string(), who);
            true
        }
    }
}

fn page_release<R: Runtime>(app: &AppHandle<R>, id: &str) {
    app.state::<State>().page_jobs.lk().remove(id);
}

/// Another job (the broadcast) drives the page now.
fn page_busy<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    page_busy_for(app, id, "autoreply")
}

/// A job other than `who` drives the page now.
fn page_busy_for<R: Runtime>(app: &AppHandle<R>, id: &str, who: &str) -> bool {
    app.state::<State>()
        .page_jobs
        .lk()
        .get(id)
        .is_some_and(|w| *w != who)
}

// ---------- commands (our local pages only) ----------

fn from_ui<R: Runtime>(webview: &Webview<R>) -> Result<(), String> {
    if [RAIL_LABEL, PANEL_LABEL, ASK_LABEL].contains(&webview.label()) {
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
        let mut store = state.store.lk();
        if let Some(prev) = store.active.clone() {
            if let Some(l) = state.live.lk().get_mut(&prev) {
                l.last_used = Some(Instant::now());
            }
        }
        store.active = Some(id.to_string());
        store.groups.reveal(id);
        save_store(app, &store);
    }
    *state.panel_open.lk() = false;
    if let Some(l) = state.live.lk().get_mut(id) {
        l.last_used = Some(Instant::now());
        // opened by the user: a fresh try for a held account, and memory no longer keeps it asleep
        l.held_until = None;
        l.memory_slept = false;
    }
    state.failures.lk().remove(id);
    set_asleep(app, id, false);
    show_current(app);
    reconcile(app);
    notify_changed(app);
}

/// Adds an account. `net`: its network before the first sign-in (`None` = as the app); `name`: what
/// to call it.
#[tauri::command(async)]
fn account_add<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    net: Option<Net>,
    name: Option<String>,
    pool: Option<bool>,
) -> Result<String, String> {
    from_ui(&webview)?;
    let net = net.map(Net::normalized).transpose()?;
    let pool = pool.unwrap_or(false);
    let name: Option<String> = name
        .map(|n| n.trim().chars().take(40).collect())
        .filter(|n: &String| !n.is_empty());
    let state = app.state::<State>();
    let id = {
        let mut store = state.store.lk();
        if store.accounts.len() >= MAX_ACCOUNTS {
            return Err(format!("Не больше {MAX_ACCOUNTS} аккаунтов"));
        }
        let id = new_id();
        let n = store.accounts.len();
        store.accounts.push(Account {
            id: id.clone(),
            name: name.unwrap_or_else(|| format!("Аккаунт {}", n + 1)),
            color: COLORS[n % COLORS.len()].to_string(),
            keep_awake: false,
            personal_only: false,
            phone: String::new(),
            max_name: String::new(),
            media: Media::default(),
            net,
            own_home: false,
            legacy_wg: None,
            pool,
        });
        // a new account joins the group on the rail: it would not be seen there otherwise
        let shown = store.groups.current.clone();
        store.groups.put(&id, &shown);
        if pool {
            // its exit before the first sign-in: Max sees that IP from the start
            pool_take(&app, &mut store, &id, "");
        }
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
        .lk()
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
    media: Option<Media>,
}

#[tauri::command(async)]
fn account_update<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    patch: AccountPatch,
) -> Result<(), String> {
    from_ui(&webview)?;
    let mut screen_changed = false;
    let mut media_changed = false;
    {
        let state = app.state::<State>();
        let mut store = state.store.lk();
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
        if let Some(m) = patch.media {
            // Screen sharing is switched in the page's start script: reload that page.
            screen_changed = a.media.screen_blocked() != m.screen_blocked();
            media_changed = a.media != m;
            a.media = m;
        }
        save_store(&app, &store);
    }
    if screen_changed {
        rebuild_account(&app, &id);
    } else if media_changed {
        apply_media(&app, &id);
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
        .lk()
        .get(id)
        .is_some_and(|l| l.asleep);
    if !asleep {
        asks_drop_account(app, id);
        if let Some(w) = app.get_webview(&label_of(id)) {
            mark_loading(app, id);
            let _ = w.navigate(account_url(app, id));
        }
    }
}

/// Sets the network of an account (`id`), or of the whole app (`id` = None). `net` = None: the
/// account follows the app again / the app goes straight.
#[tauri::command(async)]
fn net_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: Option<String>,
    net: Option<Net>,
) -> Result<(), String> {
    from_ui(&webview)?;
    let net = net.map(Net::normalized).transpose()?;
    let touched: Vec<String> = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let touched = match &id {
            Some(id) => {
                let Some(a) = store.accounts.iter_mut().find(|a| &a.id == id) else {
                    return Err("unknown account".into());
                };
                if a.net == net && !a.pool {
                    return Ok(());
                }
                a.net = net;
                // a network chosen by hand: the account leaves the pool
                a.pool = false;
                store.pool.leave(id);
                vec![id.clone()]
            }
            None => {
                let net = net.filter(|n| !n.is_direct());
                if store.net == net {
                    return Ok(());
                }
                store.net = net;
                store
                    .accounts
                    .iter()
                    .filter(|a| own_net(&store, a).is_none())
                    .map(|a| a.id.clone())
                    .collect()
            }
        };
        save_store(&app, &store);
        touched
    };
    if id.is_none() {
        // the shared browser's lane follows the app at once
        if root(&app).port.is_some() {
            let app_net = app
                .state::<State>()
                .store
                .lk()
                .net
                .clone()
                .unwrap_or(Net::Direct);
            net::set_lane(
                tauri::async_runtime::handle().inner(),
                net::APP_LANE,
                Some(&app_net),
            )?;
        }
    }
    for id in &touched {
        apply_net(&app, id);
    }
    notify_changed(&app);
    Ok(())
}

/// Puts a changed network into effect for one account. Its own browser stays: only what is behind
/// its lane changes, and the page reloads. Its browser changes (own ↔ shared): the page closes, the
/// profile moves, and it opens again.
fn apply_net<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let root = root(app);
    let (eff, want, home) = {
        let state = app.state::<State>();
        let store = state.store.lk();
        match store.accounts.iter().find(|a| a.id == id) {
            Some(a) => (effective(&store, a), wants_own(&store, a, root), a.own_home),
            None => return,
        }
    };
    let rt = tauri::async_runtime::handle();
    if cfg!(windows) && want == home {
        if want {
            let _ = net::set_lane(rt.inner(), id, Some(&eff));
        }
        reload(app, id);
        return;
    }
    asks_drop_account(app, id);
    let had = match app.get_webview(&label_of(id)) {
        Some(w) => {
            let _ = w.close();
            true
        }
        None => false,
    };
    // the old lane closes: nothing can go out through it any more
    let _ = net::set_lane(rt.inner(), id, None);
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        // WebView2 lets go of the profile a moment after the page closes
        let mut placed = false;
        for _ in 0..40 {
            std::thread::sleep(Duration::from_millis(500));
            if place_profile(&app, &id) {
                placed = true;
                break;
            }
        }
        {
            let state = app.state::<State>();
            let mut restart = state.net_restart.lk();
            if placed {
                restart.remove(&id);
            } else {
                restart.insert(id.clone());
            }
        }
        let asleep = app
            .state::<State>()
            .live
            .lk()
            .get(&id)
            .is_none_or(|l| l.asleep);
        if had || !asleep {
            create_account_webview(&app, &id, false, false);
        }
        show_current(&app);
        notify_changed(&app);
    });
}

/// Tries a network setting before it is saved: milliseconds to open web.max.ru through it.
#[tauri::command]
async fn net_check<R: Runtime>(webview: Webview<R>, net: Net) -> Result<u64, String> {
    from_ui(&webview)?;
    net::check(net).await
}

/// Tunnel state of WireGuard lanes: accounts by id, the shared browser as `app`.
#[tauri::command(async)]
fn net_status<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
) -> Result<HashMap<String, wg::Status>, String> {
    from_ui(&webview)?;
    let ids: Vec<String> = {
        let state = app.state::<State>();
        let store = state.store.lk();
        store.accounts.iter().map(|a| a.id.clone()).collect()
    };
    Ok(ids
        .into_iter()
        .chain([net::APP_LANE.to_string()])
        .filter_map(|lane| net::lane_status(&lane).map(|s| (lane, s)))
        .collect())
}

// ---------- «Пул VPN и прокси» (pool.rs) ----------

/// The lane that checks an exit's IP. It shares the tunnel with an account that uses the same
/// exit, so a check never opens a second tunnel with the same key.
const PROBE_LANE: &str = "pool-probe";
/// Who says which IP and country a request came from.
const IP_INFO: &str = "https://ipinfo.io/json";

fn roll() -> u64 {
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    u64::from_le_bytes(b)
}

/// Gives a pool account its next exit (or a first one). True when it got one. `prefer`: the country
/// a first exit should come from ("" = the pool's most common one).
fn pool_take<R: Runtime>(app: &AppHandle<R>, store: &mut Store, id: &str, prefer: &str) -> bool {
    let prefer = if prefer.is_empty() {
        store
            .pool
            .view()
            .countries
            .into_iter()
            .map(|(c, _)| c)
            .find(|c| c != "?")
            .unwrap_or_default()
    } else {
        prefer.to_string()
    };
    let state = app.state::<State>();
    match store.pool.choose(id, &prefer, roll()) {
        Ok(exit) => {
            store.pool.assign(id, &exit, now_secs());
            state.pool_short.lk().remove(id);
            true
        }
        Err(short) => {
            state.pool_short.lk().insert(id.to_string(), short);
            false
        }
    }
}

/// Why the account's exit must not change right now, if it must not.
fn pool_busy<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<&'static str> {
    let state = app.state::<State>();
    if state.page_jobs.lk().contains_key(id) {
        return Some("рассылка или автоответ работает в этом аккаунте");
    }
    if let Some(l) = state.live.lk().get(id) {
        if l.broadcast {
            return Some("с этого аккаунта идёт рассылка");
        }
        if l.audio && !l.asleep {
            return Some("в аккаунте идёт звонок");
        }
    }
    let focused = app
        .get_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if focused && is_shown(app, id) {
        return Some(USER_IN_IT);
    }
    None
}
const USER_IN_IT: &str = "вы сейчас в этом аккаунте";

/// Changes the account's exit. `asked`: the user pressed «Сменить сейчас» (being in the account
/// is then no reason to wait). Ok(false) = nothing to change to.
fn pool_change<R: Runtime>(app: &AppHandle<R>, id: &str, asked: bool) -> Result<bool, String> {
    let has_exit = {
        let state = app.state::<State>();
        let store = state.store.lk();
        store.pool.net_of(id).is_some()
    };
    // a first exit is taken at once; a change waits for a quiet moment
    if has_exit {
        if let Some(why) = pool_busy(app, id).filter(|w| !(asked && *w == USER_IN_IT)) {
            app.state::<State>()
                .pool_wait
                .lk()
                .insert(id.to_string(), why.to_string());
            return Err(format!(
                "Сейчас нельзя: {why}. Смена пройдёт, когда закончится."
            ));
        }
    }
    let changed = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        if !store.accounts.iter().any(|a| a.id == id && a.pool) {
            return Ok(false);
        }
        let ok = pool_take(app, &mut store, id, "");
        if ok {
            save_store(app, &store);
        }
        ok
    };
    app.state::<State>().pool_wait.lk().remove(id);
    if changed {
        apply_net(app, id);
        // what the new exit shows to the internet, once its tunnel is up
        let exit = app
            .state::<State>()
            .store
            .lk()
            .pool
            .slots
            .get(id)
            .map(|s| s.exit.clone());
        if let Some(exit) = exit {
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(4));
                pool_probe_one(&app, &exit);
            });
        }
    }
    Ok(changed)
}

/// Once a minute: accounts whose exit is due change it, accounts without one get one.
fn pool_tick<R: Runtime>(app: &AppHandle<R>) {
    let now = now_secs();
    let todo: Vec<String> = {
        let state = app.state::<State>();
        let store = state.store.lk();
        store
            .accounts
            .iter()
            .filter(|a| a.pool && !store.pool.exits.is_empty())
            .filter(|a| store.pool.net_of(&a.id).is_none() || store.pool.due(&a.id, now))
            .map(|a| a.id.clone())
            .collect()
    };
    let before = (
        app.state::<State>().pool_wait.lk().clone(),
        app.state::<State>().pool_short.lk().clone(),
    );
    let mut changed = false;
    for id in todo {
        changed |= pool_change(app, &id, false).unwrap_or(false);
    }
    let after = (
        app.state::<State>().pool_wait.lk().clone(),
        app.state::<State>().pool_short.lk().clone(),
    );
    if changed || before != after {
        notify_changed(app);
    }
}

/// Which IP and country the exit shows: through a lane of ours, the way an account's browser goes.
fn probe_net(net: &Net) -> Result<pool::Seen, String> {
    let rt = tauri::async_runtime::handle();
    let port = net::set_lane(rt.inner(), PROBE_LANE, Some(net))?;
    let got = (|| {
        let proxy =
            ureq::Proxy::new(format!("socks5://127.0.0.1:{port}")).map_err(|e| e.to_string())?;
        let agent = ureq::AgentBuilder::new()
            .proxy(proxy)
            .timeout_connect(Duration::from_secs(30))
            .timeout(Duration::from_secs(45))
            .user_agent("HivoMax")
            .build();
        let body = agent
            .get(IP_INFO)
            .call()
            .map_err(|e| match e {
                ureq::Error::Status(c, _) => format!("сервис проверки IP ответил {c}"),
                ureq::Error::Transport(_) => {
                    "выход не отвечает: сайты через него не открываются".into()
                }
            })?
            .into_string()
            .map_err(|e| e.to_string())?;
        pool::read_seen(&body, now_secs())
            .ok_or_else(|| "непонятный ответ сервиса проверки IP".to_string())
    })();
    let _ = net::set_lane(rt.inner(), PROBE_LANE, None);
    got
}

/// Checks one exit and keeps what it showed; a country found this way fills an unknown one.
fn pool_probe_one<R: Runtime>(app: &AppHandle<R>, exit: &str) {
    let state = app.state::<State>();
    let _one = state.pool_probe.lk();
    let Some(net) = state.store.lk().pool.exit(exit).map(|e| e.net.clone()) else {
        return;
    };
    let seen = probe_net(&net).unwrap_or_else(|e| pool::Seen {
        at: now_secs(),
        error: Some(e),
        ..Default::default()
    });
    {
        let mut store = state.store.lk();
        if let Some(e) = store.pool.exits.iter_mut().find(|e| e.id == exit) {
            if e.country.is_empty() && !seen.country.is_empty() {
                e.country = seen.country.clone();
            }
            e.seen = Some(seen);
        }
        save_store(app, &store);
    }
    notify_changed(app);
}

#[derive(Deserialize)]
struct PoolFile {
    name: String,
    text: String,
}

#[derive(Serialize)]
struct PoolAdded {
    added: usize,
    /// already in the pool
    same: usize,
    errors: Vec<String>,
}

/// Adds exits: WireGuard config files and / or a list of proxies.
#[tauri::command(async)]
fn pool_add<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    files: Vec<PoolFile>,
    list: Option<String>,
) -> Result<PoolAdded, String> {
    from_ui(&webview)?;
    let mut exits = Vec::new();
    let mut errors = Vec::new();
    // a file or pasted text: WireGuard configs or a list of proxies, whichever it is
    for f in files.iter().take(500) {
        let (ex, bad) = pool::exits_from_text(&f.name, &f.text);
        exits.extend(ex);
        errors.extend(bad);
    }
    if let Some(list) = list {
        let (ex, bad) = pool::exits_from_text("", &list);
        exits.extend(ex);
        errors.extend(bad);
    }
    let total = exits.len();
    let new_ids: Vec<String> = exits.iter().map(|e| e.id.clone()).collect();
    let added = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let n = store.pool.add(exits);
        save_store(&app, &store);
        n
    };
    // accounts waiting for an exit get one; new exits of an unknown country are checked
    let app2 = app.clone();
    std::thread::spawn(move || {
        pool_tick(&app2);
        let unknown: Vec<String> = {
            let state = app2.state::<State>();
            let store = state.store.lk();
            store
                .pool
                .exits
                .iter()
                .filter(|e| new_ids.contains(&e.id) && e.country.is_empty())
                .map(|e| e.id.clone())
                .collect()
        };
        for id in unknown {
            pool_probe_one(&app2, &id);
        }
    });
    notify_changed(&app);
    Ok(PoolAdded {
        added,
        same: total - added,
        errors,
    })
}

/// Removes one exit, or all of them (`exit` = None). Accounts that had it get another one.
#[tauri::command(async)]
fn pool_remove<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    exit: Option<String>,
) -> Result<(), String> {
    from_ui(&webview)?;
    let lost: Vec<String> = {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let ids: Vec<String> = match &exit {
            Some(e) => vec![e.clone()],
            None => store.pool.exits.iter().map(|e| e.id.clone()).collect(),
        };
        let mut lost = Vec::new();
        for e in ids {
            lost.extend(store.pool.remove(&e));
        }
        for id in &lost {
            store.pool.leave(id);
        }
        save_store(&app, &store);
        lost
    };
    for id in &lost {
        // another exit at once if there is one, else it follows its own setting / the app
        if !pool_change(&app, id, true).unwrap_or(false) {
            apply_net(&app, id);
        }
    }
    notify_changed(&app);
    Ok(())
}

/// How often exits change (days, 0 = only by hand) and whether only within the same country.
#[tauri::command(async)]
fn pool_config<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    every_days: u32,
    same_country: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        store.pool.every_days = every_days.min(90);
        store.pool.same_country = same_country;
        save_store(&app, &store);
    }
    notify_changed(&app);
    Ok(())
}

/// The account takes part in the pool (gets an exit at once), or leaves it.
#[tauri::command(async)]
fn pool_account<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    on: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        let Some(a) = store.accounts.iter_mut().find(|a| a.id == id) else {
            return Err("unknown account".into());
        };
        if a.pool == on {
            return Ok(());
        }
        a.pool = on;
        if !on {
            store.pool.leave(&id);
            state.pool_short.lk().remove(&id);
            state.pool_wait.lk().remove(&id);
        }
        save_store(&app, &store);
    }
    if on {
        if !pool_change(&app, &id, true)? {
            notify_changed(&app);
        }
    } else {
        apply_net(&app, &id);
    }
    notify_changed(&app);
    Ok(())
}

/// «Сменить сейчас».
#[tauri::command(async)]
fn pool_rotate<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<bool, String> {
    from_ui(&webview)?;
    let r = pool_change(&app, &id, true);
    notify_changed(&app);
    r
}

/// Checks the IP of one exit, or of every exit (`exit` = None, one after another in the
/// background). Results come with the next state.
#[tauri::command(async)]
fn pool_check<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    exit: Option<String>,
) -> Result<(), String> {
    from_ui(&webview)?;
    match exit {
        Some(e) => pool_probe_one(&app, &e),
        None => {
            let ids: Vec<String> = {
                let state = app.state::<State>();
                let store = state.store.lk();
                store.pool.exits.iter().map(|e| e.id.clone()).collect()
            };
            std::thread::spawn(move || {
                for id in ids {
                    pool_probe_one(&app, &id);
                }
            });
        }
    }
    Ok(())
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
        let mut store = state.store.lk();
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
        let mut store = state.store.lk();
        store.accounts.retain(|a| a.id != id);
        store.pool.leave(&id);
        store.clean_groups();
        // its labels / notes and the reminders already shown for it
        store.meta.remove(&id);
        let told = format!("{id}|");
        store.told.retain(|k, _| !k.starts_with(&told));
        if store.active.as_deref() == Some(id.as_str()) {
            store.active = store.accounts.first().map(|a| a.id.clone());
        }
        save_store(&app, &store);
        state.unread.lk().remove(&id);
        state.live.lk().remove(&id);
        state.failures.lk().remove(&id);
        state.pool_wait.lk().remove(&id);
        state.pool_short.lk().remove(&id);
        state.net_restart.lk().remove(&id);
        store.active.clone()
    };
    // what Автоответы, Автоповтор, Рассылка and «Входящие» kept about it
    autoreply::forget(&app, &id);
    repeat::forget(&app, &id);
    broadcast::forget(&app, &id);
    inbox::forget(&app, &id);
    asks_drop_account(&app, &id);
    if let Some(w) = app.get_webview(&label_of(&id)) {
        let _ = w.clear_all_browsing_data();
        let _ = w.close();
    }
    let _ = net::set_lane(tauri::async_runtime::handle().inner(), &id, None);
    #[cfg(windows)]
    {
        // an account's own browser: its folder goes once the browser has closed
        let own = own_root(&app, &id);
        if own.exists() {
            std::thread::spawn(move || {
                for _ in 0..60 {
                    std::thread::sleep(Duration::from_millis(500));
                    if std::fs::remove_dir_all(&own).is_ok() || !own.exists() {
                        break;
                    }
                }
            });
        }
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

/// Native context menu for a module button of the rail: «Скрыть» (it comes back in Настройки → Кнопки на полосе).
#[tauri::command(async)]
fn rail_button_menu<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    key: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    let Some((_, name)) = RAIL_BUTTONS.iter().find(|(k, _)| *k == key) else {
        return Err("unknown button".into());
    };
    let e = |e: tauri::Error| e.to_string();
    let menu = MenuBuilder::new(&app)
        .item(
            &MenuItemBuilder::with_id(format!("railhide:{key}"), format!("Скрыть «{name}»"))
                .build(&app)
                .map_err(e)?,
        )
        .item(
            &MenuItemBuilder::with_id("railset:", "Кнопки на полосе…")
                .build(&app)
                .map_err(e)?,
        )
        .build()
        .map_err(e)?;
    if let Some(window) = app.get_window("main") {
        window.popup_menu(&menu).map_err(e)?;
    }
    Ok(())
}

/// «Группы аккаунтов» as the settings card has them now (names, accounts, notifications, order).
#[tauri::command(async)]
fn groups_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    list: Vec<groups::Group>,
) -> Result<(), String> {
    from_ui(&webview)?;
    {
        let state = app.state::<State>();
        let mut store = state.store.lk();
        store.groups.list = list;
        store.clean_groups();
        save_store(&app, &store);
    }
    push_quiet(&app);
    notify_changed(&app);
    Ok(())
}

/// The menu of the rail's «Группы» tile: which accounts the rail and the common lists show.
#[tauri::command(async)]
fn groups_menu<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    let e = |e: tauri::Error| e.to_string();
    let groups = app.state::<State>().store.lk().groups.clone();
    let mut menu = MenuBuilder::new(&app).item(
        &CheckMenuItemBuilder::with_id("group-show:", "Все аккаунты")
            .checked(groups.current.is_empty())
            .build(&app)
            .map_err(e)?,
    );
    for g in &groups.list {
        menu = menu.item(
            &CheckMenuItemBuilder::with_id(format!("group-show:{}", g.id), menu_text(&g.name))
                .checked(g.id == groups.current)
                .build(&app)
                .map_err(e)?,
        );
    }
    let menu = menu
        .separator()
        .item(
            &MenuItemBuilder::with_id("groupset:", "Настроить группы…")
                .build(&app)
                .map_err(e)?,
        )
        .build()
        .map_err(e)?;
    if let Some(window) = app.get_window("main") {
        window.popup_menu(&menu).map_err(e)?;
    }
    Ok(())
}

/// A name in a native menu: «&» would underline the next letter.
fn menu_text(name: &str) -> String {
    name.replace('&', "&&")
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
            .lk()
            .accounts
            .iter()
            .find(|a| a.id == id)
            .is_some_and(|a| a.keep_awake);
        let asleep = state.live.lk().get(&id).is_some_and(|l| l.asleep);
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
    let personal_item =
        CheckMenuItemBuilder::with_id(format!("personal:{id}"), "Только личные сообщения")
            .checked(personal_only(&app, &id))
            .build(&app)
            .map_err(e)?;
    // «Группа»: into which one the account goes
    let groups = app.state::<State>().store.lk().groups.clone();
    let own = groups.of(&id).map_or(String::new(), |g| g.id.clone());
    let mut group_menu = SubmenuBuilder::new(&app, "Группа");
    for (gid, name) in std::iter::once((String::new(), "Без группы".to_string())).chain(
        groups
            .list
            .iter()
            .map(|g| (g.id.clone(), menu_text(&g.name))),
    ) {
        group_menu = group_menu.item(
            &CheckMenuItemBuilder::with_id(format!("group-put:{id}/{gid}"), name)
                .checked(gid == own)
                .build(&app)
                .map_err(e)?,
        );
    }
    let group_menu = group_menu
        .separator()
        .item(
            &MenuItemBuilder::with_id("groupset:", "Настроить группы…")
                .build(&app)
                .map_err(e)?,
        )
        .build()
        .map_err(e)?;
    let mut menu = MenuBuilder::new(&app)
        .item(&item("edit", "Изменить…")?)
        .item(&item("reload", "Перезагрузить")?)
        .item(&keep_item)
        .item(&personal_item)
        .item(&group_menu);
    if !asleep {
        menu = menu.item(&item("sleep", "Усыпить сейчас")?);
    }
    // the AI auto-reply of this account: pause / go on
    if let Some(b) = autoreply::badges(&app).get(&id) {
        menu = menu.separator().item(&item(
            if b.paused { "ai-resume" } else { "ai-pause" },
            if b.paused {
                "Автоответы: продолжить"
            } else {
                "Автоответы: пауза"
            },
        )?);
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
fn ensure_panel<R: Runtime>(app: &AppHandle<R>, focus: Option<&str>, intent: Option<&str>) -> bool {
    let state = app.state::<State>();
    let _building = state.building.lk();
    if app.get_webview(PANEL_LABEL).is_some() {
        return false;
    }
    let Some(window) = app.get_window("main") else {
        return false;
    };
    let (pos, size) = content_bounds(app);
    let mut page = match focus {
        Some(id) => format!("settings.html#account={id}"),
        None => "settings.html#".into(),
    };
    if let Some(intent) = intent {
        page.push_str(&format!("&intent={}", intent_param(intent)));
    }
    match window.add_child(local_page(app, PANEL_LABEL, &page), pos, size) {
        Ok(w) => {
            if !*state.panel_open.lk() || lock::is_locked(app) {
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

/// Percent-encodes an intent for the settings page URL (letters, digits and `-_.:` stay as they are).
fn intent_param(intent: &str) -> String {
    intent
        .bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b':' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[derive(Clone, Serialize)]
struct Intent {
    intent: String,
    /// The panel was closed and opened only for this: it closes again when the dialog is answered.
    solo: bool,
}

fn open_panel<R: Runtime>(app: &AppHandle<R>, focus: Option<String>) {
    open_panel_for(app, focus, None);
}

/// Opens the settings panel, optionally for a dialog the rail cannot draw in its narrow strip
/// (removing an account, installing an update, a message): `remove:<id>`, `install`, `notice:<text>`.
fn open_panel_for<R: Runtime>(app: &AppHandle<R>, focus: Option<String>, intent: Option<String>) {
    let was_open = std::mem::replace(&mut *app.state::<State>().panel_open.lk(), true);
    *app.state::<State>().panel_broadcast.lk() = false;
    *app.state::<State>().panel_ai.lk() = false;
    *app.state::<State>().panel_repeat.lk() = false;
    *app.state::<State>().panel_inbox.lk() = false;
    *app.state::<State>().panel_all.lk() = false;
    let intent = intent.map(|i| if was_open { i } else { format!("solo:{i}") });
    if ensure_panel(app, focus.as_deref(), intent.as_deref()) {
        // Just built: the page reads the focused account and the intent from its URL.
    } else if let Some(i) = intent {
        let (solo, i) = match i.strip_prefix("solo:") {
            Some(rest) => (true, rest.to_string()),
            None => (false, i),
        };
        if !was_open {
            let _ = app.emit_to(PANEL_LABEL, "opened", ());
        }
        let _ = app.emit_to(PANEL_LABEL, "intent", Intent { intent: i, solo });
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
    intent: Option<String>,
) -> Result<(), String> {
    from_ui(&webview)?;
    if let Some(i) = &intent {
        let ok = i == "install"
            || i == "rail"
            || i == "add"
            || i == "switch"
            || i.starts_with("notice:")
            || i.starts_with("error:")
            || i.strip_prefix("remove:")
                .is_some_and(|id| id_bytes(id).is_some());
        if !ok || i.len() > 2000 {
            return Err("unknown intent".into());
        }
    }
    open_panel_for(&app, account, intent);
    Ok(())
}

/// The panel page showing one module (the rail's «Рассылка» / «Автоответы») instead of the settings.
fn open_module<R: Runtime>(app: &AppHandle<R>, ai: bool) {
    open_module_as(app, if ai { "ai" } else { "bc" });
}

/// `which`: "bc" (Рассылка), "ai" (Автоответы), "rp" (Повтор).
fn open_module_as<R: Runtime>(app: &AppHandle<R>, which: &str) {
    let state = app.state::<State>();
    *state.panel_open.lk() = true;
    *state.panel_broadcast.lk() = which == "bc";
    *state.panel_ai.lk() = which == "ai";
    *state.panel_repeat.lk() = which == "rp";
    *state.panel_inbox.lk() = which == "in" || which == "all";
    *state.panel_all.lk() = which == "all";
    if !ensure_panel(app, None, None) {
        let _ = app.emit_to(PANEL_LABEL, "opened", ());
    }
    show_current(app);
    notify_changed(app);
}

/// The rail's «Рассылка» button: the same panel page, showing only the broadcast.
#[tauri::command(async)]
fn broadcast_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    open_module(&app, false);
    Ok(())
}

/// The rail's «Автоответы» button: the same panel page, showing only the AI auto-reply.
#[tauri::command(async)]
fn ai_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    open_module(&app, true);
    Ok(())
}

/// The rail's «Повтор» button: the same panel page, showing only the auto-repeat.
#[tauri::command(async)]
fn repeat_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    open_module_as(&app, "rp");
    Ok(())
}

/// The rail's «Входящие» button: the same panel page, showing only the inbox.
#[tauri::command(async)]
fn inbox_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    inbox::hurry(&app);
    open_module_as(&app, "in");
    Ok(())
}

/// The rail's «Все чаты» button: the inbox page with every chat of the loaded accounts.
#[tauri::command(async)]
fn chats_open<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    inbox::hurry(&app);
    open_module_as(&app, "all");
    Ok(())
}

#[tauri::command(async)]
fn inbox_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<inbox::View, String> {
    from_ui(&webview)?;
    Ok(inbox::view(&app))
}

#[tauri::command(async)]
fn inbox_go<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    account: String,
    key: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    inbox::go(&app, &account, &key)
}

/// «Прочитано», «Прочитать все» and «Отложить на 1 ч» of the list's rows.
#[tauri::command(async)]
fn inbox_act<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    account: String,
    chats: Vec<inbox::Chat>,
    act: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    inbox::act(&app, &account, &chats, &act)
}

// ---------- Автоповтор ----------

#[tauri::command(async)]
fn rp_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<repeat::View, String> {
    from_ui(&webview)?;
    Ok(repeat::view(&app))
}

#[tauri::command(async)]
fn rp_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    config: repeat::Config,
) -> Result<repeat::View, String> {
    from_ui(&webview)?;
    repeat::set(&app, config)
}

#[tauri::command(async)]
fn rp_account<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    on: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    if id_bytes(&id).is_none() {
        return Err("unknown account".into());
    }
    repeat::set_account(&app, &id, on);
    Ok(())
}

#[tauri::command(async)]
fn rp_chat<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    key: String,
    action: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    repeat::chat_action(&app, &key, &action)
}

#[tauri::command(async)]
fn panel_close<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    *app.state::<State>().panel_open.lk() = false;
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
        let mut store = state.store.lk();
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
    if (old.quiet, &old.quiet_from, &old.quiet_to) != (new.quiet, &new.quiet_from, &new.quiet_to) {
        push_quiet(&app);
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
        .lk()
        .clone()
        .ok_or("Обновление не найдено")?;
    let ui = app.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        update::download(&found, &|p| {
            let _ = ui.emit_to(RAIL_LABEL, "update-progress", p);
            let _ = ui.emit_to(PANEL_LABEL, "update-progress", p);
        })
    })
    .await
    .map_err(|e| e.to_string())??;
    // /UPDATE: without it the installer uninstalls an app of the same version number first, which
    // drops the autostart entry and the pinned shortcuts, or stops at the uninstaller's language question.
    std::process::Command::new(&path)
        .args(["/P", "/R", "/UPDATE"])
        .spawn()
        .map_err(|e| format!("не удалось запустить установщик: {e}"))?;
    app.exit(0);
    Ok(())
}

#[tauri::command(async)]
fn ask_list<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<Vec<Ask>, String> {
    from_ui(&webview)?;
    Ok(app.state::<State>().asks.lk().clone())
}

/// The prompt's answer. `remember` keeps it in the account's settings; allowing a refused
/// request always does (the page then asks again).
#[tauri::command(async)]
fn ask_answer<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: u64,
    allow: bool,
    remember: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    let state = app.state::<State>();
    let Some(ask) = state.asks.lk().iter().find(|a| a.id == id).cloned() else {
        return Ok(());
    };
    // A Windows hint only closes: there is nothing to remember.
    let remember = !ask.system && (remember || (ask.blocked && allow));
    // Requests of the same account and device waiting behind this one get the same answer.
    let same: Vec<u64> = {
        let mut asks = state.asks.lk();
        let ids: Vec<u64> = asks
            .iter()
            .filter(|a| {
                a.id == id
                    || (!a.blocked
                        && !a.system
                        && !ask.system
                        && a.account == ask.account
                        && a.device == ask.device)
            })
            .map(|a| a.id)
            .collect();
        asks.retain(|a| !ids.contains(&a.id));
        ids
    };
    if !ask.blocked && !ask.system {
        finish_requests(&app, same, allow);
    }
    if remember {
        let mut store = state.store.lk();
        if let Some(a) = store.accounts.iter_mut().find(|a| a.id == ask.account) {
            a.media.set(
                ask.device,
                if allow { Access::Allow } else { Access::Block },
            );
        }
        save_store(&app, &store);
    }
    if remember {
        apply_media(&app, &ask.account);
    }
    asks_changed(&app);
    notify_changed(&app);
    Ok(())
}

/// Windows' own privacy switches («Разрешить приложениям доступ к микрофону / камере»).
#[tauri::command(async)]
fn privacy_open<R: Runtime>(
    webview: Webview<R>,
    device: Device,
    sound: Option<bool>,
) -> Result<(), String> {
    from_ui(&webview)?;
    #[cfg(windows)]
    {
        let page = match (device, sound.unwrap_or(false)) {
            (Device::Mic, true) => "ms-settings:sound",
            (Device::Camera, true) => "ms-settings:camera",
            (Device::Mic, false) => "ms-settings:privacy-microphone",
            (Device::Camera, false) => "ms-settings:privacy-webcam",
        };
        let _ = std::process::Command::new("explorer").arg(page).spawn();
    }
    #[cfg(not(windows))]
    let _ = (device, sound);
    Ok(())
}

/// The prompt's «Настройки»: the settings page, scrolled to calls.
#[tauri::command(async)]
fn ask_settings<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    open_panel(&app, None);
    let _ = app.emit_to(PANEL_LABEL, "focus-calls", ());
    Ok(())
}

#[derive(Clone, Serialize)]
struct MenuAction {
    action: String,
    id: String,
}

// ---------- рассылка по базе (broadcast.rs) ----------

// ---------- Автоответы ----------

#[tauri::command(async)]
fn ai_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<autoreply::View, String> {
    from_ui(&webview)?;
    Ok(autoreply::view(&app))
}

/// `key`: None keeps the saved key, "" removes it. The page never gets the key back.
#[tauri::command(async)]
fn ai_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    config: autoreply::Config,
    key: Option<String>,
) -> Result<autoreply::View, String> {
    from_ui(&webview)?;
    autoreply::set(&app, config, key)
}

#[tauri::command(async)]
fn ai_account<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    on: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    if id_bytes(&id).is_none() {
        return Err("unknown account".into());
    }
    autoreply::set_account(&app, &id, on);
    Ok(())
}

#[tauri::command(async)]
fn ai_pause<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
    paused: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    autoreply::set_paused(&app, &id, paused);
    Ok(())
}

#[tauri::command(async)]
fn ai_chat<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    account: String,
    key: String,
    action: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    autoreply::chat_action(&app, &account, &key, &action)
}

#[tauri::command(async)]
fn ai_journal_clear<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    autoreply::journal_clear(&app);
    Ok(())
}

/// The service a pasted key belongs to (by its look, no request).
#[tauri::command]
fn ai_detect<R: Runtime>(webview: Webview<R>, key: String) -> Result<autoreply::Detected, String> {
    from_ui(&webview)?;
    Ok(autoreply::detect(&key))
}

/// The models the key may use. `key`: None = the saved one; `provider`: None = by the key.
#[tauri::command(async)]
fn ai_models<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    provider: Option<ai::Provider>,
    base_url: String,
    key: Option<String>,
) -> Result<autoreply::ModelsView, String> {
    from_ui(&webview)?;
    autoreply::models(&app, provider, &base_url, key)
}

/// Автоответ в нерабочее время: the whole setting (hours, text, accounts, own texts).
#[tauri::command(async)]
fn night_set<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    config: night::Config,
) -> Result<autoreply::View, String> {
    from_ui(&webview)?;
    autoreply::set_night(&app, config)
}

#[tauri::command(async)]
fn ai_test<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<String, String> {
    from_ui(&webview)?;
    autoreply::test(&app)
}

#[tauri::command(async)]
fn bc_get<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<broadcast::View, String> {
    from_ui(&webview)?;
    Ok(broadcast::view(&app))
}

#[tauri::command(async)]
fn bc_import<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    text: String,
) -> Result<broadcast::Imported, String> {
    from_ui(&webview)?;
    broadcast::import(&app, &text)
}

#[tauri::command(async)]
fn bc_configure<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    text: String,
    accounts: Vec<String>,
    limits: broadcast::Limits,
) -> Result<usize, String> {
    from_ui(&webview)?;
    broadcast::configure(&app, &text, accounts, limits)
}

#[tauri::command(async)]
fn bc_clear<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    pending_only: bool,
) -> Result<(), String> {
    from_ui(&webview)?;
    broadcast::clear_list(&app, pending_only)
}

#[tauri::command(async)]
fn bc_start<R: Runtime>(webview: Webview<R>, app: AppHandle<R>, trial: bool) -> Result<(), String> {
    from_ui(&webview)?;
    broadcast::start(&app, trial)
}

#[tauri::command(async)]
fn bc_stop<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<(), String> {
    from_ui(&webview)?;
    broadcast::stop(&app, "Остановлено вами.");
    Ok(())
}

/// A photo or document picked in the broadcast page: the bytes are the raw request body, the
/// name, type and text variant come in headers (percent-encoded).
#[tauri::command(async)]
fn bc_attach_add<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<broadcast::Attachment, String> {
    from_ui(&webview)?;
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("Файл не передан.".into());
    };
    let header = |k: &str| -> String {
        let v = request
            .headers()
            .get(k)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        url::form_urlencoded::parse(format!("v={v}").as_bytes())
            .next()
            .map(|(_, v)| v.into_owned())
            .unwrap_or_default()
    };
    let variants = header("x-variants")
        .split(',')
        .filter_map(|v| v.trim().parse::<usize>().ok())
        .collect();
    broadcast::attach_add(&app, &header("x-name"), &header("x-type"), data, variants)
}

#[tauri::command(async)]
fn bc_attach_remove<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<(), String> {
    from_ui(&webview)?;
    broadcast::attach_remove(&app, &id)
}

#[tauri::command(async)]
fn bc_attach_variants<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    ids: Vec<String>,
    variants: Vec<usize>,
) -> Result<(), String> {
    from_ui(&webview)?;
    broadcast::attach_variants(&app, &ids, variants)
}

/// The bytes of an attachment, for its preview in the broadcast page.
#[tauri::command(async)]
fn bc_attach_data<R: Runtime>(
    webview: Webview<R>,
    app: AppHandle<R>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    from_ui(&webview)?;
    broadcast::attach_data(&app, &id).map(tauri::ipc::Response::new)
}

#[tauri::command(async)]
fn bc_not_found_txt<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<String, String> {
    from_ui(&webview)?;
    let path = broadcast::not_found_txt(&app)?;
    if let Some(dir) = path.parent() {
        open_folder(dir);
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command(async)]
fn bc_report<R: Runtime>(webview: Webview<R>, app: AppHandle<R>) -> Result<String, String> {
    from_ui(&webview)?;
    let path = broadcast::report(&app)?;
    if let Some(dir) = path.parent() {
        open_folder(dir);
    }
    Ok(path.to_string_lossy().into_owned())
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, raw: &str) {
    let Some((action, id)) = raw.split_once(':') else {
        return;
    };
    match action {
        "railhide" => {
            {
                let state = app.state::<State>();
                let mut store = state.store.lk();
                if store.settings.rail_set(id, false) {
                    save_store(app, &store);
                }
            }
            notify_changed(app);
        }
        "railset" => open_panel_for(app, None, Some("rail".into())),
        "groupset" => open_panel_for(app, None, Some("groups".into())),
        "group-show" => {
            {
                let state = app.state::<State>();
                let mut store = state.store.lk();
                store.groups.current = id.to_string();
                store.clean_groups();
                save_store(app, &store);
            }
            notify_changed(app);
        }
        "group-put" => {
            {
                let state = app.state::<State>();
                let mut store = state.store.lk();
                if let Some((account, group)) = id.split_once('/') {
                    store.groups.put(account, group);
                    store.clean_groups();
                    save_store(app, &store);
                }
            }
            push_quiet(app);
            notify_changed(app);
        }
        "reload" => reload(app, id),
        "ai-pause" => autoreply::set_paused(app, id, true),
        "ai-resume" => autoreply::set_paused(app, id, false),
        "edit" => open_panel(app, Some(id.to_string())),
        "sleep" => {
            let state = app.state::<State>();
            let active = state.store.lk().active.clone();
            if active.as_deref() != Some(id) {
                if let Some(l) = state.live.lk().get_mut(id) {
                    l.last_used = None;
                    l.wake_until = None;
                }
                set_asleep(app, id, true);
                notify_changed(app);
            }
        }
        "personal" => {
            let on = {
                let state = app.state::<State>();
                let mut store = state.store.lk();
                let on = store.accounts.iter_mut().find(|a| a.id == id).map(|a| {
                    a.personal_only = !a.personal_only;
                    a.personal_only
                });
                save_store(app, &store);
                on
            };
            if let (Some(on), Some(w)) = (on, app.get_webview(&label_of(id))) {
                let _ = w.eval(format!(
                    "window.__hvPersonalSet && window.__hvPersonalSet({on})"
                ));
            }
            notify_changed(app);
        }
        "keep" => {
            {
                let state = app.state::<State>();
                let mut store = state.store.lk();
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
            show_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(State::default())
        .setup(|app| {
            let handle = app.handle().clone();
            if let Ok(dir) = handle.path().app_data_dir() {
                install_panic_log(dir);
            }
            autoreply::load(&handle);
            repeat::load(&handle);
            lock::load(&handle);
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
                        || autoreply::wants_awake(&handle, &a.id)
                        || repeat::wants_awake(&handle, &a.id)
                        || (budget > 0 && {
                            budget -= 1;
                            true
                        });
                    (a.id.clone(), !awake)
                })
                .collect();
            // The shared browser's network is fixed for this run: through the app's lane if the
            // app has a proxy or WireGuard now (if that cannot start, the lane refuses: nothing goes
            // out straight), else straight.
            let calls_direct = store.settings.calls_direct;
            let port = match store.net.clone().filter(|n| !n.is_direct() && !demo()) {
                Some(n) => {
                    let rt = tauri::async_runtime::handle();
                    net::set_lane(rt.inner(), net::APP_LANE, Some(&n))
                        .or_else(|_| net::set_lane(rt.inner(), net::APP_LANE, None))
                        .ok()
                }
                None => None,
            };
            *handle.state::<State>().root.lk() = Root { port, calls_direct };
            // Updates before 0.3.19 could drop the autostart entry while the setting stayed on.
            if store.settings.autostart && !demo() {
                std::thread::spawn(|| set_autostart(true));
            }
            *handle.state::<State>().store.lk() = store;
            broadcast::load(&handle);
            broadcast::spawn(&handle);
            autoreply::spawn(&handle);
            repeat::spawn(&handle);
            inbox::spawn(&handle);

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
            if lock::is_locked(&handle) {
                show_current(&handle); // the rail goes too
                lock::cover(&handle);
            }

            // The window shows right away with the rail; pages load behind it, one by one:
            // the open account first, then the settings page (hidden, so the gear opens it
            // instantly), then the other awake accounts. Sleeping accounts get no webview at all
            // until they are opened or checked.
            for (id, asleep) in &plan {
                ensure_live(&handle, id, *asleep);
            }
            autoreply::mark_live(&handle);
            repeat::mark_live(&handle);
            let h = handle.clone();
            std::thread::spawn(move || {
                let active = h.state::<State>().store.lk().active.clone();
                if let Some(id) = &active {
                    create_account_webview(&h, id, false, false);
                    show_current(&h);
                }
                ensure_panel(&h, None, None);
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
            window.on_window_event(move |event| match event {
                WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => layout(&h),
                WindowEvent::CloseRequested { api, .. } if settings(&h).close_to_tray => {
                    api.prevent_close();
                    if let Some(w) = h.get_window("main") {
                        let _ = w.hide();
                    }
                }
                _ => {}
            });
            tray(&handle)?;
            layout(&handle);

            // Sleep mode: first check 30 s after start, then every `check_every_min`.
            *handle.state::<State>().last_cycle.lk() = Some(
                Instant::now() - Duration::from_secs(settings(&handle).check_every_min as u64 * 60)
                    + Duration::from_secs(30),
            );
            let h = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(10));
                sleep_tick(&h, false);
                remind_tick(&h);
                lock::tick(&h);
            });

            // The page watchdog and the memory guard, every 5 seconds.
            let h = handle.clone();
            std::thread::spawn(move || {
                let mut last = Instant::now();
                loop {
                    std::thread::sleep(Duration::from_secs(5));
                    let now = Instant::now();
                    let stood = now.duration_since(last) > Duration::from_secs(30);
                    last = now;
                    memory_guard(&h);
                    watchdog_tick(&h, stood);
                }
            });

            // «Пул VPN и прокси»: exits change when due, checked once a minute.
            if !demo() {
                let h = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(45));
                    loop {
                        pool_tick(&h);
                        std::thread::sleep(Duration::from_secs(60));
                    }
                });
            }

            // Cloud updates: 20 s after start, then every hour.
            let h = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(20));
                loop {
                    check_update(&h, false);
                    std::thread::sleep(Duration::from_secs(3600));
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
            net_set,
            net_check,
            net_status,
            pool_add,
            pool_remove,
            pool_config,
            pool_account,
            pool_rotate,
            pool_check,
            account_remove,
            account_menu,
            rail_button_menu,
            groups_set,
            groups_menu,
            panel_open,
            panel_close,
            broadcast_open,
            ai_open,
            repeat_open,
            inbox_open,
            chats_open,
            backup_export,
            backup_restore,
            inbox_get,
            inbox_go,
            inbox_act,
            rp_get,
            rp_set,
            rp_account,
            rp_chat,
            tpl_get,
            tpl_set,
            settings_set,
            lock::lock_open,
            lock::lock_now,
            lock::lock_set,
            lock::lock_off,
            lock::lock_auto,
            check_sleeping_now,
            downloads_open,
            update_check,
            update_install,
            ask_list,
            ask_answer,
            ask_settings,
            privacy_open,
            bc_get,
            bc_import,
            bc_configure,
            bc_clear,
            bc_start,
            bc_stop,
            bc_report,
            bc_not_found_txt,
            bc_attach_add,
            bc_attach_remove,
            bc_attach_variants,
            bc_attach_data,
            ai_get,
            ai_set,
            night_set,
            ai_account,
            ai_pause,
            ai_chat,
            ai_journal_clear,
            ai_test,
            ai_detect,
            ai_models
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hivo Max");
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_backup_comes_back_without_touching_the_network_of_accounts_here() {
        use super::*;
        assert_eq!(civil_date(1_766_016_000), (2025, 12, 18));
        let acc = |id: &str, name: &str| Account {
            id: id.into(),
            name: name.into(),
            color: COLORS[0].into(),
            keep_awake: false,
            personal_only: false,
            phone: String::new(),
            max_name: String::new(),
            media: Media::default(),
            net: None,
            own_home: false,
            legacy_wg: None,
            pool: false,
        };
        let id1 = "0123456789abcdef0123456789abcdef";
        let id2 = "fedcba9876543210fedcba9876543210";
        let mut from: Store = serde_json::from_str(r#"{"accounts":[],"active":null}"#).unwrap();
        from.accounts = vec![acc(id1, "Работа"), acc(id2, "Магазин")];
        from.accounts[1].personal_only = true;
        from.accounts[1].net = Some(Net::Proxy {
            url: "socks5://1.2.3.4:1080".into(),
        });
        from.meta.insert(
            id2.into(),
            serde_json::json!({"chats":{"n:Ира":{"status":"new"}},"labels":[]}),
        );
        let json = serde_json::to_string(&backup_of(&from)).unwrap();
        let mut here: Store = serde_json::from_str(r#"{"accounts":[],"active":null}"#).unwrap();
        here.accounts = vec![acc(id1, "Старое имя")];
        let (added, updated) =
            restore_into(&mut here, serde_json::from_str(&json).unwrap()).unwrap();
        assert_eq!((added, updated), (1, 1));
        assert_eq!(here.accounts[0].name, "Работа");
        assert!(here.accounts[1].personal_only && here.accounts[1].net.is_some());
        assert!(here.meta.contains_key(id2));
        assert!(restore_into(
            &mut here,
            serde_json::from_str(r#"{"app":"x","version":1,"saved_at":0,"accounts":[]}"#).unwrap()
        )
        .is_err());
    }

    #[test]
    fn a_backup_from_android_keeps_labels_on_the_new_account_id() {
        use super::*;
        let file = r##"{"app":"Hivo Max","version":1,"saved_at":0,
            "accounts":[{"id":"0123456789abcdef","name":"Телефон","color":"#25d366"}],
            "settings":null,"android_settings":{"night":true},"templates":[],
            "meta":{"0123456789abcdef":{"chats":{"n:Ира":{"status":"work"}},"labels":[]}}}"##;
        let mut here: Store = serde_json::from_str(r#"{"accounts":[],"active":null}"#).unwrap();
        let (added, _) = restore_into(&mut here, serde_json::from_str(file).unwrap()).unwrap();
        assert_eq!(added, 1);
        let id = &here.accounts[0].id;
        assert_eq!(id.len(), 32);
        assert!(here.meta.contains_key(id));
    }

    #[test]
    fn a_backup_colour_must_be_hex() {
        use super::*;
        // the colour goes into the pages' markup (style="--c:…"): anything but #rrggbb falls back
        let file = r##"{"app":"Hivo Max","version":1,"saved_at":0,
            "accounts":[{"id":"0123456789abcdef","name":"A","color":"#\"><img"},
                        {"id":"fedcba9876543210","name":"B","color":"#12ab9F"}]}"##;
        let mut here: Store = serde_json::from_str(r#"{"accounts":[],"active":null}"#).unwrap();
        restore_into(&mut here, serde_json::from_str(file).unwrap()).unwrap();
        assert_eq!(here.accounts[0].color, COLORS[0]);
        assert_eq!(here.accounts[1].color, "#12ab9F");
    }

    #[test]
    fn a_failing_page_is_reloaded_then_put_to_sleep() {
        use super::{recovery_for, Recovery};
        assert_eq!(recovery_for(1, 1), Recovery::Reload);
        assert_eq!(recovery_for(2, 3), Recovery::Reload);
        assert_eq!(recovery_for(0, 1), Recovery::Restart);
        assert_eq!(recovery_for(1, 4), Recovery::Sleep);
        assert_eq!(recovery_for(6, 9), Recovery::Nothing);
    }

    #[test]
    fn sort_config_keeps_known_rules_in_the_users_order() {
        let c = super::SortConfig {
            enabled: false,
            rules: vec![
                super::SortRule {
                    id: "done".into(),
                    on: false,
                },
                super::SortRule {
                    id: "hack".into(),
                    on: true,
                },
                super::SortRule {
                    id: "done".into(),
                    on: true,
                },
                super::SortRule {
                    id: "unread".into(),
                    on: false,
                },
            ],
        }
        .normalized();
        let ids: Vec<_> = c.rules.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["done", "unread", "pinned", "status", "labels"]);
        assert!(!c.rules[0].on && !c.enabled);
    }

    use super::*;

    fn acc(id: &str, keep: bool) -> Account {
        Account {
            id: id.into(),
            name: id.into(),
            color: "#000000".into(),
            keep_awake: keep,
            personal_only: false,
            phone: String::new(),
            max_name: String::new(),
            media: Media::default(),
            net: None,
            own_home: false,
            legacy_wg: None,
            pool: false,
        }
    }

    /// WireGuard on and off: the profile moves between the shared browser and the account's own,
    /// with the sign-in key, and back; a new account has nothing to move.
    #[test]
    fn profile_moves_for_wireguard() {
        let base = std::env::temp_dir().join(format!("hivomax-move-{}", new_id()));
        let (shared, own) = (base.join("webview"), base.join("wg").join("ab"));
        let prof = shared.join("EBWebView").join("WV2Profile_ab");
        std::fs::create_dir_all(prof.join("Network")).unwrap();
        std::fs::write(prof.join("Network").join("Cookies"), b"signed in").unwrap();
        std::fs::write(shared.join("EBWebView").join("Local State"), b"key").unwrap();

        move_profile(&shared, &own, "ab", true).unwrap();
        let moved = own.join("EBWebView").join("WV2Profile_ab");
        assert_eq!(
            std::fs::read(moved.join("Network").join("Cookies")).unwrap(),
            b"signed in"
        );
        assert_eq!(
            std::fs::read(own.join("EBWebView").join("Local State")).unwrap(),
            b"key"
        );
        assert!(!prof.exists());

        move_profile(&own, &shared, "ab", false).unwrap();
        assert!(prof.join("Network").join("Cookies").exists());
        assert!(!moved.exists());

        move_profile(&shared, &base.join("wg").join("new"), "new", true).unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn network_setting_and_old_files() {
        let mut a = acc("x", false);
        let plain = serde_json::to_string(&a).unwrap();
        assert!(!plain.contains("\"net\":"), "{plain}");
        a.net = Some(Net::Proxy {
            url: "socks5://1.2.3.4:1080".into(),
        });
        let back: Account = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
        assert_eq!(back.net, a.net);
        // the first test build: "wg" text and "wg_home"
        let old: Account = serde_json::from_str(
            r##"{"id":"x","name":"x","color":"#000000","wg":"[Interface]","wg_home":true}"##,
        )
        .unwrap();
        assert_eq!(old.legacy_wg.as_deref(), Some("[Interface]"));
        assert!(old.own_home);
        assert!(!serde_json::to_string(&old).unwrap().contains("\"wg\""));
    }

    #[test]
    fn which_browser_an_account_needs() {
        let proxy = Net::Proxy {
            url: "socks5://1.2.3.4:1080".into(),
        };
        let mut store = Store::default();
        let mut a = acc("x", false);
        let plain = Root::default();
        let proxied = Root {
            port: Some(1),
            calls_direct: false,
        };
        assert!(!wants_own(&store, &a, plain));
        // the app gets a proxy during the run: accounts that follow it need a browser of their own
        store.net = Some(proxy.clone());
        assert!(wants_own(&store, &a, plain));
        // ...after a restart the shared browser has it
        assert!(!wants_own(&store, &a, proxied));
        a.net = Some(Net::Direct);
        assert!(wants_own(&store, &a, proxied));
        assert!(!wants_own(&store, &a, plain));
        assert!(effective(&store, &a).is_direct());
        assert!(browser_args(Some(7), false).contains("disable_non_proxied_udp"));
        assert!(!browser_args(None, false).contains("proxy"));
    }

    fn live(asleep: bool, used_ago: u64, now: Instant) -> Live {
        Live {
            last_used: Some(now - Duration::from_secs(used_ago)),
            asleep,
            ..Live::default()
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
            media_v: 1,
            net: None,
            pool: Default::default(),
            templates: vec![],
            groups: Groups::default(),
            sort: SortConfig::default(),
            meta: BTreeMap::new(),
            told: BTreeMap::new(),
            load_failed: false,
        };
        let mut l = HashMap::new();
        l.insert("a".to_string(), live(false, 5000, now));
        l.insert("b".to_string(), live(false, 4000, now)); // most recent other
        l.insert("c".to_string(), live(true, 9000, now)); // pinned
        l.insert("d".to_string(), live(false, 5000, now)); // idle > 10 min
        let mut awake = awake_set(&store, &l, now);
        awake.sort();
        assert_eq!(awake, vec!["a", "b", "c"]);

        // A call (sound playing) keeps an idle account loaded.
        l.get_mut("d").unwrap().audio = true;
        assert!(awake_set(&store, &l, now).contains(&"d".to_string()));
        l.get_mut("d").unwrap().audio = false;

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

        // Held (failing) or slept for memory: stays asleep even with the sleep mode off, but the open
        // account is never kept off.
        l.get_mut("b").unwrap().held_until = Some(now + Duration::from_secs(60));
        l.get_mut("c").unwrap().memory_slept = true;
        l.get_mut("a").unwrap().memory_slept = true;
        let mut awake = awake_set(&store, &l, now);
        awake.sort();
        assert_eq!(awake, vec!["a", "d"]);
        // the hold is over
        l.get_mut("b").unwrap().held_until = Some(now - Duration::from_secs(1));
        assert!(awake_set(&store, &l, now).contains(&"b".to_string()));
    }

    #[test]
    fn a_page_without_signs_of_life_is_loaded_again_with_backoff() {
        let t0 = Instant::now();
        let at = |s: u64| t0 + Duration::from_secs(s);
        // freshly loaded: asked at once, then not before the next ping time
        assert_eq!(watch_verdict(at(1), t0, None, true, false, 0), Watch::Ping);
        assert_eq!(
            watch_verdict(at(5), t0, Some(at(1)), true, false, 0),
            Watch::Fine
        );
        assert_eq!(
            watch_verdict(at(11), t0, Some(at(1)), true, false, 0),
            Watch::Ping
        );
        // on screen: 45 s of silence; hidden: 120 s
        assert_eq!(
            watch_verdict(at(46), t0, Some(at(41)), true, false, 0),
            Watch::Reload
        );
        assert_eq!(
            watch_verdict(at(46), t0, Some(at(41)), false, false, 0),
            Watch::Fine
        );
        assert_eq!(
            watch_verdict(at(121), t0, Some(at(100)), false, false, 0),
            Watch::Reload
        );
        // each recent failure waits longer
        assert_eq!(
            watch_verdict(at(60), t0, Some(at(55)), true, false, 1),
            Watch::Fine
        );
        assert_eq!(
            watch_verdict(at(91), t0, Some(at(85)), true, false, 1),
            Watch::Reload
        );
        // still about:blank after it was woken
        assert_eq!(
            watch_verdict(at(21), t0, Some(at(15)), false, true, 0),
            Watch::Reload
        );
        // an answer counts from then
        assert_eq!(
            watch_verdict(at(200), at(190), Some(at(190)), false, false, 0),
            Watch::Fine
        );
        // the fourth failure within the window holds the account
        assert_eq!(recovery_for(1, 3), Recovery::Reload);
        assert_eq!(recovery_for(1, 4), Recovery::Sleep);
    }

    #[test]
    fn a_store_that_cannot_be_read_is_never_replaced() {
        let dir = std::env::temp_dir().join(format!("hivomax-store-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        // no file: a fresh start that may save
        assert!(read_json::<Store>(&path).is_ok_and(|s| s.accounts.is_empty()));
        // broken file, good .bak: the .bak, and the broken file is kept as .bad
        std::fs::write(&path, b"{broken").unwrap();
        std::fs::write(
            path.with_extension("json.bak"),
            br##"{"accounts":[{"id":"a","name":"A","color":"#000"}],"active":"a"}"##,
        )
        .unwrap();
        assert_eq!(read_json::<Store>(&path).unwrap().accounts.len(), 1);
        assert_eq!(
            std::fs::read(path.with_extension("json.bad")).unwrap(),
            b"{broken"
        );
        // both broken: an error, so the caller starts with load_failed and saves nothing
        std::fs::write(path.with_extension("json.bak"), b"nope").unwrap();
        assert!(read_json::<Store>(&path).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The watchdog once took the broadcast's tag («HVB:»), and every result of a sending was lost.
    #[test]
    fn every_module_has_a_tag_of_its_own() {
        let tags = [
            "\u{2063}HVP:",
            broadcast::TITLE_TAG,
            autoreply::TITLE_TAG,
            aihelp::TITLE_TAG,
            repeat::TITLE_TAG,
            inbox::TITLE_TAG,
            "\u{2063}HVK:",
            "\u{2063}HVM:",
            NUMBER_TAG,
            PROFILE_TAG,
        ];
        for (i, a) in tags.iter().enumerate() {
            for b in &tags[i + 1..] {
                assert!(!a.starts_with(b) && !b.starts_with(a), "{a} / {b}");
            }
        }
        // and the page scripts write with those very tags
        assert!(PING_JS.contains("HVP:") && !PING_JS.contains("HVB:"));
        assert!(include_str!("broadcast.js").contains("HVB:"));
        assert!(include_str!("autoreply.js").contains("HVA:"));
        assert!(include_str!("repeat.js").contains("HVR:"));
        assert!(include_str!("labels.js").contains("HVQ:"));
        assert!(PHONE_SCRIPT.contains("HVN:"));
        assert!(PHONE_SCRIPT.contains("HVU:"));
    }

    #[test]
    fn the_name_in_max_is_taken_from_its_report() {
        assert_eq!(profile_name_of("\u{2063}HVU:Нина К."), Some("Нина К."));
        for bad in ["", "  ", "a\nb", &"я".repeat(65)] {
            assert_eq!(
                profile_name_of(&format!("{PROFILE_TAG}{bad}")),
                None,
                "{bad}"
            );
        }
        assert_eq!(profile_name_of("Нина"), None);
    }

    #[test]
    fn only_a_phone_number_is_taken_as_one() {
        assert_eq!(number_of("\u{2063}HVN:79990001001"), Some("79990001001"));
        for bad in [
            "",
            "7999",
            "+79990001001",
            "7999000100<b>",
            "1234567890123456",
        ] {
            assert_eq!(number_of(&format!("{NUMBER_TAG}{bad}")), None, "{bad}");
        }
        assert_eq!(number_of("79990001001"), None);
    }

    #[test]
    fn a_failed_write_is_told_and_a_good_one_clears_it() {
        let dir = std::env::temp_dir().join(format!("hivo-save-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        // the folder's place is taken by a file: nothing can be written there
        std::fs::write(dir.join("busy"), b"x").unwrap();
        save_json(&dir.join("busy").join("state.json"), b"{}");
        assert!(SAVE_PROBLEM.lock().unwrap().contains("state.json"));
        save_json(&dir.join("state.json"), b"{}");
        assert!(SAVE_PROBLEM.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn media_defaults_move_to_allow_once() {
        let json = r##"{"accounts":[{"id":"a","name":"A","color":"#000000",
            "media":{"mic":"ask","camera":"block","screen":"allow"}}],"active":null}"##;
        let mut store: Store = serde_json::from_str(json).unwrap();
        assert!(migrate_media(&mut store));
        assert_eq!(store.accounts[0].media.mic, Access::Allow);
        assert_eq!(store.accounts[0].media.camera, Access::Block);
        // A choice made after the move stays.
        store.accounts[0].media.mic = Access::Ask;
        assert!(!migrate_media(&mut store));
        assert_eq!(store.accounts[0].media.mic, Access::Ask);
    }

    #[test]
    fn a_page_gets_the_newest_statuses_of_all_accounts() {
        let mut meta = BTreeMap::new();
        meta.insert(
            "a".to_string(),
            serde_json::json!({"chats":{"n:Ира":{"status":"new"}},"labels":[]}),
        );
        assert_eq!(meta_for_page(&meta, "b"), None, "nobody changed them");
        meta.insert("b".to_string(), serde_json::json!({"chats":{},"labels":[],"statuses":[{"id":"new","name":"Лид"}],"statusesAt":5}));
        meta.insert("c".to_string(), serde_json::json!({"chats":{},"labels":[],"statuses":[{"id":"new","name":"Старый"}],"statusesAt":3}));
        let a = meta_for_page(&meta, "a").unwrap();
        assert_eq!(a["statuses"][0]["name"], "Лид");
        assert_eq!(a["chats"]["n:Ира"]["status"], "new", "its own marks stay");
        assert_eq!(
            meta_for_page(&meta, "new account").unwrap()["statusesAt"],
            5
        );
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
