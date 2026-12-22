//! Автоответы: answers people who write to an account first, in private chats, with the AI
//! provider the user set (ai.rs). Ported from the user's WhatsApp assistant (whatsaihelper): its
//! rules, prompt, JSON answer with a handoff, reply pause, one reply in flight per chat, the pause
//! after the owner writes by hand, the daily limit.
//!
//! How it sees and answers (there is no Max API and the pages have no IPC):
//! - every enabled account gets a worker thread that runs autoreply.js in the account's page about
//!   every 2.5 s ('scan'): chats with an unread counter in the list, the chat open now;
//! - a private chat with a new message from the person is opened ('open'), its last ~20 messages
//!   are read, the reply pause is waited out (more messages may come), the rules decide (`decide`),
//!   the AI answers within 45 s, and broadcast.js (`job.here`) types the reply into that chat's
//!   field and presses send, checking the chat did not change and the field held no draft;
//! - results come back through the page title (`TITLE_TAG`), like the broadcast's.
//!
//! Rules that cannot be switched off: inbound only (a chat is touched only when its last message is
//! the person's and new), never a group or channel, never denies being an AI (ai::CORE_RULES); on a
//! handoff the handoff text goes once and the chat is left to a person until resumed; if the owner
//! writes in a chat by hand the bot is quiet there for an hour; one reply at a time per account
//! (so per chat); on an AI error or a Max limit notice nothing is sent and the account pauses.
//!
//! Focus: an account shown on screen is answered only after the user has not touched its page for
//! 2 minutes and its message field is empty (the bot would otherwise switch the chat under the
//! user's hands); hidden accounts are answered at once. A broadcast and the auto-reply never use
//! the same page at the same time (crate::page_claim). Accounts with the auto-reply on are kept
//! awake while it is on (Live::autoreply), the rail shows a mark instead of «Не усыплять».

use std::{
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::ai::{self, ChatMsg, Provider};
use crate::aihelp;
use crate::night;
use crate::{label_of, now_secs, Lk, State, PANEL_LABEL};

/// Marks a page title that carries a watcher result (an invisible separator first).
pub const TITLE_TAG: &str = "\u{2063}HVA:";
const WATCH_JS: &str = include_str!("autoreply.js");
const STEP_EVERY: Duration = Duration::from_millis(700);
const SCAN_EVERY: Duration = Duration::from_millis(2500);
/// The owner wrote in a chat by hand: the bot is quiet there this long.
pub const OPERATOR_PAUSE_SECS: u64 = 60 * 60;
/// An account on screen is answered only after this long without the user's input in its page.
pub const IDLE_MS: u64 = 120_000;
/// A page woken for the auto-reply gets this long to load.
const WAKE_GRACE: Duration = Duration::from_secs(20);
const JOURNAL_MAX: usize = 300;
pub const PAUSES: [u32; 5] = [0, 1, 2, 4, 8];
const PERSONA_MAX: usize = 8_000;
const KNOWLEDGE_MAX: usize = 60_000;

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    pub provider: Provider,
    /// Ollama and «свой» only; empty = the service's own address.
    pub base_url: String,
    pub model: String,
    /// Who the bot is and how it speaks.
    pub persona: String,
    /// What it may say: prices, hours, addresses, answers.
    pub knowledge: String,
    /// Sent once when the bot hands a chat to a person.
    pub handoff_text: String,
    /// Wait after the person's message before answering (more may come), seconds.
    pub pause_s: u32,
    /// Replies per account in 24 hours.
    pub daily_limit: u32,
    /// Accounts the bot answers in.
    pub accounts: BTreeSet<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: Provider::Gemini,
            base_url: String::new(),
            model: Provider::Gemini.default_model().into(),
            persona: String::new(),
            knowledge: String::new(),
            handoff_text: ai::HANDOFF_TEXT.into(),
            pause_s: 2,
            daily_limit: 100,
            accounts: BTreeSet::new(),
        }
    }
}

fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

impl Config {
    /// Settings from 0.3.0: «openai» with a server address of its own is that server's service.
    pub fn migrate(&mut self) {
        self.provider = ai::migrate(self.provider, &self.base_url);
    }

    /// Checks and trims what the settings page sent.
    pub fn clean(mut self) -> Result<Self, String> {
        self.model = cut(&self.model, 120);
        self.persona = cut(&self.persona, PERSONA_MAX);
        self.knowledge = cut(&self.knowledge, KNOWLEDGE_MAX);
        self.handoff_text = cut(&self.handoff_text, 500);
        if self.handoff_text.is_empty() {
            self.handoff_text = ai::HANDOFF_TEXT.into();
        }
        self.migrate();
        self.base_url = self.base_url.trim().to_string();
        if !self.provider.own_base() || self.base_url.trim_end_matches('/') == self.provider.base()
        {
            self.base_url.clear();
        }
        if !self.base_url.is_empty() {
            self.base_url = ai::check_base_url(&self.base_url)?.to_string();
        }
        if !PAUSES.contains(&self.pause_s) {
            self.pause_s = 2;
        }
        self.daily_limit = self.daily_limit.clamp(1, 1000);
        Ok(self)
    }
}

/// What the bot remembers about one chat.
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
#[serde(default)]
pub struct ChatRec {
    pub name: String,
    pub href: String,
    /// Not a private chat (a group, a channel, a bot): never opened again.
    pub group: bool,
    /// Handed to a person (or stopped by the user): quiet here until resumed.
    pub stopped: Option<String>,
    pub paused_until: u64,
    pub pause_reason: String,
    /// The start of every text the bot sent here (normalized), to tell them from the owner's.
    pub bot: Vec<String>,
    /// Outgoing messages already seen here (hashes).
    pub known: Vec<u64>,
    /// The person's last message the bot has dealt with (hash).
    pub last_in: u64,
    /// When the bot last read this chat; 0 = never.
    pub seen_at: u64,
    /// When the bot last sent a reply here; 0 = never.
    pub replied_at: u64,
    /// The night (night::window_key) the after-hours text went here.
    pub night: Option<i64>,
}

/// How long a chat the bot answered stays under «Чаты → бот отвечает».
pub const ANSWERING_SECS: u64 = 24 * 3600;

/// The bot is quiet in this chat now (handed to a person, stopped by you, or paused).
pub fn is_quiet(rec: &ChatRec, now: u64) -> bool {
    rec.stopped.is_some() || rec.paused_until > now
}

