//! Автоповтор: if we wrote first to a new client and they have not answered within N hours (and
//! the chat still holds only our message), the message goes to the chat once more. Off by default.
//!
//! How it sees and sends (there is no Max API and the pages have no IPC):
//! - every account with it on gets a worker that runs repeat.js in the account's page once a
//!   minute ('scan'): Max's own chat data, private chats where all messages are ours,
//!   written after the feature was switched on, plus the state of the chats already tracked;
//! - a chat with exactly one message of ours becomes «ждёт повтора» with its due time; it leaves
//!   the list when the client answers (replied), when we write there again by hand (own), when the
//!   user says «Не повторять» (cancel) or after the repeat went (sent): each chat at most once;
//! - when due, repeat.js opens the chat, checks again, types the text and presses send (like a
//!   person), and checks it appeared. Results come back through the page title (`TITLE_TAG`).
//!
//! Never: a group or channel, a chat where the client wrote anything, a chat from before the
//! feature was on, a second repeat, more than the daily limit. A repeat whose time passed while the
//! app was closed goes later only within 3 days of the message (`LATE_SECS`), else it is dropped.
//! An account shown on screen gets its repeat only after 2 minutes without the user's hands and
//! with an empty message field; a broadcast or the AI bot never share the page with it.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::{label_of, now_secs, Lk, State, PANEL_LABEL};

/// Marks a page title that carries a repeat.js result (an invisible separator first).
pub const TITLE_TAG: &str = "\u{2063}HVR:";
const PAGE_JS: &str = include_str!("repeat.js");
const STEP_EVERY: Duration = Duration::from_millis(700);
const SCAN_EVERY: Duration = Duration::from_secs(60);
const WAKE_GRACE: Duration = Duration::from_secs(25);
/// The user's hands were on the shown account's page less than this ago: wait.
const IDLE_MS: u64 = 120_000;
/// A repeat later than its time (the app was closed) still goes within this of the message.
pub const LATE_SECS: u64 = 3 * 24 * 3600;
const JOURNAL_MAX: usize = 300;
const TEXT_MAX: usize = 1000;
const AFTER: &[u32] = &[12, 24, 36, 48, 72];
/// Night: 21:00–09:00 by the computer's clock.
const NIGHT_FROM: u32 = 21 * 60;
const NIGHT_TO: u32 = 9 * 60;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    /// Hours without an answer before the repeat.
    pub after_h: u32,
    /// "same": our message again; "own": the reminder text.
    pub what: String,
    pub text: String,
    /// Hold repeats due at night till 09:00.
    pub night: bool,
    pub daily_limit: u32,
    pub accounts: BTreeSet<String>,
    /// When it was last switched on: only messages after this count.
    pub enabled_at: u64,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            enabled: false,
            after_h: 24,
            what: "same".into(),
            text: "Здравствуйте! Напомню о своём сообщении выше 🙂".into(),
            night: false,
            daily_limit: 30,
            accounts: BTreeSet::new(),
            enabled_at: 0,
        }
    }
}

impl Config {
    fn check(&mut self) {
        if !AFTER.contains(&self.after_h) {
            self.after_h = 24;
        }
        if self.what != "own" {
            self.what = "same".into();
        }
        self.text = self.text.chars().take(TEXT_MAX).collect();
        self.daily_limit = self.daily_limit.clamp(1, 200);
    }
}