/// A private chat the bot replied in lately and still answers.
pub fn is_answering(rec: &ChatRec, now: u64) -> bool {
    !rec.group && !is_quiet(rec, now) && rec.replied_at > 0 && rec.replied_at + ANSWERING_SECS > now
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Entry {
    pub at: u64,
    pub account: String,
    pub chat: String,
    pub text: String,
    /// sent · handoff · operator · error · limit · skip · paused · resumed · night
    pub result: String,
    pub note: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Book {
    pub config: Config,
    /// The API key. Only here and in the request header; the settings page only learns «saved».
    pub key: Option<String>,
    /// Account → chat key → what the bot knows about it.
    pub chats: HashMap<String, HashMap<String, ChatRec>>,
    /// Account → reply times (last 24 hours) for the daily limit.
    pub sent: HashMap<String, Vec<u64>>,
    /// Account → why the bot is paused there (until the user resumes it).
    pub paused: HashMap<String, String>,
    pub journal: VecDeque<Entry>,
    /// Account → when the «limit reached» line was last written.
    pub limit_noted: HashMap<String, u64>,
    /// Автоответ в нерабочее время (night.rs).
    pub night: night::Config,
    /// The file was there but could not be read at start: nothing is saved over it.
    #[serde(skip)]
    pub load_failed: bool,
}

/// What only lives while the app runs.
#[derive(Default)]
pub struct Engine {
    book: Mutex<Book>,
    results: Mutex<HashMap<String, String>>,
    workers: Mutex<HashSet<String>>,
    /// Accounts whose page waits for an answer of the AI (on_help).
    helping: Mutex<HashSet<String>>,
    /// Account → what its worker does now.
    status: Mutex<HashMap<String, String>>,
    /// Account → when its page was woken for the auto-reply.
    woken: Mutex<HashMap<String, Instant>>,
    /// The last time someone worked in Hivo Max (its window in front, keyboard or mouse used).
    present: Mutex<Option<Instant>>,
    /// The accounts that had a worker at the last look (to wake / let sleep when it changes).
    last_wanted: Mutex<Vec<String>>,
}

// ---------- pure helpers (tested) ----------

pub fn norm(t: &str) -> String {
    t.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// FNV-1a of the normalized text.
pub fn hash(t: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in norm(t).bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// How the bot remembers what it sent: the start of the text (Max may add a link preview after it).
pub fn bot_mark(t: &str) -> String {
    norm(t).chars().take(60).collect()
}

pub fn chat_key(href: &str, name: &str) -> String {
    if href.is_empty() {
        format!("name:{name}")
    } else {
        href.to_string()
    }
}

/// «12:34» → minutes since midnight.
pub fn parse_hm(t: &str) -> Option<u32> {
    let (h, m) = t.trim().split_once(':')?;
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

/// The message time is within `window` minutes before the page's clock (across midnight too).
pub fn recent_by_clock(t: &str, clock: Option<u32>, window: u32) -> bool {
    match (parse_hm(t), clock) {
        (Some(m), Some(c)) => (c + 1440 - m) % 1440 <= window,
        _ => false,
    }
}

pub fn sent_in_day(log: &[u64], now: u64) -> usize {
    log.iter().filter(|t| **t + 86_400 > now).count()
}

fn is_bot(rec: &ChatRec, text: &str) -> bool {
    let n = norm(text);
    rec.bot
        .iter()
        .any(|b| !b.is_empty() && (n.starts_with(b.as_str()) || n.contains(b.as_str())))
}

/// The owner wrote in this chat by hand recently: an outgoing message the bot did not send and has
/// not seen before. In a chat the bot never read, only one with a time in the last hour counts
/// (older ones were there before the bot).
pub fn operator_wrote(rec: Option<&ChatRec>, msgs: &[ChatMsg], clock: Option<u32>) -> bool {
    msgs.iter().filter(|m| m.out).any(|m| match rec {
        Some(r) if r.seen_at > 0 => !is_bot(r, &m.text) && !r.known.contains(&hash(&m.text)),
        Some(r) => !is_bot(r, &m.text) && recent_by_clock(&m.t, clock, 60),
        None => recent_by_clock(&m.t, clock, 60),
    })
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Reply,
    /// Not a private chat: remembered, never opened again.
    Group,
    /// The owner wrote by hand: quiet here for an hour.
    OperatorPause,
    /// The daily limit is used up.
    Limit,
    Skip(&'static str),
}

pub struct Ctx<'a> {
    pub rec: Option<&'a ChatRec>,
    pub kind: &'a str,
    pub msgs: &'a [ChatMsg],
    pub now: u64,
    /// The page's clock, minutes since midnight.
    pub clock: Option<u32>,
    pub sent_today: usize,
    pub limit: u32,
}

/// Whether the bot answers this chat now.
pub fn decide(c: &Ctx) -> Decision {
    if c.kind != "private" {
        return Decision::Group;
    }
    if let Some(r) = c.rec {
        if r.group {
            return Decision::Group;
        }
        if r.stopped.is_some() {
            return Decision::Skip("чат передан человеку");
        }
        if r.paused_until > c.now {
            return Decision::Skip("чат на паузе");
        }
    }
    let Some(last_in) = c.msgs.iter().rev().find(|m| !m.out) else {
        // inbound only: the bot never starts a conversation
        return Decision::Skip("собеседник ничего не писал");
    };
    if operator_wrote(c.rec, c.msgs, c.clock) {
        return Decision::OperatorPause;
    }
    if c.msgs.last().is_some_and(|m| m.out) {
        return Decision::Skip("последнее сообщение уже ваше");
    }
    if c.rec.is_some_and(|r| r.last_in == hash(&last_in.text)) {
        return Decision::Skip("на это сообщение уже ответили");
    }
    if c.sent_today >= c.limit as usize {
        return Decision::Limit;
    }
    Decision::Reply
}

/// What the bot learnt from reading a chat (every outgoing message is «seen» now).
pub fn remember(rec: &mut ChatRec, name: &str, href: &str, msgs: &[ChatMsg], now: u64) {
    if !name.is_empty() {
        rec.name = name.to_string();
    }
    if !href.is_empty() {
        rec.href = href.to_string();
    }
    for m in msgs.iter().filter(|m| m.out) {
        let h = hash(&m.text);
        if !rec.known.contains(&h) {
            rec.known.push(h);
        }
    }
    let n = rec.known.len();
    if n > 80 {
        rec.known.drain(..n - 80);
    }
    rec.seen_at = now;
}

/// The trailing block of the person's messages (to see whether more came during the pause).
pub fn tail_in(msgs: &[ChatMsg]) -> Vec<String> {
    let n = msgs.iter().rev().take_while(|m| !m.out).count();
    msgs[msgs.len() - n..]
        .iter()
        .map(|m| m.text.clone())
        .collect()
}

// ---------- storage ----------

fn book_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data dir")
        .join("autoreply.json")
}

fn engine<R: Runtime>(app: &AppHandle<R>) -> &Engine {
    &app.state::<State>().inner().autoreply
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
    book.config.migrate();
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
            .take(140)
            .collect(),
        result: result.into(),
        note: note.chars().take(300).collect(),
    });
    while book.journal.len() > JOURNAL_MAX {
        book.journal.pop_front();
    }
}

fn has_key(book: &Book) -> bool {
    book.key.as_ref().is_some_and(|k| !k.is_empty()) || book.config.provider.keyless()
}

/// The AI bot is on for this account and may run (not paused).
fn ai_on(book: &Book, id: &str) -> bool {
    book.config.enabled
        && has_key(book)
        && book.config.accounts.contains(id)
        && !book.paused.contains_key(id)
}

/// The after-hours text is on for this account (not paused), at any hour.
fn night_on(book: &Book, id: &str) -> bool {
    book.night.enabled && book.night.accounts.contains(id) && !book.paused.contains_key(id)
}

/// The account needs its watcher now: the AI bot, or the after-hours text in its hours.
fn active(book: &Book, id: &str) -> bool {
    ai_on(book, id) || (night_on(book, id) && book.night.key_at(now_secs()).is_some())
}

// ---------- for main.rs ----------

/// Called for every title of an account page; true = it was a watcher result (not a title).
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

/// «ИИ» in a chat (labels.js): the page asks, the answer returns into the page. One at a time per account.
pub fn on_help<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    let Some(rest) = title.strip_prefix(aihelp::TITLE_TAG) else {
        return false;
    };
    let Some((nonce, job)) = aihelp::parse_report(rest) else {
        return true;
    };
    let (app, id, nonce) = (app.clone(), id.to_string(), nonce.to_string());
    std::thread::spawn(move || {
        let r = if engine(&app).helping.lk().insert(id.clone()) {
            let r = job.and_then(|job| help(&app, &id, &job));
            engine(&app).helping.lk().remove(&id);
            r
        } else {
            Err("ИИ ещё отвечает на прошлый вопрос. Подождите немного".into())
        };
        let (ok, text) = match r {
            Ok(text) => (true, text),
            Err(e) => (false, e),
        };
        if let Some(w) = app.get_webview(&label_of(&id)) {
            let _ = w.eval(format!(
                "window.__hvAiDone && window.__hvAiDone('{nonce}', {ok}, {})",
                Value::String(text)
            ));
        }
    });
    true
}

fn help<R: Runtime>(app: &AppHandle<R>, id: &str, job: &aihelp::Job) -> Result<String, String> {
    let (cfg, key) = {
        let book = engine(app).book.lk();
        (book.config.clone(), book.key.clone().unwrap_or_default())
    };
    let t = ai::Target {
        provider: cfg.provider,
        base_url: &cfg.base_url,
        model: &cfg.model,
        key: &key,
    };
    let port = socks_for(app, Some(id))?;
    aihelp::run(&t, &cfg.persona, &cfg.knowledge, job, port).map_err(ai::explain)
}

/// The account should stay loaded for the bot.
pub fn wants_awake<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    active(&engine(app).book.lk(), id)
}

/// The rail's mark: None = off, Some((paused, what)).
#[derive(Clone, Serialize)]
pub struct Badge {
    pub paused: bool,
    pub note: String,
}

pub fn badges<R: Runtime>(app: &AppHandle<R>) -> HashMap<String, Badge> {
    let e = engine(app);
    let book = e.book.lk();
    let status = e.status.lk();
    let mut all: HashMap<String, Badge> = HashMap::new();
    // «Автоответ в нерабочее время» works without the AI: the account is marked too
    if book.night.enabled {
        for id in &book.night.accounts {
            let paused = book.paused.get(id);
            all.insert(
                id.clone(),
                Badge {
                    paused: paused.is_some(),
                    note: match paused {
                        Some(why) => format!("на паузе: {why}"),
                        None if book.night.from == book.night.to => "круглосуточно".into(),
                        None => format!("с {} до {}", book.night.from, book.night.to),
                    },
                },
            );
        }
    }
    if book.config.enabled {
        for id in &book.config.accounts {
            let paused = book.paused.get(id);
            if paused.is_none() && !has_key(&book) && all.contains_key(id) {
                continue; // the AI has no key, the night text still answers
            }
            let note = match paused {
                Some(why) => format!("на паузе: {why}"),
                None if !has_key(&book) => "нет ключа API".into(),
                None => status.get(id).cloned().unwrap_or_else(|| "включён".into()),
            };
            all.insert(
                id.clone(),
                Badge {
                    paused: paused.is_some() || !has_key(&book),
                    note,
                },
            );
        }
    }
    all
}

/// Sets each account's «kept awake for the bot» flag and wakes / lets sleep accordingly.
pub fn sync_awake<R: Runtime>(app: &AppHandle<R>) {
    mark_live(app);
    crate::reconcile(app);
}

/// Only the flags (at start, before the pages are built).
pub fn mark_live<R: Runtime>(app: &AppHandle<R>) {
    let all: Vec<String> = app
        .state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .map(|a| a.id.clone())
        .collect();
    let ids: Vec<(String, bool)> = {
        let book = engine(app).book.lk();
        all.into_iter()
            .map(|id| {
                let on = active(&book, &id);
                (id, on)
            })
            .collect()
    };
    let state = app.state::<State>();
    let mut live = state.live.lk();
    for (id, on) in ids {
        if let Some(l) = live.get_mut(&id) {
            l.autoreply = on;
        }
    }
}

// ---------- the settings page ----------

#[derive(Clone, Serialize)]
pub struct AccountView {
    id: String,
    on: bool,
    paused: Option<String>,
    status: String,
    sent_day: usize,
}

#[derive(Clone, Serialize)]
pub struct ChatView {
    account: String,
    key: String,
    name: String,
    stopped: Option<String>,
    paused_until: u64,
    reason: String,
    replied_at: u64,
}

#[derive(Clone, Serialize)]
pub struct View {
    config: Config,
    has_key: bool,
    accounts: Vec<AccountView>,
    /// Chats the bot keeps quiet in (handed off, stopped, paused).
    chats: Vec<ChatView>,
    /// Chats the bot answered in the last 24 h and still answers, newest first.
    answering: Vec<ChatView>,
    journal: Vec<Entry>,
    idle_min: u64,
    operator_pause_min: u64,
    /// The services the menu offers.
    providers: Vec<ai::ProviderInfo>,
    /// Автоответ в нерабочее время.
    night: night::Config,
    /// Its hours are now.
    night_now: bool,
    /// Minutes since someone last worked in Hivo Max.
    away_for: u64,
    /// The after-hours texts sent lately, newest first.
    night_log: Vec<Entry>,
}

pub fn view<R: Runtime>(app: &AppHandle<R>) -> View {
    let ids: Vec<String> = app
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
    let pick = |keep: &dyn Fn(&ChatRec) -> bool| -> Vec<ChatView> {
        book.chats
            .iter()
            .filter(|(acc, _)| ids.contains(acc))
            .flat_map(|(acc, m)| {
                m.iter().filter(|(_, r)| keep(r)).map(|(k, r)| ChatView {
                    account: acc.clone(),
                    key: k.clone(),
                    name: r.name.clone(),
                    stopped: r.stopped.clone(),
                    paused_until: r.paused_until,
                    reason: r.pause_reason.clone(),
                    replied_at: r.replied_at,
                })
            })
            .collect()
    };
    let mut chats = pick(&|r| is_quiet(r, now));
    chats.sort_by(|a, b| a.name.cmp(&b.name));
    let mut answering = pick(&|r| is_answering(r, now));
    answering.sort_by(|a, b| b.replied_at.cmp(&a.replied_at).then(a.name.cmp(&b.name)));
    View {
        config: book.config.clone(),
        has_key: book.key.as_ref().is_some_and(|k| !k.is_empty()),
        accounts: ids
            .iter()
            .map(|id| AccountView {
                id: id.clone(),
                on: book.config.accounts.contains(id),
                paused: book.paused.get(id).cloned(),
                status: status.get(id).cloned().unwrap_or_default(),
                sent_day: sent_in_day(book.sent.get(id).map(Vec::as_slice).unwrap_or(&[]), now),
            })
            .collect(),
        chats,
        answering,
        journal: book.journal.iter().rev().take(80).cloned().collect(),
        idle_min: IDLE_MS / 60_000,
        operator_pause_min: OPERATOR_PAUSE_SECS / 60,
        providers: ai::catalog(),
        night: book.night.clone(),
        night_now: book.night.key_at(now).is_some(),
        away_for: away_for(app),
        night_log: book
            .journal
            .iter()
            .rev()
            .filter(|e| e.result == "night")
            .take(30)
            .cloned()
            .collect(),
    }
}

/// Saves the after-hours settings (accounts and own texts included).
pub fn set_night<R: Runtime>(app: &AppHandle<R>, config: night::Config) -> Result<View, String> {
    let config = config.clean()?;
    {
        let mut book = engine(app).book.lk();
        book.night = config;
        save(app, &book);
    }
    changed(app);
    Ok(view(app))
}

/// Tells the settings page and the rail.
pub fn notify<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit_to(PANEL_LABEL, "autoreply", view(app));
    crate::notify_changed(app);
}

fn changed<R: Runtime>(app: &AppHandle<R>) {
    sync_awake(app);
    notify(app);
}