/// A chat waiting for its repeat.
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Track {
    pub name: String,
    pub text: String,
    pub media: String,
    /// Our message, unix seconds.
    pub sent_at: u64,
    /// Absent from the page's data since (it may be unloaded): dropped after LATE_SECS.
    pub missing_since: u64,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Entry {
    pub at: u64,
    pub account: String,
    pub chat: String,
    pub text: String,
    pub result: String,
    pub note: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Book {
    pub config: Config,
    /// account → chat key → track
    pub waiting: BTreeMap<String, BTreeMap<String, Track>>,
    /// account → chat key → when it was settled (never again for this chat)
    pub done: BTreeMap<String, BTreeMap<String, u64>>,
    /// account → send times (the daily limit)
    pub sent: BTreeMap<String, Vec<u64>>,
    pub journal: VecDeque<Entry>,
    /// The file was there but could not be read at start: nothing is saved over it.
    #[serde(skip)]
    pub load_failed: bool,
}

#[derive(Default)]
pub struct Engine {
    book: Mutex<Book>,
    results: Mutex<HashMap<String, String>>,
    workers: Mutex<HashSet<String>>,
    status: Mutex<HashMap<String, String>>,
    woken: Mutex<HashMap<String, Instant>>,
    /// «Повторить сейчас» pressed: account → keys
    now: Mutex<HashMap<String, BTreeSet<String>>>,
}

// ---------- pure rules (tested below) ----------

pub fn due_at(t: &Track, c: &Config) -> u64 {
    t.sent_at + c.after_h as u64 * 3600
}

pub fn is_night(clock: u32) -> bool {
    !(NIGHT_TO..NIGHT_FROM).contains(&clock)
}

pub fn sent_in_day(log: &[u64], now: u64) -> usize {
    log.iter()
        .filter(|t| now.saturating_sub(**t) < 86_400)
        .count()
}

/// What goes to the chat: our text, or the reminder (also for a photo or file without a caption).
pub fn text_for(t: &Track, c: &Config) -> String {
    if c.what == "own" || t.text.trim().is_empty() {
        c.text.trim().to_string()
    } else {
        t.text.clone()
    }
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct Cand {
    pub key: String,
    pub name: String,
    pub out_n: u32,
    pub in_n: u32,
    pub first_t: u64,
    pub text: String,
    pub media: String,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct Tracked {
    pub in_n: u32,
    pub out_n: u32,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct Cmd {
    pub key: String,
    pub action: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Scan {
    r: String,
    chats: Vec<Cand>,
    tracked: HashMap<String, Tracked>,
    cmds: Vec<Cmd>,
    clock: Option<u32>,
    idle: u64,
    draft: bool,
}

/// Folds one scan of an account into the book: new chats start waiting, answered / rewritten /
/// lost ones leave. Returns the journal lines to add: (chat, result, note).
pub fn fold(
    book: &mut Book,
    id: &str,
    chats: &[Cand],
    tracked: &HashMap<String, Tracked>,
    now: u64,
) -> Vec<(String, String, String)> {
    let since = book.config.enabled_at;
    let mut lines = vec![];
    let done = book.done.entry(id.to_string()).or_default().clone();
    let waiting = book.waiting.entry(id.to_string()).or_default();
    for c in chats {
        if c.out_n == 1
            && c.in_n == 0
            && c.first_t >= since
            && c.first_t > 0
            && !done.contains_key(&c.key)
            && !waiting.contains_key(&c.key)
        {
            waiting.insert(
                c.key.clone(),
                Track {
                    name: c.name.clone(),
                    text: c.text.clone(),
                    media: c.media.clone(),
                    sent_at: c.first_t,
                    missing_since: 0,
                },
            );
        }
    }
    let mut settled = vec![];
    for (key, t) in waiting.iter_mut() {
        match tracked.get(key) {
            Some(s) if s.in_n > 0 => {
                lines.push((
                    t.name.clone(),
                    "replied".into(),
                    "Клиент ответил — повтор не нужен.".into(),
                ));
                settled.push(key.clone());
            }
            Some(s) if s.out_n >= 2 => {
                lines.push((
                    t.name.clone(),
                    "own".into(),
                    "Вы написали в чат ещё раз сами — повтор отменён.".into(),
                ));
                settled.push(key.clone());
            }
            Some(_) => t.missing_since = 0,
            None => {
                if t.missing_since == 0 {
                    t.missing_since = now;
                } else if now.saturating_sub(t.missing_since) > LATE_SECS {
                    settled.push(key.clone());
                }
            }
        }
    }
    let done = book.done.entry(id.to_string()).or_default();
    for k in settled {
        waiting.remove(&k);
        done.insert(k, now);
    }
    // forget settled chats after 60 days (the message is long out of the «only ours» window)
    done.retain(|_, t| now.saturating_sub(*t) < 60 * 86_400);
    lines
}

// ---------- storage ----------

fn book_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data dir")
        .join("repeat.json")
}

fn engine<R: Runtime>(app: &AppHandle<R>) -> &Engine {
    &app.state::<State>().inner().repeat
}

pub fn load<R: Runtime>(app: &AppHandle<R>) {
    let path = book_path(app);
    let mut book = crate::read_json::<Book>(&path).unwrap_or_else(|why| {
        crate::app_log(
            app,
            &format!("{} cannot be read ({why}): not saved over", path.display()),
        );
        Book {
            load_failed: true,
            ..Book::default()
        }
    });
    book.config.check();
    *engine(app).book.lk() = book;
}

fn save<R: Runtime>(app: &AppHandle<R>, book: &Book) {
    if book.load_failed {
        return; // the unreadable file may still be saved by hand: never over it
    }
    let Ok(data) = serde_json::to_vec_pretty(book) else {
        return;
    };
    crate::save_json(&book_path(app), &data);
}

fn journal(book: &mut Book, account: &str, chat: &str, text: &str, result: &str, note: &str) {
    book.journal.push_back(Entry {
        at: now_secs(),
        account: account.into(),
        chat: chat.chars().take(80).collect(),
        text: text
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(160)
            .collect(),
        result: result.into(),
        note: note.chars().take(300).collect(),
    });
    while book.journal.len() > JOURNAL_MAX {
        book.journal.pop_front();
    }
}

fn on(book: &Book, id: &str) -> bool {
    book.config.enabled && book.config.accounts.contains(id)
}

// ---------- for main.rs ----------

/// Called for every title of an account page; true = it was a repeat.js result (not a title).
pub fn on_title<R: Runtime>(app: &AppHandle<R>, title: &str) -> bool {
    let Some(rest) = title.strip_prefix(TITLE_TAG) else {
        return false;
    };
    if let Some((nonce, json)) = rest.split_once(':') {
        engine(app)
            .results
            .lk()
            .insert(nonce.to_string(), json.to_string());
    }
    true
}

/// The account should stay loaded for the repeats.
pub fn wants_awake<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    on(&engine(app).book.lk(), id)
}

/// The rail's summary: on, and how many chats wait.
#[derive(Clone, Serialize, Default)]
pub struct Summary {
    pub on: bool,
    pub waiting: usize,
}

pub fn summary<R: Runtime>(app: &AppHandle<R>) -> Summary {
    let book = engine(app).book.lk();
    Summary {
        on: book.config.enabled,
        waiting: if book.config.enabled {
            book.waiting
                .iter()
                .filter(|(id, _)| book.config.accounts.contains(*id))
                .map(|(_, w)| w.len())
                .sum()
        } else {
            0
        },
    }
}

pub fn mark_live<R: Runtime>(app: &AppHandle<R>) {
    let ids: Vec<(String, bool)> = {
        let book = engine(app).book.lk();
        app.state::<State>()
            .store
            .lk()
            .accounts
            .iter()
            .map(|a| (a.id.clone(), on(&book, &a.id)))
            .collect()
    };
    let state = app.state::<State>();
    let mut live = state.live.lk();
    for (id, on) in ids {
        if let Some(l) = live.get_mut(&id) {
            l.repeat = on;
        }
    }
}

fn sync_awake<R: Runtime>(app: &AppHandle<R>) {
    mark_live(app);
    crate::reconcile(app);
}

// ---------- the settings page ----------

#[derive(Clone, Serialize)]
pub struct AccountView {
    id: String,
    on: bool,
    sent_day: usize,
    status: String,
}

#[derive(Clone, Serialize)]
pub struct WaitView {
    account: String,
    key: String,
    name: String,
    color: String,
    text: String,
    media: String,
    sent_at: u64,
    due_at: u64,
}

#[derive(Clone, Serialize)]
pub struct View {
    config: Config,
    accounts: Vec<AccountView>,
    waiting: Vec<WaitView>,
    journal: Vec<Entry>,
}

const AVATAR: &[&str] = &[
    "#00a7b5", "#7b61ff", "#d1499b", "#f7891f", "#2a9df4", "#22b07d", "#8a6a4f",
];

pub fn view<R: Runtime>(app: &AppHandle<R>) -> View {
    let accounts: Vec<String> = app
        .state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .map(|a| a.id.clone())
        .collect();
    let e = engine(app);
    let book = e.book.lk();
    let status = e.status.lk();
    let now = now_secs();
    let mut waiting = vec![];
    for (id, w) in &book.waiting {
        if !accounts.contains(id) {
            continue;
        }
        for (key, t) in w {
            let h = key
                .bytes()
                .fold(0usize, |a, b| a.wrapping_mul(31).wrapping_add(b as usize));
            waiting.push(WaitView {
                account: id.clone(),
                key: key.clone(),
                name: t.name.clone(),
                color: AVATAR[h % AVATAR.len()].into(),
                text: text_for(t, &book.config),
                media: if book.config.what == "same" {
                    t.media.clone()
                } else {
                    String::new()
                },
                sent_at: t.sent_at,
                due_at: due_at(t, &book.config),
            });
        }
    }
    View {
        config: book.config.clone(),
        accounts: accounts
            .iter()
            .map(|id| AccountView {
                id: id.clone(),
                on: book.config.accounts.contains(id),
                sent_day: book.sent.get(id).map(|l| sent_in_day(l, now)).unwrap_or(0),
                status: status.get(id).cloned().unwrap_or_default(),
            })
            .collect(),
        waiting,
        journal: book.journal.iter().rev().cloned().collect(),
    }
}

pub fn notify<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit_to(PANEL_LABEL, "repeat", view(app));
    crate::notify_changed(app);
}

pub fn set<R: Runtime>(app: &AppHandle<R>, mut config: Config) -> Result<View, String> {
    config.check();
    {
        let mut book = engine(app).book.lk();
        config.accounts = book.config.accounts.clone();
        config.enabled_at = if config.enabled && !book.config.enabled {
            now_secs()
        } else {
            book.config.enabled_at
        };
        if !config.enabled {
            // switched off: nothing waits any more
            book.waiting.clear();
        }
        book.config = config;
        save(app, &book);
    }
    sync_awake(app);
    notify(app);
    Ok(view(app))
}

pub fn set_account<R: Runtime>(app: &AppHandle<R>, id: &str, on: bool) {
    {
        let mut book = engine(app).book.lk();
        if on {
            book.config.accounts.insert(id.to_string());
        } else {
            book.config.accounts.remove(id);
            book.waiting.remove(id);
        }
        save(app, &book);
    }
    sync_awake(app);
    notify(app);
}

/// The account was removed: its tracks, settled chats and limits go.
pub fn forget<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let e = engine(app);
    {
        let mut book = e.book.lk();
        book.config.accounts.remove(id);
        book.waiting.remove(id);
        book.done.remove(id);
        book.sent.remove(id);
        save(app, &book);
    }
    e.status.lk().remove(id);
    e.woken.lk().remove(id);
    e.now.lk().remove(id);
    sync_awake(app);
    notify(app);
}

/// «Повторить сейчас» / «Не повторять» (the panel or the strip in the chat).
pub fn chat_action<R: Runtime>(app: &AppHandle<R>, key: &str, action: &str) -> Result<(), String> {
    let mut book = engine(app).book.lk();
    let Some(id) = book
        .waiting
        .iter()
        .find(|(_, w)| w.contains_key(key))
        .map(|(id, _)| id.clone())
    else {
        return Err("Этот чат уже не ждёт повтора".into());
    };
    match action {
        "cancel" => {
            let t = book.waiting.get_mut(&id).and_then(|w| w.remove(key));
            book.done
                .entry(id.clone())
                .or_default()
                .insert(key.into(), now_secs());
            let name = t.map(|t| t.name).unwrap_or_default();
            journal(&mut book, &id, &name, "", "cancel", "");
            save(app, &book);
        }
        "now" => {
            engine(app)
                .now
                .lk()
                .entry(id)
                .or_default()
                .insert(key.into());
        }
        _ => return Err("unknown action".into()),
    }
    drop(book);
    notify(app);
    Ok(())
}

// ---------- the worker ----------

fn nonce() -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    format!("{:016x}", u64::from_le_bytes(b))
}

const CLEANUP_JS: &str = "(() => { const s = window.__hvr; if (s && document.title.startsWith('\\u2063HVR:')) document.title = s.oldTitle || ''; delete window.__hvr; })();";

fn watch<R: Runtime>(app: &AppHandle<R>, id: &str, job: Value, timeout: Duration) -> Option<Value> {
    let n = nonce();
    let mut job = job;
    job["nonce"] = json!(n);
    let script = PAGE_JS.replace("__JOB__", &job.to_string());
    let started = Instant::now();
    let res = loop {
        if let Some(json) = engine(app).results.lk().remove(&n) {
            break serde_json::from_str::<Value>(&json).ok();
        }
        if started.elapsed() > timeout {
            break None;
        }
        let w = app.get_webview(&label_of(id))?;
        let _ = w.eval(&script);
        std::thread::sleep(STEP_EVERY);
    };
    if let Some(w) = app.get_webview(&label_of(id)) {
        let _ = w.eval(CLEANUP_JS);
    }
    res
}

fn set_status<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) {
    let changed = {
        let mut st = engine(app).status.lk();
        st.insert(id.to_string(), text.to_string()).as_deref() != Some(text)
    };
    if changed {
        notify(app);
    }
}