/// Saves the settings. `key`: None keeps the stored key, "" removes it, anything else replaces it;
/// a new provider gets no key it was never given.
pub fn set<R: Runtime>(
    app: &AppHandle<R>,
    config: Config,
    key: Option<String>,
) -> Result<View, String> {
    let config = config.clean()?;
    {
        let mut book = engine(app).book.lk();
        let accounts = book.config.accounts.clone();
        if key.is_none() && !key_fits(book.key.as_deref(), book.config.provider, config.provider) {
            book.key = None;
        }
        match key.map(|k| k.trim().to_string()) {
            Some(k) if k.is_empty() => book.key = None,
            Some(k) if k.chars().any(char::is_control) || k.len() > 400 => {
                return Err("Ключ API выглядит неправильно".into())
            }
            Some(k) => book.key = Some(k),
            None => {}
        }
        // the per-account switches have their own command
        book.config = Config { accounts, ..config };
        save(app, &book);
    }
    changed(app);
    Ok(view(app))
}

/// The saved key goes to `to` only if it is the service it was given for, or one the key may belong
/// to as well (a plain `sk-` key: OpenAI or DeepSeek).
pub fn key_fits(key: Option<&str>, from: Provider, to: Provider) -> bool {
    from == to || key.is_some_and(|k| ai::detect(k).contains(&to))
}

pub fn set_account<R: Runtime>(app: &AppHandle<R>, id: &str, on: bool) {
    {
        let mut book = engine(app).book.lk();
        if on {
            book.config.accounts.insert(id.to_string());
        } else {
            book.config.accounts.remove(id);
        }
        save(app, &book);
    }
    changed(app);
}

/// The account was removed: everything the bot kept about it goes (settings, chats, limits, pause).
pub fn forget<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let e = engine(app);
    {
        let mut book = e.book.lk();
        book.config.accounts.remove(id);
        book.night.accounts.remove(id);
        book.chats.remove(id);
        book.sent.remove(id);
        book.paused.remove(id);
        book.limit_noted.remove(id);
        save(app, &book);
    }
    e.status.lk().remove(id);
    e.woken.lk().remove(id);
    e.last_wanted.lk().retain(|a| a != id);
    changed(app);
}

pub fn set_paused<R: Runtime>(app: &AppHandle<R>, id: &str, paused: bool) {
    {
        let mut book = engine(app).book.lk();
        if paused {
            book.paused.insert(id.to_string(), "поставлено вами".into());
            journal(
                &mut book,
                id,
                "",
                "",
                "paused",
                "Автоответы поставлены на паузу вручную",
            );
        } else if book.paused.remove(id).is_some() {
            journal(
                &mut book,
                id,
                "",
                "",
                "resumed",
                "Автоответы снова отвечают",
            );
        }
        save(app, &book);
    }
    changed(app);
}

/// `resume`: the bot answers in this chat again; `stop`: leaves it to the person.
pub fn chat_action<R: Runtime>(
    app: &AppHandle<R>,
    account: &str,
    key: &str,
    action: &str,
) -> Result<(), String> {
    {
        let mut book = engine(app).book.lk();
        let rec = book
            .chats
            .entry(account.to_string())
            .or_default()
            .get_mut(key)
            .ok_or("Чат не найден")?;
        let name = rec.name.clone();
        match action {
            "resume" => {
                rec.stopped = None;
                rec.paused_until = 0;
                rec.pause_reason.clear();
                journal(
                    &mut book,
                    account,
                    &name,
                    "",
                    "resumed",
                    "Бот снова отвечает в этом чате",
                );
            }
            "stop" => {
                rec.stopped = Some("остановлено вами".into());
                journal(
                    &mut book,
                    account,
                    &name,
                    "",
                    "paused",
                    "Бот не отвечает в этом чате",
                );
            }
            _ => return Err("unknown action".into()),
        }
        save(app, &book);
    }
    notify(app);
    Ok(())
}

pub fn journal_clear<R: Runtime>(app: &AppHandle<R>) {
    {
        let mut book = engine(app).book.lk();
        book.journal.clear();
        save(app, &book);
    }
    notify(app);
}

/// The local SOCKS5 port the AI request goes through: the account's (or, for `None`, the app's)
/// proxy or WireGuard; None = straight.
fn socks_for<R: Runtime>(app: &AppHandle<R>, id: Option<&str>) -> Result<Option<u16>, String> {
    if crate::demo() {
        return Ok(None);
    }
    let eff = {
        let state = app.state::<State>();
        let store = state.store.lk();
        match id.and_then(|id| store.accounts.iter().find(|a| a.id == id)) {
            Some(a) => crate::effective(&store, a),
            None => store.net.clone().unwrap_or(crate::net::Net::Direct),
        }
    };
    if eff.is_direct() {
        return Ok(None);
    }
    let lane = format!("ai-{}", id.unwrap_or("app"));
    crate::net::set_lane(tauri::async_runtime::handle().inner(), &lane, Some(&eff)).map(Some)
}

/// «Проверить»: one question to the AI with the saved settings.
pub fn test<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
    let (cfg, key) = {
        let book = engine(app).book.lk();
        (book.config.clone(), book.key.clone().unwrap_or_default())
    };
    let port = socks_for(app, None)?;
    let t = ai::Target {
        provider: cfg.provider,
        base_url: &cfg.base_url,
        model: &cfg.model,
        key: &key,
    };
    let started = Instant::now();
    let r = ai::ask(
        &t,
        &cfg.persona,
        &cfg.knowledge,
        &[ChatMsg {
            out: false,
            text: "Здравствуйте! Вы кто?".into(),
            t: String::new(),
        }],
        port,
    )
    .map_err(|e| format!("{}: {}", cfg.provider.title(), ai::explain(e)))?;
    let secs = started.elapsed().as_secs_f32();
    let mut out = format!(
        "Работает: {}, ответ за {} с. «{}»",
        cfg.model,
        format!("{secs:.1}").replace('.', ","),
        r.reply.chars().take(200).collect::<String>()
    );
    if r.handoff {
        out.push_str(" (ИИ передал бы этот диалог человеку)");
    }
    Ok(out)
}

/// What a pasted key looks like: the likeliest service and whether there is no doubt.
#[derive(Serialize, Debug, PartialEq)]
pub struct Detected {
    pub provider: Option<Provider>,
    pub sure: bool,
}

pub fn detect(key: &str) -> Detected {
    let c = ai::detect(key);
    Detected {
        provider: c.first().copied(),
        sure: c.len() == 1,
    }
}

#[derive(Serialize, Debug)]
pub struct ModelsView {
    /// The service that answered (for a plain `sk-` key: OpenAI or DeepSeek).
    pub provider: Provider,
    pub models: Vec<ai::Model>,
    pub recommended: String,
}

/// «Обновить список» and a pasted key: the models the key may use. `provider` None = by the key;
/// `key` None = the saved one, which goes only to the service it was saved for (or one the key may
/// belong to as well) and, for an own server, to the saved address.
pub fn models<R: Runtime>(
    app: &AppHandle<R>,
    provider: Option<Provider>,
    base_url: &str,
    key: Option<String>,
) -> Result<ModelsView, String> {
    let (saved, saved_for, saved_base) = {
        let book = engine(app).book.lk();
        (
            book.key.clone().unwrap_or_default(),
            book.config.provider,
            book.config.base_url.clone(),
        )
    };
    let typed = key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let candidates = match provider {
        Some(p) => vec![p],
        None => ai::detect(typed.as_deref().unwrap_or(&saved)),
    };
    if candidates.is_empty() {
        return Err("Не удалось определить сервис по ключу — выберите его в списке".into());
    }
    let port = socks_for(app, None)?;
    let mut first_err = None;
    for p in candidates {
        let key = match &typed {
            Some(k) => k.clone(),
            None if key_fits(Some(&saved), saved_for, p)
                && (!p.own_base() || base_url.trim() == saved_base.trim()) =>
            {
                saved.clone()
            }
            None => String::new(),
        };
        match ai::list_models(p, base_url, &key, port) {
            Ok(models) => {
                let recommended = models
                    .iter()
                    .find(|m| m.recommended)
                    .map(|m| m.id.clone())
                    .unwrap_or_default();
                return Ok(ModelsView {
                    provider: p,
                    models,
                    recommended,
                });
            }
            // which service answered: «OpenAI: HTTP 429…» is not mistaken for the pasted key's
            Err(e) => {
                first_err.get_or_insert(format!("{}: {e}", p.title()));
            }
        }
    }
    Err(ai::explain(first_err.unwrap_or_default()))
}

// ---------- the worker ----------

fn nonce() -> String {
    let mut b = [0u8; 8];
    let _ = getrandom::getrandom(&mut b);
    format!("{:016x}", u64::from_le_bytes(b))
}

const CLEANUP_JS: &str = "(() => { const s = window.__hva; if (s && document.title.startsWith('\\u2063HVA:')) document.title = s.oldTitle || ''; delete window.__hva; })();";

/// Runs autoreply.js in the account's page until it reports or `timeout`.
fn watch<R: Runtime>(app: &AppHandle<R>, id: &str, job: Value, timeout: Duration) -> Option<Value> {
    let n = nonce();
    let mut job = job;
    job["nonce"] = json!(n);
    let script = WATCH_JS.replace("__JOB__", &job.to_string());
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

/// The page is loaded (and has had time to load if it was woken for the bot).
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

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
struct ListChat {
    name: String,
    href: String,
    group: bool,
    saved: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct OpenChat {
    href: String,
    name: String,
    last: Option<ChatMsg>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Scan {
    r: String,
    chats: Vec<ListChat>,
    open: Option<OpenChat>,
    idle: u64,
    draft: bool,
    list: usize,
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
struct Chat {
    r: String,
    href: String,
    name: String,
    kind: String,
    messages: Vec<ChatMsg>,
    draft: bool,
    idle: u64,
    clock: Option<u32>,
}

enum Pick {
    Open,
    List(ListChat),
}

fn find_rec<'a>(
    recs: Option<&'a HashMap<String, ChatRec>>,
    href: &str,
    name: &str,
) -> Option<&'a ChatRec> {
    let recs = recs?;
    if !href.is_empty() {
        if let Some(r) = recs.get(href) {
            return Some(r);
        }
    }
    recs.get(&chat_key("", name))
        .or_else(|| recs.values().find(|r| !name.is_empty() && r.name == name))
}

fn blocked(r: Option<&ChatRec>, now: u64) -> bool {
    r.is_some_and(|r| r.group || r.stopped.is_some() || r.paused_until > now)
}

fn pause_account<R: Runtime>(app: &AppHandle<R>, id: &str, chat: &str, why: &str) {
    {
        let mut book = engine(app).book.lk();
        book.paused
            .insert(id.to_string(), why.chars().take(200).collect());
        journal(
            &mut book,
            id,
            chat,
            "",
            "error",
            &format!("{why}. Аккаунт на паузе — нажмите «Продолжить», когда проверите."),
        );
        save(app, &book);
    }
    eprintln!("autoreply: {id}: paused: {why}");
    changed(app);
}

/// One look at the account; answers one chat if one is due.
fn turn<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let (paused, ai, night_cfg) = {
        let book = engine(app).book.lk();
        (
            book.paused.get(id).cloned(),
            ai_on(&book, id),
            night_on(&book, id).then(|| book.night.clone()),
        )
    };
    if paused.is_some() {
        return;
    }
    // The AI bot answers at any hour; without it, the after-hours text in its hours when the
    // manager is away.
    let night_key = if ai {
        None
    } else {
        let Some(cfg) = night_cfg else { return };
        let Some(k) = cfg.key_at(now_secs()) else {
            return set_status(app, id, &format!("автоответ ждёт {}", cfg.from));
        };
        if !away(app, cfg.away_min) {
            return set_status(app, id, "автоответ молчит: вы в Hivo Max");
        }
        Some(k)
    };
    if !page_ready(app, id) {
        return set_status(app, id, "загружается");
    }
    if crate::page_busy(app, id) {
        return set_status(app, id, "ждёт: идёт рассылка");
    }
    let Some(scan) = watch(app, id, json!({ "mode": "scan" }), Duration::from_secs(8)) else {
        return set_status(app, id, "страница Max не отвечает");
    };
    let scan: Scan = serde_json::from_value(scan).unwrap_or_default();
    if scan.r == "logged_out" {
        return set_status(app, id, "аккаунт не вошёл в Max");
    }
    if scan.list == 0 && scan.open.is_none() {
        return set_status(app, id, "не нашёл список чатов (Max изменил вид?)");
    }
    let shown = crate::is_shown(app, id);
    if shown && (scan.idle < IDLE_MS || scan.draft) {
        return set_status(app, id, "ждёт: вы работаете в этом аккаунте");
    }
    let now = now_secs();
    let pick = {
        let book = engine(app).book.lk();
        let recs = book.chats.get(id);
        let open_due = scan.open.as_ref().is_some_and(|o| {
            let r = find_rec(recs, &o.href, &o.name);
            o.last
                .as_ref()
                .is_some_and(|m| !m.out && r.is_none_or(|r| r.last_in != hash(&m.text)))
                && !blocked(r, now)
        });
        if open_due {
            Some(Pick::Open)
        } else {
            scan.chats
                .iter()
                .find(|c| !c.group && !c.saved && !blocked(find_rec(recs, &c.href, &c.name), now))
                .cloned()
                .map(Pick::List)
        }
    };
    set_status(app, id, "следит за новыми сообщениями");
    let Some(pick) = pick else {
        return;
    };
    if !crate::page_claim(app, id, "autoreply") {
        return;
    }
    match night_key {
        Some(k) => answer_night(app, id, pick, k),
        None => answer(app, id, pick, shown),
    }
    crate::page_release(app, id);
    set_status(app, id, "следит за новыми сообщениями");
}

fn read<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Chat> {
    let v = watch(app, id, json!({ "mode": "read" }), Duration::from_secs(6))?;
    let c: Chat = serde_json::from_value(v).ok()?;
    (c.r == "chat").then_some(c)
}

fn answer<R: Runtime>(app: &AppHandle<R>, id: &str, pick: Pick, shown: bool) {
    let cfg = engine(app).book.lk().config.clone();
    let first = match &pick {
        Pick::Open => read(app, id),
        Pick::List(c) => watch(
            app,
            id,
            json!({ "mode": "open", "name": c.name, "href": c.href }),
            Duration::from_secs(14),
        )
        .and_then(|v| serde_json::from_value::<Chat>(v).ok())
        .filter(|c| c.r == "chat"),
    };
    let Some(mut chat) = first else {
        return;
    };
    // The reply pause: more messages may follow; wait while the person keeps writing.
    if cfg.pause_s > 0 && chat.kind == "private" {
        for _ in 0..3 {
            set_status(app, id, "ждёт, допишет ли собеседник");
            std::thread::sleep(Duration::from_secs(cfg.pause_s as u64));
            let Some(again) = read(app, id) else { return };
            if again.href != chat.href {
                return;
            }
            let more = tail_in(&again.messages) != tail_in(&chat.messages);
            chat = again;
            if !more {
                break;
            }
        }
    }
    if crate::is_shown(app, id) && (chat.idle < IDLE_MS || chat.draft) {
        return;
    }
    let _ = shown;
    let key = chat_key(&chat.href, &chat.name);
    let now = now_secs();
    let last_in = chat
        .messages
        .iter()
        .rev()
        .find(|m| !m.out)
        .map(|m| m.text.clone())
        .unwrap_or_default();
    let (decision, rec_name) = {
        let mut book = engine(app).book.lk();
        let sent_today = sent_in_day(book.sent.get(id).map(Vec::as_slice).unwrap_or(&[]), now);
        let limit = book.config.daily_limit;
        let recs = book.chats.entry(id.to_string()).or_default();
        // a chat first met by name in the list now has its link
        if !recs.contains_key(&key) {
            if let Some(old) = recs.remove(&chat_key("", &chat.name)) {
                recs.insert(key.clone(), old);
            }
        }
        let d = decide(&Ctx {
            rec: recs.get(&key),
            kind: &chat.kind,
            msgs: &chat.messages,
            now,
            clock: chat.clock,
            sent_today,
            limit,
        });
        let rec = recs.entry(key.clone()).or_default();
        remember(rec, &chat.name, &chat.href, &chat.messages, now);
        let name = rec.name.clone();
        match &d {
            Decision::Group => rec.group = true,
            Decision::OperatorPause => {
                rec.paused_until = now + OPERATOR_PAUSE_SECS;
                rec.pause_reason = "вы написали в чат сами".into();
                journal(
                    &mut book,
                    id,
                    &name,
                    "",
                    "operator",
                    "Вы ответили в этом чате сами — бот молчит здесь 60 мин",
                );
            }
            Decision::Limit => {
                let noted = book.limit_noted.get(id).copied().unwrap_or(0);
                if noted + 86_400 <= now {
                    book.limit_noted.insert(id.to_string(), now);
                    journal(&mut book, id, &name, "", "limit", &format!("Дневной лимит ответов ({limit}) исчерпан: бот молчит, пока не освободится"));
                }
            }
            _ => {}
        }
        save(app, &book);
        (d, name)
    };
    if decision != Decision::Reply {
        return;
    }

    // The AI: one reply in flight for this account (this thread), 45 s at most.
    set_status(app, id, &format!("готовит ответ: {rec_name}"));
    let key_text = engine(app).book.lk().key.clone().unwrap_or_default();
    let port = match socks_for(app, Some(id)) {
        Ok(p) => p,
        Err(e) => {
            return pause_account(
                app,
                id,
                &rec_name,
                &format!("Сеть аккаунта для ИИ не поднялась: {e}"),
            )
        }
    };
    let t = ai::Target {
        provider: cfg.provider,
        base_url: &cfg.base_url,
        model: &cfg.model,
        key: &key_text,
    };
    let reply = match ai::ask(&t, &cfg.persona, &cfg.knowledge, &chat.messages, port) {
        Ok(r) => r,
        Err(e) => return pause_account(app, id, &rec_name, &format!("Ошибка ИИ: {e}")),
    };
    let handoff = reply.handoff || reply.reply.trim().is_empty();
    let text = if handoff {
        cfg.handoff_text.clone()
    } else {
        reply.reply.clone()
    };

    // Before sending: still on, still the same chat, nobody answered, no draft, the user not back.
    if !engine(app).book.lk().config.enabled || !wants_awake(app, id) {
        return;
    }
    let Some(fresh) = read(app, id) else { return };
    let skip = |why: &str| {
        let mut book = engine(app).book.lk();
        journal(&mut book, id, &rec_name, &text, "skip", why);
        save(app, &book);
        drop(book);
        notify(app);
    };
    if fresh.href != chat.href {
        return skip("Ответ не отправлен: в аккаунте открыли другой чат");
    }
    if fresh.messages.last().is_some_and(|m| m.out) {
        return skip("Ответ не отправлен: в чате уже ответили");
    }
    if fresh.draft {
        return skip("Ответ не отправлен: в поле ввода есть недописанный текст");
    }
    if crate::is_shown(app, id) && fresh.idle < IDLE_MS {
        return skip("Ответ не отправлен: вы начали работать в этом аккаунте");
    }
    set_status(app, id, &format!("отправляет: {rec_name}"));
    let res = crate::broadcast::send_here(app, id, &text);
    let now = now_secs();
    match res.r.as_str() {
        "ok" | "limited_after_send" => {
            {
                let mut book = engine(app).book.lk();
                book.sent.entry(id.to_string()).or_default().push(now);
                book.sent.get_mut(id).unwrap().retain(|t| *t + 86_400 > now);
                let rec = book
                    .chats
                    .entry(id.to_string())
                    .or_default()
                    .entry(key.clone())
                    .or_default();
                rec.bot.push(bot_mark(&text));
                rec.replied_at = now;
                let n = rec.bot.len();
                if n > 40 {
                    rec.bot.drain(..n - 40);
                }
                rec.last_in = hash(&last_in);
                if handoff {
                    rec.stopped = Some(if reply.reason.is_empty() {
                        "передан человеку".into()
                    } else {
                        format!("передан человеку: {}", reply.reason)
                    });
                }
                let note = match (handoff, res.appeared) {
                    (true, _) => format!("Передано человеку{}. Бот больше не отвечает в этом чате, пока вы его не вернёте.", if reply.reason.is_empty() { String::new() } else { format!(": {}", reply.reason) }),
                    (false, true) => String::new(),
                    (false, false) => "Отправлено, но ответ не нашёлся в чате — проверьте вручную".into(),
                };
                journal(
                    &mut book,
                    id,
                    &rec_name,
                    &text,
                    if handoff { "handoff" } else { "sent" },
                    &note,
                );
                save(app, &book);
            }
            if res.r == "limited_after_send" {
                return pause_account(
                    app,
                    id,
                    &rec_name,
                    &format!("После отправки Max написал об ограничении: «{}»", res.text),
                );
            }
            notify(app);
        }
        "limited" => pause_account(
            app,
            id,
            &rec_name,
            &format!("Max пишет об ограничении: «{}»", res.text),
        ),
        "draft_present" => skip("Ответ не отправлен: в поле ввода появился текст"),
        "interrupted" => skip("Ответ не отправлен: во время отправки открыли другой чат"),
        "recipient_blocked" => skip("Человек не принимает сообщения"),
        other => pause_account(
            app,
            id,
            &rec_name,
            &format!("Не удалось отправить ответ ({other})"),
        ),
    }
}

/// Opens the picked chat (or reads the open one).
fn open_pick<R: Runtime>(app: &AppHandle<R>, id: &str, pick: &Pick) -> Option<Chat> {
    match pick {
        Pick::Open => read(app, id),
        Pick::List(c) => watch(
            app,
            id,
            json!({ "mode": "open", "name": c.name, "href": c.href }),
            Duration::from_secs(14),
        )
        .and_then(|v| serde_json::from_value::<Chat>(v).ok())
        .filter(|c| c.r == "chat"),
    }
}

/// Someone works in Hivo Max right now (see night::present_now).
#[cfg(windows)]
fn present_now<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_window("main")
        .and_then(|w| w.hwnd().ok())
        .is_some_and(|h| night::present_now(h.0 as isize))
}