fn page_ready<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let asleep = app
        .state::<State>()
        .live
        .lk()
        .get(id)
        .is_none_or(|l| l.asleep);
    let loaded = !asleep && app.get_webview(&label_of(id)).is_some();
    let mut woken = engine(app).woken.lk();
    if !loaded {
        woken.insert(id.to_string(), Instant::now());
        return false;
    }
    let since = *woken
        .entry(id.to_string())
        .or_insert_with(|| Instant::now() - WAKE_GRACE);
    since.elapsed() >= WAKE_GRACE
}

fn left(secs: u64) -> String {
    let h = secs / 3600;
    let m = (secs % 3600) / 60;
    match (h, m) {
        (0, 0) => "меньше минуты".into(),
        (0, m) => format!("{m} мин"),
        (h, m) => format!("{h} ч {m} мин"),
    }
}

fn turn<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if !page_ready(app, id) {
        return set_status(app, id, "загружается");
    }
    if crate::page_busy_for(app, id, "repeat") {
        return set_status(app, id, "ждёт: страницу занял другой модуль");
    }
    let now = now_secs();
    let (keys, bar, since) = {
        let book = engine(app).book.lk();
        let w = book.waiting.get(id).cloned().unwrap_or_default();
        let bar: serde_json::Map<String, Value> = w
            .iter()
            .map(|(k, t)| {
                let due = due_at(t, &book.config);
                (
                    k.clone(),
                    json!(format!(
                        "Автоповтор через {}, если клиент не ответит",
                        left(due.saturating_sub(now))
                    )),
                )
            })
            .collect();
        (
            w.keys().cloned().collect::<Vec<_>>(),
            bar,
            book.config.enabled_at,
        )
    };
    let job = json!({ "mode": "scan", "since": since, "keys": keys, "bar": bar });
    let Some(v) = watch(app, id, job, Duration::from_secs(8)) else {
        return set_status(app, id, "страница Max не отвечает");
    };
    let scan: Scan = serde_json::from_value(v).unwrap_or_default();
    match scan.r.as_str() {
        "logged_out" => return set_status(app, id, "аккаунт не вошёл в Max"),
        "loading" => return set_status(app, id, "Max загружается"),
        "no_store" => return set_status(app, id, "не видит чаты Max (Max изменил страницу?)"),
        "scan" => {}
        _ => return set_status(app, id, "страница Max не ответила"),
    }
    for c in &scan.cmds {
        let _ = chat_action(app, &c.key, &c.action);
    }
    {
        let mut book = engine(app).book.lk();
        let lines = fold(&mut book, id, &scan.chats, &scan.tracked, now);
        for (chat, result, note) in &lines {
            journal(&mut book, id, chat, "", result, note);
        }
        save(app, &book);
    }
    // what is due now
    let urgent = engine(app).now.lk().remove(id).unwrap_or_default();
    let (due, limit_hit, config, late) = {
        let mut book = engine(app).book.lk();
        let cfg = book.config.clone();
        let sent = book.sent.get(id).map(|l| sent_in_day(l, now)).unwrap_or(0);
        let mut late = vec![];
        let mut due = vec![];
        if let Some(w) = book.waiting.get(id) {
            for (k, t) in w {
                let at = due_at(t, &cfg);
                if urgent.contains(k) {
                    due.insert(0, (k.clone(), t.clone()));
                } else if now >= at {
                    if now.saturating_sub(t.sent_at) > LATE_SECS {
                        late.push((k.clone(), t.name.clone()));
                    } else {
                        due.push((k.clone(), t.clone()));
                    }
                }
            }
        }
        for (k, name) in &late {
            if let Some(w) = book.waiting.get_mut(id) {
                w.remove(k);
            }
            book.done
                .entry(id.to_string())
                .or_default()
                .insert(k.clone(), now);
            journal(&mut book, id, name, "", "late", "Время повтора прошло, пока Hivo Max был закрыт, а с сообщения прошло больше 3 суток.");
        }
        if !late.is_empty() {
            save(app, &book);
        }
        (due, sent >= cfg.daily_limit as usize, cfg, !late.is_empty())
    };
    if late {
        notify(app);
    }
    let waiting_n = engine(app)
        .book
        .lk()
        .waiting
        .get(id)
        .map(|w| w.len())
        .unwrap_or(0);
    let idle_status = if waiting_n > 0 {
        format!("ждут повтора: {waiting_n}")
    } else {
        "следит за новыми чатами".into()
    };
    let Some((key, track)) = due.into_iter().next() else {
        return set_status(app, id, &idle_status);
    };
    let forced = urgent.contains(&key);
    if limit_hit && !forced {
        return set_status(app, id, "лимит повторов за сутки, остальные ждут");
    }
    if config.night && !forced && scan.clock.is_some_and(is_night) {
        return set_status(app, id, "ночь: повторы уйдут в 09:00");
    }
    if crate::is_shown(app, id) && (scan.idle < IDLE_MS || scan.draft) {
        return set_status(app, id, "ждёт: вы работаете в этом аккаунте");
    }
    let text = text_for(&track, &config);
    if text.is_empty() {
        return set_status(app, id, "нет текста для повтора");
    }
    if !crate::page_claim(app, id, "repeat") {
        return;
    }
    set_status(app, id, &format!("отправляет повтор: {}", track.name));
    let res = watch(
        app,
        id,
        json!({ "mode": "send", "key": key, "text": text, "out": 1 }),
        Duration::from_secs(40),
    );
    crate::page_release(app, id);
    let r = res
        .as_ref()
        .and_then(|v| v.get("r"))
        .and_then(|r| r.as_str())
        .unwrap_or("timeout")
        .to_string();
    let mut book = engine(app).book.lk();
    let settle = |book: &mut Book| {
        if let Some(w) = book.waiting.get_mut(id) {
            w.remove(&key);
        }
        book.done
            .entry(id.to_string())
            .or_default()
            .insert(key.clone(), now_secs());
    };
    let how = if config.what == "own" || track.text.trim().is_empty() {
        "отправлен текст напоминания."
    } else {
        "отправлено то же сообщение."
    };
    let wait_note = format!("Без ответа {} ч: {how}", config.after_h);
    match r.as_str() {
        "ok" => {
            settle(&mut book);
            book.sent
                .entry(id.to_string())
                .or_default()
                .push(now_secs());
            let note = if forced {
                "Отправлено по кнопке «Повторить сейчас».".to_string()
            } else {
                wait_note
            };
            journal(&mut book, id, &track.name, &text, "sent", &note);
        }
        "replied" => {
            settle(&mut book);
            journal(
                &mut book,
                id,
                &track.name,
                "",
                "replied",
                "Клиент ответил — повтор не нужен.",
            );
        }
        "changed" => {
            settle(&mut book);
            journal(
                &mut book,
                id,
                &track.name,
                "",
                "own",
                "В чате уже больше одного вашего сообщения — повтор отменён.",
            );
        }
        "old" => {
            settle(&mut book);
            journal(
                &mut book,
                id,
                &track.name,
                "",
                "own",
                "Переписка началась до включения автоповтора — повтор отменён.",
            );
        }
        // the chat was busy or the user is typing: try again at the next scan
        "draft_present" | "interrupted" => {}
        "limit" => {
            let t = res
                .as_ref()
                .and_then(|v| v.get("text"))
                .and_then(|t| t.as_str())
                .unwrap_or("")
                .to_string();
            book.config.accounts.remove(id);
            journal(
                &mut book,
                id,
                &track.name,
                "",
                "error",
                &format!("Max пишет об ограничении: «{t}». Автоповтор в этом аккаунте выключен."),
            );
        }
        "unclear" | "timeout" => {
            // never twice: it may have gone
            settle(&mut book);
            journal(&mut book, id, &track.name, &text, "error", "Не удалось убедиться, что повтор ушёл: проверьте чат вручную. Повторно не отправляется.");
        }
        other => {
            settle(&mut book);
            journal(
                &mut book,
                id,
                &track.name,
                "",
                "error",
                &format!("Не отправлено ({other}). Повторно не отправляется."),
            );
        }
    }
    save(app, &book);
    drop(book);
    set_status(app, id, &idle_status);
    notify(app);
}