#[cfg(not(windows))]
fn present_now<R: Runtime>(app: &AppHandle<R>) -> bool {
    !crate::demo()
        && app
            .get_window("main")
            .and_then(|w| w.is_focused().ok())
            .unwrap_or(false)
}

/// Notes the moment someone works in Hivo Max (called every 2 s).
fn mark_present<R: Runtime>(app: &AppHandle<R>) {
    let now = Instant::now();
    let here = present_now(app);
    let mut p = engine(app).present.lk();
    if here || p.is_none() {
        *p = Some(now);
    }
}

/// The manager is away: nobody worked in Hivo Max for `away_min` minutes (0 = always).
fn away<R: Runtime>(app: &AppHandle<R>, away_min: u32) -> bool {
    away_min == 0
        || engine(app)
            .present
            .lk()
            .is_none_or(|t| t.elapsed() >= Duration::from_secs(away_min as u64 * 60))
}

/// Minutes since someone last worked in Hivo Max (for the settings page).
fn away_for<R: Runtime>(app: &AppHandle<R>) -> u64 {
    engine(app)
        .present
        .lk()
        .map_or(0, |t| t.elapsed().as_secs() / 60)
}

/// The after-hours text: once per night per chat, no AI.
fn answer_night<R: Runtime>(app: &AppHandle<R>, id: &str, pick: Pick, night_key: i64) {
    let Some(chat) = open_pick(app, id, &pick) else {
        return;
    };
    if crate::is_shown(app, id) && (chat.idle < IDLE_MS || chat.draft) {
        return;
    }
    let key = chat_key(&chat.href, &chat.name);
    let now = now_secs();
    let last_in = chat
        .messages
        .iter()
        .rev()
        .find(|m| !m.out)
        .map(|m| m.text.clone())
        .unwrap_or_default();
    let (decision, rec_name, text) = {
        let mut book = engine(app).book.lk();
        let text = book.night.text_for(id);
        let recs = book.chats.entry(id.to_string()).or_default();
        if !recs.contains_key(&key) {
            if let Some(old) = recs.remove(&chat_key("", &chat.name)) {
                recs.insert(key.clone(), old);
            }
        }
        let d = night::decide(&night::Ctx {
            rec: recs.get(&key),
            kind: &chat.kind,
            msgs: &chat.messages,
            now,
            clock: chat.clock,
            night: night_key,
        });
        let rec = recs.entry(key.clone()).or_default();
        remember(rec, &chat.name, &chat.href, &chat.messages, now);
        let name = rec.name.clone();
        match &d {
            night::Decision::Group => rec.group = true,
            night::Decision::Done(_) => rec.last_in = hash(&last_in),
            night::Decision::OperatorPause => {
                rec.paused_until = now + OPERATOR_PAUSE_SECS;
                rec.pause_reason = "вы написали в чат сами".into();
                journal(
                    &mut book,
                    id,
                    &name,
                    "",
                    "operator",
                    "Вы ответили в этом чате сами — автоответ молчит здесь 60 мин",
                );
            }
            _ => {}
        }
        save(app, &book);
        (d, name, text)
    };
    if decision != night::Decision::Reply {
        return;
    }
    // Before sending: still on, still its hours, the same chat, nobody answered, no draft.
    let still = {
        let book = engine(app).book.lk();
        night_on(&book, id) && !ai_on(&book, id) && book.night.key_at(now_secs()) == Some(night_key)
    };
    if !still {
        return;
    }
    let Some(fresh) = read(app, id) else { return };
    let skip = |why: &str| {
        let mut book = engine(app).book.lk();
        journal(&mut book, id, &rec_name, &text, "skip", why);
        save(app, &book);
        drop(book);
        notify(app);
    };
    if fresh.href != chat.href {
        return skip("Автоответ не отправлен: в аккаунте открыли другой чат");
    }
    if fresh.messages.last().is_some_and(|m| m.out) {
        return skip("Автоответ не отправлен: в чате уже ответили");
    }
    if fresh.draft {
        return skip("Автоответ не отправлен: в поле ввода есть недописанный текст");
    }
    if crate::is_shown(app, id) && fresh.idle < IDLE_MS {
        return skip("Автоответ не отправлен: вы начали работать в этом аккаунте");
    }
    set_status(app, id, &format!("отправляет автоответ: {rec_name}"));
    let res = crate::broadcast::send_here(app, id, &text);
    match res.r.as_str() {
        "ok" | "limited_after_send" => {
            {
                let mut book = engine(app).book.lk();
                let rec = book
                    .chats
                    .entry(id.to_string())
                    .or_default()
                    .entry(key.clone())
                    .or_default();
                rec.bot.push(bot_mark(&text));
                let n = rec.bot.len();
                if n > 40 {
                    rec.bot.drain(..n - 40);
                }
                rec.last_in = hash(&last_in);
                rec.night = Some(night_key);
                let note = if res.appeared {
                    String::new()
                } else {
                    "Отправлено, но сообщение не нашлось в чате — проверьте вручную".into()
                };
                journal(&mut book, id, &rec_name, &text, "night", &note);
                save(app, &book);
            }
            if res.r == "limited_after_send" {
                return pause_account(
                    app,
                    id,
                    &rec_name,
                    &format!("После отправки Max написал об ограничении: «{}»", res.text),
                );
            }
            notify(app);
        }
        "limited" => pause_account(
            app,
            id,
            &rec_name,
            &format!("Max пишет об ограничении: «{}»", res.text),
        ),
        "draft_present" => skip("Автоответ не отправлен: в поле ввода появился текст"),
        "interrupted" => skip("Автоответ не отправлен: во время отправки открыли другой чат"),
        "recipient_blocked" => skip("Человек не принимает сообщения"),
        other => pause_account(
            app,
            id,
            &rec_name,
            &format!("Не удалось отправить автоответ ({other})"),
        ),
    }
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
    known.into_iter().filter(|id| active(&book, id)).collect()
}

/// Keeps one worker per account with the bot on.
pub fn spawn<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        mark_present(&app);
        let now_wanted = wanted(&app);
        // the after-hours text's hours began or ended: wake its accounts / let them sleep
        let moved = {
            let mut last = engine(&app).last_wanted.lk();
            let moved = *last != now_wanted;
            *last = now_wanted.clone();
            moved
        };
        if moved {
            sync_awake(&app);
            notify(&app);
        }
        for id in now_wanted {
            if !engine(&app).workers.lk().insert(id.clone()) {
                continue;
            }
            let app = app.clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(SCAN_EVERY);
                    if !wanted(&app).contains(&id) {
                        break;
                    }
                    turn(&app, &id);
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

    fn m(out: bool, text: &str, t: &str) -> ChatMsg {
        ChatMsg {
            out,
            text: text.into(),
            t: t.into(),
        }
    }

    fn ctx<'a>(rec: Option<&'a ChatRec>, msgs: &'a [ChatMsg]) -> Ctx<'a> {
        Ctx {
            rec,
            kind: "private",
            msgs,
            now: 1_000_000,
            clock: Some(12 * 60),
            sent_today: 0,
            limit: 100,
        }
    }

    #[test]
    fn answers_only_new_messages_in_private_chats() {
        let msgs = [m(false, "Здравствуйте, сколько стоит доставка?", "11:58")];
        assert_eq!(decide(&ctx(None, &msgs)), Decision::Reply);
        // groups, channels and bots are never answered
        assert_eq!(
            decide(&Ctx {
                kind: "group",
                ..ctx(None, &msgs)
            }),
            Decision::Group
        );
        assert_eq!(
            decide(&Ctx {
                kind: "bot",
                ..ctx(None, &msgs)
            }),
            Decision::Group
        );
        // inbound only: nothing from the person, or our message last
        assert!(matches!(decide(&ctx(None, &[])), Decision::Skip(_)));
        let rec = ChatRec {
            bot: vec![bot_mark("Доставка 300 ₽")],
            seen_at: 1,
            ..Default::default()
        };
        let answered = [
            m(false, "Сколько доставка?", ""),
            m(true, "Доставка 300 ₽", ""),
        ];
        assert!(matches!(
            decide(&ctx(Some(&rec), &answered)),
            Decision::Skip(_)
        ));
        // the same message is not answered twice
        let rec = ChatRec {
            last_in: hash(&msgs[0].text),
            seen_at: 1,
            ..Default::default()
        };
        assert!(matches!(decide(&ctx(Some(&rec), &msgs)), Decision::Skip(_)));
        // daily limit
        assert_eq!(
            decide(&Ctx {
                sent_today: 100,
                ..ctx(None, &msgs)
            }),
            Decision::Limit
        );
    }

    #[test]
    fn handoff_and_pauses_keep_the_bot_quiet() {
        let msgs = [m(false, "Позовите менеджера", "")];
        let stopped = ChatRec {
            stopped: Some("передан человеку".into()),
            ..Default::default()
        };
        assert!(matches!(
            decide(&ctx(Some(&stopped), &msgs)),
            Decision::Skip(_)
        ));
        let paused = ChatRec {
            paused_until: 1_000_500,
            ..Default::default()
        };
        assert!(matches!(
            decide(&ctx(Some(&paused), &msgs)),
            Decision::Skip(_)
        ));
        let over = ChatRec {
            paused_until: 999_000,
            ..Default::default()
        };
        assert_eq!(decide(&ctx(Some(&over), &msgs)), Decision::Reply);
        let group = ChatRec {
            group: true,
            ..Default::default()
        };
        assert_eq!(decide(&ctx(Some(&group), &msgs)), Decision::Group);
    }

    #[test]
    fn owner_writing_by_hand_pauses_the_chat() {
        // a chat the bot knows: an outgoing message it did not send and has not seen
        let mut rec = ChatRec::default();
        let before = [
            m(false, "Привет", ""),
            m(true, "Добрый день!", ""),
            m(false, "Есть размер M?", ""),
        ];
        remember(&mut rec, "Ольга", "https://web.max.ru/1", &before, 10);
        rec.bot.push(bot_mark("Добрый день!"));
        let now = [
            m(false, "Есть размер M?", ""),
            m(true, "Да, есть, отложить?", ""),
            m(false, "Да, пожалуйста", ""),
        ];
        assert_eq!(decide(&ctx(Some(&rec), &now)), Decision::OperatorPause);
        // the bot's own reply with a link preview added by Max is still the bot's
        let mut rec2 = rec.clone();
        rec2.bot.push(bot_mark("Каталог здесь: sad.example.ru"));
        let with_preview = [
            m(
                true,
                "Каталог здесь: sad.example.ru Сад и дом — товары для дачи",
                "",
            ),
            m(false, "Спасибо!", ""),
        ];
        assert_eq!(decide(&ctx(Some(&rec2), &with_preview)), Decision::Reply);
        // a chat the bot never read: only an owner message from the last hour counts
        let old = [
            m(true, "Ждём вас завтра", "09:10"),
            m(false, "А можно сегодня?", "11:59"),
        ];
        assert_eq!(decide(&ctx(None, &old)), Decision::Reply);
        let fresh = [
            m(true, "Сейчас посмотрю", "11:40"),
            m(false, "Жду", "11:59"),
        ];
        assert_eq!(decide(&ctx(None, &fresh)), Decision::OperatorPause);
        // across midnight
        assert!(recent_by_clock("23:50", Some(10), 60));
        assert!(!recent_by_clock("22:00", Some(10), 60));
        assert!(!recent_by_clock("", Some(10), 60));
    }

    #[test]
    fn helpers() {
        assert_eq!(hash("Привет,  мир"), hash("привет, мир"));
        assert_ne!(hash("a"), hash("b"));
        assert_eq!(chat_key("", "Анна"), "name:Анна");
        assert_eq!(
            chat_key("https://web.max.ru/5", "Анна"),
            "https://web.max.ru/5"
        );
        assert_eq!(parse_hm("9:05"), Some(545));
        assert_eq!(parse_hm("25:00"), None);
        assert_eq!(sent_in_day(&[10, 90_000, 100_000], 100_000), 2);
        let msgs = [
            m(false, "a", ""),
            m(true, "b", ""),
            m(false, "c", ""),
            m(false, "d", ""),
        ];
        assert_eq!(tail_in(&msgs), vec!["c".to_string(), "d".to_string()]);
        assert!(tail_in(&[m(true, "x", "")]).is_empty());
    }

    #[test]
    fn settings_are_checked() {
        let c = Config {
            pause_s: 3,
            daily_limit: 0,
            handoff_text: " ".into(),
            base_url: "https://x.example/v1".into(),
            ..Default::default()
        }
        .clean()
        .unwrap();
        assert_eq!(c.pause_s, 2);
        assert_eq!(c.daily_limit, 1);
        assert_eq!(c.handoff_text, ai::HANDOFF_TEXT);
        assert!(
            c.base_url.is_empty(),
            "the base URL is only for OpenAI-compatible"
        );
        let bad = Config {
            provider: Provider::Openai,
            base_url: "http://evil.example".into(),
            ..Default::default()
        };
        assert!(bad.clean().is_err());
        // 0.3.0 «openai» with an address → that service; a known service keeps no address
        let c = Config {
            provider: Provider::Openai,
            base_url: "https://openrouter.ai/api/v1".into(),
            ..Default::default()
        }
        .clean()
        .unwrap();
        assert_eq!(
            (c.provider, c.base_url.as_str()),
            (Provider::Openrouter, "")
        );
        let c = Config {
            provider: Provider::Openai,
            base_url: "https://llm.example/v1".into(),
            ..Default::default()
        }
        .clean()
        .unwrap();
        assert_eq!(c.provider, Provider::Custom);
        assert_eq!(c.base_url, "https://llm.example/v1");
        let c = Config {
            provider: Provider::Ollama,
            base_url: "http://localhost:11434/v1/".into(),
            ..Default::default()
        }
        .clean()
        .unwrap();
        assert!(c.base_url.is_empty(), "Ollama's own address is not stored");
        // the saved key goes to another service only if it may be that service's
        let sk = Some("sk-0123456789abcdef0123456789abcdef");
        assert!(key_fits(sk, Provider::Openai, Provider::Deepseek));
        assert!(!key_fits(sk, Provider::Openai, Provider::Anthropic));
        assert!(!key_fits(None, Provider::Openai, Provider::Groq));
        assert!(key_fits(None, Provider::Groq, Provider::Groq));
        assert_eq!(
            detect("sk-or-v1-abcdef0123"),
            Detected {
                provider: Some(Provider::Openrouter),
                sure: true
            }
        );
        assert!(!detect("sk-AbCdEf0123456789XyZwVu01").sure);
        let d = Config::default();
        assert!(!d.enabled, "off until the user switches it on");
        assert_eq!((d.pause_s, d.daily_limit), (2, 100));
        // old files without new fields load
        let old: Book = serde_json::from_str(r#"{"config":{"enabled":true}}"#).unwrap();
        assert!(old.config.enabled);
        assert_eq!(old.config.daily_limit, 100);
    }

    #[test]
    fn script_job_is_embedded() {
        let s = WATCH_JS.replace(
            "__JOB__",
            &json!({ "mode": "open", "name": "Анна \"А\" </script>", "nonce": "n" }).to_string(),
        );
        assert!(!s.contains("__JOB__"));
        assert!(s.contains(r#""mode":"open""#));
    }

    #[test]
    fn chats_tab_split() {
        let now = 1_000_000;
        let answered = ChatRec {
            replied_at: now - 600,
            ..Default::default()
        };
        assert!(is_answering(&answered, now));
        assert!(!is_quiet(&answered, now));
        // a day later it drops off the list
        assert!(!is_answering(&answered, now + ANSWERING_SECS));
        // never answered, a group, handed off, paused: not «бот отвечает»
        assert!(!is_answering(&ChatRec::default(), now));
        let group = ChatRec {
            group: true,
            ..answered.clone()
        };
        assert!(!is_answering(&group, now));
        let handed = ChatRec {
            stopped: Some("передан человеку".into()),
            ..answered.clone()
        };
        assert!(is_quiet(&handed, now) && !is_answering(&handed, now));
        let paused = ChatRec {
            paused_until: now + 60,
            ..answered.clone()
        };
        assert!(is_quiet(&paused, now) && !is_answering(&paused, now));
        // a pause that ran out: answering again
        let over = ChatRec {
            paused_until: now - 1,
            ..answered
        };
        assert!(!is_quiet(&over, now) && is_answering(&over, now));
    }
}