fn wanted<R: Runtime>(app: &AppHandle<R>) -> Vec<String> {
    let known: Vec<String> = app
        .state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .map(|a| a.id.clone())
        .collect();
    let book = engine(app).book.lk();
    known.into_iter().filter(|id| on(&book, id)).collect()
}

/// Keeps one worker per account with the repeats on.
pub fn spawn<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(3));
        for id in wanted(&app) {
            if !engine(&app).workers.lk().insert(id.clone()) {
                continue;
            }
            let app = app.clone();
            std::thread::spawn(move || {
                let mut last = Instant::now() - SCAN_EVERY;
                loop {
                    std::thread::sleep(Duration::from_secs(2));
                    if !wanted(&app).contains(&id) {
                        break;
                    }
                    let pressed = engine(&app).now.lk().contains_key(&id);
                    if pressed || last.elapsed() >= SCAN_EVERY {
                        last = Instant::now();
                        turn(&app, &id);
                    }
                }
                engine(&app).workers.lk().remove(&id);
                engine(&app).status.lk().remove(&id);
                notify(&app);
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(key: &str, out_n: u32, in_n: u32, t: u64) -> Cand {
        Cand {
            key: key.into(),
            name: key.into(),
            out_n,
            in_n,
            first_t: t,
            text: "Здравствуйте".into(),
            media: String::new(),
        }
    }

    fn book(enabled_at: u64) -> Book {
        let mut b = Book::default();
        b.config.enabled = true;
        b.config.enabled_at = enabled_at;
        b
    }

    #[test]
    fn only_new_chats_with_one_message_of_ours_wait() {
        let mut b = book(1000);
        let chats = vec![
            cand("a", 1, 0, 2000),
            cand("old", 1, 0, 500),
            cand("two", 2, 0, 2000),
            cand("ans", 1, 1, 2000),
        ];
        fold(&mut b, "acc", &chats, &HashMap::new(), 3000);
        let w = &b.waiting["acc"];
        assert!(w.contains_key("a"));
        assert_eq!(w.len(), 1);
        assert_eq!(due_at(&w["a"], &b.config), 2000 + 24 * 3600);
    }

    #[test]
    fn answer_or_own_message_cancels_and_never_again() {
        let mut b = book(0);
        fold(
            &mut b,
            "acc",
            &[cand("a", 1, 0, 10), cand("b", 1, 0, 10)],
            &HashMap::new(),
            20,
        );
        let mut tr = HashMap::new();
        tr.insert("a".to_string(), Tracked { in_n: 1, out_n: 1 });
        tr.insert("b".to_string(), Tracked { in_n: 0, out_n: 2 });
        let lines = fold(&mut b, "acc", &[], &tr, 30);
        assert_eq!(lines.len(), 2);
        assert!(b.waiting["acc"].is_empty());
        // the client's message is deleted later: still never again
        fold(&mut b, "acc", &[cand("a", 1, 0, 10)], &HashMap::new(), 40);
        assert!(b.waiting["acc"].is_empty());
    }

    #[test]
    fn lost_chat_is_dropped_after_three_days() {
        let mut b = book(0);
        fold(&mut b, "acc", &[cand("a", 1, 0, 10)], &HashMap::new(), 20);
        fold(&mut b, "acc", &[], &HashMap::new(), 100);
        assert!(b.waiting["acc"].contains_key("a"));
        fold(&mut b, "acc", &[], &HashMap::new(), 100 + LATE_SECS + 1);
        assert!(b.waiting["acc"].is_empty());
    }

    #[test]
    fn text_and_night() {
        let mut c = Config::default();
        let t = Track {
            text: "Добрый вечер".into(),
            ..Default::default()
        };
        assert_eq!(text_for(&t, &c), "Добрый вечер");
        let photo = Track {
            media: "🖼 Фото".into(),
            ..Default::default()
        };
        assert_eq!(text_for(&photo, &c), c.text);
        c.what = "own".into();
        assert_eq!(text_for(&t, &c), c.text);
        assert!(is_night(22 * 60));
        assert!(is_night(3 * 60));
        assert!(!is_night(9 * 60));
        assert!(!is_night(20 * 60 + 59));
    }

    #[test]
    fn config_is_checked() {
        let mut c = Config {
            after_h: 5,
            what: "x".into(),
            daily_limit: 0,
            ..Default::default()
        };
        c.check();
        assert_eq!(c.after_h, 24);
        assert_eq!(c.what, "same");
        assert_eq!(c.daily_limit, 1);
    }

    #[test]
    fn daily_limit_counts_last_24_hours() {
        assert_eq!(sent_in_day(&[10, 100_000, 150_000], 160_000), 2);
    }
}
