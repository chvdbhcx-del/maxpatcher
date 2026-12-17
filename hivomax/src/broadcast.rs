//! Рассылка по базе: one message to each person of an imported list of phone numbers (people who
//! contacted the user themselves and agreed to be written to), sent from the user's own accounts
//! in this app, slowly and with limits.
//!
//! How a message is sent: the account's own Max page does what a person does by hand
//! (broadcast.js): types the number into the chat search, presses «Найти по номеру» (web Max opens
//! the chat with that person; nothing is added to contacts), puts the text into the message field
//! as a normal new message and presses send. Results come back through the page title, because
//! the Max pages have no IPC.
//!
//! Deliberately not here: changing or rotating numbers, automatic rewording of the text to get
//! past spam filters, imitating «human» behaviour, adding people to contacts. The user writes the
//! text variants themselves; each person gets one message, never a second one (the sent list is
//! kept across campaigns). The sending stops by itself on errors and on any sign that Max limits
//! an account.
//!
//! Formatting: the user writes **жирный**, __курсив__, ~~зачёркнутый~~; parse_marks() takes the
//! marks out and the page makes those pieces bold / italic / struck through in Max's field (pasted
//! as rich text, or typed with Max's own Ctrl+B / Ctrl+I / Ctrl+Shift+X). Web Max sends the field's
//! formats as message elements STRONG / EMPHASIZED / STRIKETHROUGH, so the person sees them.
//!
//! Photos and documents: the user picks them in the broadcast page (they are copied into the app's
//! data folder, `broadcast-files`). Each photo belongs to one text variant or to none (shared):
//! for each person a variant is picked at random, then `Limits::photos` random photos from that
//! variant's own set (the shared photos when it has none), plus every document of the variant and
//! every shared document. For each message the chosen files are handed to the
//! account page in pieces through eval and pasted into the message field the way a pasted file
//! is: Max uploads them and shows them above the field; the message goes out once every upload is
//! done. Images and videos go as media, everything else as files. The page never gets a handle to
//! anything on disk (guard.rs); in the strict mode («Файлы: выключены») only these files reach it.

use std::{
    collections::{BTreeSet, HashMap, HashSet},
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::{label_of, now_secs, State, PANEL_LABEL};

/// Marks a page title that carries a broadcast result (an invisible separator first).
pub const TITLE_TAG: &str = "\u{2063}HVB:";
const STEP_JS: &str = include_str!("broadcast.js");
/// How often the step script runs in the page.
const STEP_EVERY: Duration = Duration::from_millis(800);
/// Hard stop for one message, whatever the page does.
const JOB_TIMEOUT: Duration = Duration::from_secs(90);
/// A just woken account page needs time to load and connect.
const WAKE_GRACE: Duration = Duration::from_secs(25);
/// Not found in Max this many times in a row: the list is probably wrong; stop and look.
const NOT_FOUND_STOP: u32 = 5;
const MAX_RECIPIENTS: usize = 5000;
const MAX_VARIANTS: usize = 10;
const MAX_TEXT: usize = 4000;
/// Photos and documents of a campaign (sets of photos for several variants).
pub const MAX_ATTACHMENTS: usize = 60;
pub const MAX_FILE_BYTES: u64 = 30 * 1024 * 1024;
/// All the files of a campaign together.
pub const MAX_FILES_BYTES: u64 = 400 * 1024 * 1024;
/// Files in one message.
pub const MAX_PER_MESSAGE: usize = 10;
/// Base64 characters per eval when handing files to the page.
const CHUNK: usize = 512 * 1024;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum RStatus {
    #[default]
    Pending,
    Sent,
    NotFound,
    /// Not sent (the text never left the field, the chat did not open…).
    Failed,
    /// The send was pressed but the result is unclear: never sent again automatically.
    Unknown,
}

#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
pub struct Recipient {
    pub phone: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub status: RStatus,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub at: Option<u64>,
    #[serde(default)]
    pub variant: Option<usize>,
    /// Names of the photos that went with the message.
    #[serde(default)]
    pub photos: Vec<String>,
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(default)]
pub struct Limits {
    /// Random pause between two messages of one account, seconds.
    pub pause_min_s: u32,
    pub pause_max_s: u32,
    /// Messages per account per hour / per 24 hours.
    pub per_hour: u32,
    pub per_day: u32,
    /// Size of the trial batch.
    pub trial: u32,
    /// Errors in a row that take an account out of the campaign.
    pub stop_errors: u32,
    /// Random photos from the variant's set per message; 0 = the whole set.
    pub photos: u32,
}

impl Default for Limits {
    fn default() -> Self {
        // About 3–4 new chats per 2–3 hours from one account (the user's pace).
        Self {
            pause_min_s: 35 * 60,
            pause_max_s: 60 * 60,
            per_hour: 2,
            per_day: 20,
            trial: 3,
            stop_errors: 3,
            photos: 1,
        }
    }
}

impl Limits {
    /// The defaults of 0.2.1–0.2.2 (1–3 min, 15 an hour): a saved campaign still on them moves
    /// to the new, slower defaults.
    fn old_default(&self) -> bool {
        (
            self.pause_min_s,
            self.pause_max_s,
            self.per_hour,
            self.per_day,
            self.trial,
        ) == (60, 180, 15, 50, 5)
    }

    /// Hard bounds: first messages to people from a personal account are what Max limits first.
    pub fn clamp(mut self) -> Self {
        self.pause_min_s = self.pause_min_s.clamp(30, 3600);
        self.pause_max_s = self.pause_max_s.clamp(self.pause_min_s + 10, 3 * 3600);
        self.per_hour = self.per_hour.clamp(1, 30);
        self.per_day = self.per_day.clamp(1, 100);
        self.trial = self.trial.clamp(1, 20);
        self.stop_errors = self.stop_errors.clamp(1, 10);
        self.photos = self.photos.min(MAX_PER_MESSAGE as u32);
        self
    }
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    /// Being prepared: list, text, accounts.
    #[default]
    Draft,
    Trial,
    /// The trial batch is out: the user looks at it and continues.
    TrialDone,
    Running,
    /// Stopped by the user or by itself (`stop_reason`).
    Paused,
    Done,
}

/// A photo or document sent with the text.
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Attachment {
    /// File name in `broadcast-files` (random hex).
    pub id: String,
    /// The name the person sees.
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// Only with these text variants (indexes, sorted); empty = shared, with every variant.
    /// One set of photos can serve several variants (all the texts of one company).
    pub variants: Vec<usize>,
    /// 0.2.4–0.2.5: one variant or none. Read once and moved to `variants`.
    #[serde(skip_serializing)]
    pub variant: Option<usize>,
}

impl Attachment {
    /// Photos and videos go as media (and are picked at random from a set); the rest as files.
    pub fn with(&self, v: usize) -> bool {
        self.variants.contains(&v)
    }
    pub fn shared(&self) -> bool {
        self.variants.is_empty()
    }
    pub fn is_media(&self) -> bool {
        (self.mime.starts_with("image/")
            && !self.mime.contains("svg")
            && !self.mime.contains("icon"))
            || self.mime.starts_with("video/")
    }
}

/// The photos text variant `v` picks from: its own set, or the shared photos when it has none.
/// Never mixed: a variant with its own photos does not get the shared ones.
pub fn photo_pool(all: &[Attachment], v: usize) -> Vec<&Attachment> {
    let own: Vec<_> = all.iter().filter(|a| a.is_media() && a.with(v)).collect();
    if !own.is_empty() {
        return own;
    }
    all.iter().filter(|a| a.is_media() && a.shared()).collect()
}

/// Documents of variant `v`: its own and the shared ones, all of them.
pub fn docs_for(all: &[Attachment], v: usize) -> Vec<&Attachment> {
    all.iter()
        .filter(|a| !a.is_media() && (a.shared() || a.with(v)))
        .collect()
}

/// Photos sent with variant `v` at most (`photos` = 0: the whole set).
pub fn photos_per_message(pool: usize, photos: u32) -> usize {
    let n = if photos == 0 {
        pool
    } else {
        (photos as usize).min(pool)
    };
    n.min(MAX_PER_MESSAGE)
}

/// The files for one message with variant `v`: `photos` random photos of its set (photos sent
/// with the previous message are avoided while others are left), then its documents.
pub fn pick_files(
    all: &[Attachment],
    v: usize,
    photos: u32,
    last: &[String],
    mut rnd: impl FnMut() -> u64,
) -> Vec<Attachment> {
    let pool = photo_pool(all, v);
    let n = photos_per_message(pool.len(), photos);
    let (mut fresh, mut used): (Vec<_>, Vec<_>) =
        pool.into_iter().partition(|a| !last.contains(&a.id));
    let mut out = Vec::new();
    for bag in [&mut fresh, &mut used] {
        while out.len() < n && !bag.is_empty() {
            let i = (rnd() % bag.len() as u64) as usize;
            out.push(bag.swap_remove(i).clone());
        }
    }
    let room = MAX_PER_MESSAGE.saturating_sub(out.len());
    out.extend(docs_for(all, v).into_iter().take(room).cloned());
    out
}

/// A MIME type from the file name, for when the picker gives none.
pub fn mime_of(name: &str, given: &str) -> String {
    let given = given.trim();
    if !given.is_empty() && given != "application/octet-stream" && given.len() < 100 {
        return given.to_string();
    }
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "pdf" => "application/pdf",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "zip" => "application/zip",
        "rar" => "application/vnd.rar",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// Plain base64 (no dependency for this one use).
pub fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 {
            T[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if c.len() > 2 {
            T[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[derive(Clone, Serialize, Deserialize, Debug, Default)]
#[serde(default)]
pub struct Campaign {
    /// Text variants, written by the user; one is picked at random for each person (not the same
    /// twice in a row). {имя} / {имя|запасное слово} is replaced.
    pub variants: Vec<String>,
    /// Photos and documents sent with the text.
    pub attachments: Vec<Attachment>,
    /// Accounts that send, in order.
    pub accounts: Vec<String>,
    pub limits: Limits,
    pub recipients: Vec<Recipient>,
    pub phase: Phase,
    pub stop_reason: String,
    pub trial_left: u32,
    pub created_at: u64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Book {
    pub campaign: Campaign,
    /// Every number a message went to (or may have gone to): never written to again.
    pub done_phones: BTreeSet<String>,
    /// Send times per account (last 24 hours) for the hourly / daily limits.
    pub log: HashMap<String, Vec<u64>>,
    /// Account → until when it rests after Max signalled a limit (unix seconds). Survives
    /// restarts and «Продолжить».
    pub cooldown: HashMap<String, u64>,
}

/// Rest after Max signalled a limit on an account.
const COOLDOWN_SECS: u64 = 24 * 3600;

/// What only lives while the app runs.
#[derive(Default)]
pub struct Engine {
    pub book: Mutex<Book>,
    pub results: Mutex<HashMap<String, String>>,
    rt: Mutex<Run>,
    /// Last «is sending» value shown on the rail button.
    shown_live: AtomicBool,
}

#[derive(Default)]
struct Run {
    /// Account → earliest next send.
    next_at: HashMap<String, Instant>,
    /// Account → errors in a row.
    errors: HashMap<String, u32>,
    /// Accounts taken out of this run, with the reason.
    off: HashMap<String, String>,
    not_found_row: u32,
    /// Variant used for the previous message (the next one differs when there are several).
    last_variant: Option<usize>,
    /// Photos sent with the previous message (the next one gets others when there are).
    last_photos: Vec<String>,
    /// The account being used and the person being written to.
    current: Option<(String, String)>,
    /// What the engine does now, for the panel.
    doing: String,
    /// Account → when its page was woken for the broadcast.
    woken: HashMap<String, Instant>,
}

// ---------- pure helpers (tested) ----------

/// +7XXXXXXXXXX for Russian numbers written any usual way; other countries need a leading +.
pub fn normalize_phone(raw: &str) -> Option<String> {
    let plus = raw.trim_start().starts_with('+');
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    let d = match (plus, digits.len()) {
        (_, 11) if digits.starts_with('7') => digits,
        (false, 11) if digits.starts_with('8') => format!("7{}", &digits[1..]),
        (false, 10) if digits.starts_with('9') => format!("7{digits}"),
        (true, 8..=15) => digits,
        _ => return None,
    };
    Some(format!("+{d}"))
}

#[derive(Serialize, Default, Debug, PartialEq)]
pub struct Imported {
    pub added: usize,
    pub duplicates: usize,
    pub already_sent: usize,
    pub invalid: Vec<String>,
    pub too_many: usize,
}

/// One person per line: a number and, optionally, a name, split by ; , or tab (CSV from a table
/// works). A header line and empty lines are skipped.
pub fn parse_list(
    text: &str,
    existing: &[Recipient],
    done: &BTreeSet<String>,
) -> (Vec<Recipient>, Imported) {
    let mut seen: HashSet<String> = existing.iter().map(|r| r.phone.clone()).collect();
    let mut out = Vec::new();
    let mut info = Imported::default();
    for line in text.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line
            .split(['\t', ';', ','])
            .map(|p| p.trim().trim_matches('"').trim())
            .collect();
        let phone_at = parts.iter().position(|p| normalize_phone(p).is_some());
        let Some(i) = phone_at else {
            // A header («телефон;имя») or garbage.
            if line.chars().any(|c| c.is_ascii_digit()) {
                info.invalid.push(line.chars().take(40).collect());
            }
            continue;
        };
        let phone = normalize_phone(parts[i]).unwrap_or_default();
        let name = parts
            .iter()
            .enumerate()
            .filter(|(j, p)| *j != i && !p.is_empty() && !p.chars().any(|c| c.is_ascii_digit()))
            .map(|(_, p)| *p)
            .next()
            .unwrap_or("")
            .chars()
            .take(60)
            .collect::<String>();
        if done.contains(&phone) {
            info.already_sent += 1;
            continue;
        }
        if !seen.insert(phone.clone()) {
            info.duplicates += 1;
            continue;
        }
        if existing.len() + out.len() >= MAX_RECIPIENTS {
            info.too_many += 1;
            continue;
        }
        out.push(Recipient {
            phone,
            name,
            status: RStatus::Pending,
            account: None,
            at: None,
            variant: None,
            photos: Vec::new(),
            note: String::new(),
        });
    }
    info.added = out.len();
    (out, info)
}

/// The user's variants: separated by a line of three or more dashes.
pub fn split_variants(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for line in text.replace("\r\n", "\n").split('\n') {
        let t = line.trim();
        if t.len() >= 3 && t.chars().all(|c| c == '-') {
            out.push(std::mem::take(&mut cur));
        } else {
            if !cur.is_empty() {
                cur.push('\n');
            }
            cur.push_str(line);
        }
    }
    out.push(cur);
    out.into_iter()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .map(|v| v.chars().take(MAX_TEXT).collect())
        .take(MAX_VARIANTS)
        .collect()
}

/// {имя} → the name; {имя|друг} → the name or «друг» when there is none. {name} works too.
pub fn render(template: &str, name: &str) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return tidy(out);
        };
        let inner = &after[..end];
        let (key, fallback) = inner.split_once('|').unwrap_or((inner, ""));
        if matches!(key.trim().to_lowercase().as_str(), "имя" | "name") {
            let name = name.trim();
            let value = if name.is_empty() {
                fallback.trim()
            } else {
                name
            };
            rest = &after[end + 1..];
            // «**{имя}**» with no name: drop the marks too, or the person gets «****».
            if value.is_empty() {
                if let Some(m) = ["**", "__", "~~"]
                    .into_iter()
                    .find(|m| out.ends_with(m) && rest.starts_with(m))
                {
                    out.truncate(out.len() - m.len());
                    rest = &rest[m.len()..];
                }
            }
            out.push_str(value);
            continue;
        } else {
            out.push('{');
            out.push_str(inner);
            out.push('}');
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    tidy(out)
}

/// «Здравствуйте, !» left by an empty name → «Здравствуйте!».
fn tidy(s: String) -> String {
    let mut s = s;
    for (from, to) in [
        (" ,", ","),
        (", !", "!"),
        (", .", "."),
        (",!", "!"),
        ("  ", " "),
    ] {
        while s.contains(from) {
            s = s.replace(from, to);
        }
    }
    s.trim().to_string()
}

/// A piece of the text to show bold, italic or struck through. Offsets and lengths count UTF-16
/// code units (as JavaScript strings and Max message elements do).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Mark {
    pub offset: usize,
    pub length: usize,
    /// "b" bold, "i" italic, "s" strikethrough.
    pub kind: &'static str,
}

/// The user's simple marks: **жирный**, __курсив__, ~~зачёркнутый~~ → the text without the marks
/// and where each format goes. A mark counts only when it opens and closes on the same line with
/// something other than spaces inside; anything else (a lone `*`, `2*3*4`, `file_name`, `**`)
/// stays as written.
pub fn parse_marks(text: &str) -> (String, Vec<Mark>) {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    let mut marks = Vec::new();
    marks_into(&chars, &mut out, &mut pos, &mut marks);
    marks.sort_by_key(|m| (m.offset, std::cmp::Reverse(m.length)));
    (out, marks)
}

fn marks_into(src: &[char], out: &mut String, pos: &mut usize, marks: &mut Vec<Mark>) {
    let mut i = 0;
    while i < src.len() {
        let c = src[i];
        if matches!(c, '*' | '_' | '~') && src.get(i + 1) == Some(&c) {
            // The nearest closing pair on this line with something inside.
            let mut j = i + 2;
            let mut close = None;
            while j + 1 < src.len() && src[j] != '\n' {
                if src[j] == c
                    && src[j + 1] == c
                    && src[i + 2..j].iter().any(|ch| !ch.is_whitespace())
                {
                    close = Some(j);
                    break;
                }
                j += 1;
            }
            if let Some(j) = close {
                let start = *pos;
                marks_into(&src[i + 2..j], out, pos, marks);
                let kind = match c {
                    '*' => "b",
                    '_' => "i",
                    _ => "s",
                };
                marks.push(Mark {
                    offset: start,
                    length: *pos - start,
                    kind,
                });
                i = j + 2;
                continue;
            }
        }
        out.push(c);
        *pos += c.len_utf16();
        i += 1;
    }
}

/// Seconds to wait before this account may send again under the hourly and daily limits
/// (0 = may send now).
pub fn limit_wait(log: &[u64], now: u64, limits: &Limits) -> u64 {
    let wait_for = |window: u64, max: u32| -> u64 {
        let mut inside: Vec<u64> = log.iter().copied().filter(|t| *t + window > now).collect();
        if inside.len() < max as usize {
            return 0;
        }
        inside.sort_unstable();
        // The oldest send that has to leave the window first.
        let k = inside.len() - max as usize;
        inside[k] + window - now
    };
    wait_for(3600, limits.per_hour).max(wait_for(86_400, limits.per_day))
}

fn rand_u64() -> u64 {
    let mut b = [0u8; 8];
    if getrandom::getrandom(&mut b).is_err() {
        return now_secs() ^ u64::from(std::process::id());
    }
    u64::from_le_bytes(b)
}

/// A random variant of the user's texts, never the same as the previous message's.
pub fn pick_variant(n: usize, last: Option<usize>, rnd: u64) -> usize {
    match (n, last) {
        (0 | 1, _) => 0,
        (n, Some(l)) if l < n => {
            // n - 1 choices: every variant but the last one, equally likely.
            let k = (rnd % (n as u64 - 1)) as usize;
            if k >= l {
                k + 1
            } else {
                k
            }
        }
        (n, _) => (rnd % n as u64) as usize,
    }
}

pub fn pause_secs(limits: &Limits) -> u64 {
    let lo = u64::from(limits.pause_min_s);
    let hi = u64::from(limits.pause_max_s).max(lo);
    lo + rand_u64() % (hi - lo + 1)
}

#[derive(Deserialize, Debug, Default)]
struct StepResult {
    r: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    phase: String,
    /// "lost": sent, but Max's field did not take the bold / italic.
    #[serde(default)]
    fmt: String,
}

/// What a page result means for the person and the account.
#[derive(Debug, PartialEq)]
enum Outcome {
    Sent,
    NotFound,
    /// Not sent, the account may go on.
    Failed(String),
    /// Pressed send, unclear.
    Unknown(String),
    /// Max signals a limit: stop everything.
    Limited(String, bool),
    /// The account cannot send at all (signed out).
    AccountOff(String),
}

fn outcome(res: &StepResult) -> Outcome {
    let quote = |t: &str| {
        if t.is_empty() {
            String::new()
        } else {
            format!(": «{t}»")
        }
    };
    match res.r.as_str() {
        "ok" => Outcome::Sent,
        "not_found" => Outcome::NotFound,
        "limited" => Outcome::Limited(
            format!("Max пишет об ограничении{}", quote(&res.text)),
            false,
        ),
        "limited_after_send" => Outcome::Limited(
            format!(
                "После отправки Max написал об ограничении{}",
                quote(&res.text)
            ),
            true,
        ),
        "logged_out" => Outcome::AccountOff("аккаунт не вошёл в Max".into()),
        "no_page" => Outcome::AccountOff("страница аккаунта не загрузилась".into()),
        "no_search" => Outcome::AccountOff(format!(
            "на странице Max не нашлось поле поиска чатов (страница не загрузилась, нет связи через прокси или Max изменил вид){}",
            quote(&res.text)
        )),
        "no_button" => Outcome::Failed("Max не предложил «Найти по номеру»".into()),
        "chat_not_opened" => Outcome::Failed(format!("чат не открылся{}", quote(&res.text))),
        "no_composer" => {
            Outcome::Failed("в чате нет поля ввода (человек, вероятно, запретил писать ему)".into())
        }
        "insert_failed" => Outcome::Failed("текст не вставился в поле ввода".into()),
        "draft_present" => {
            Outcome::Failed("в этом чате уже есть недописанный текст, его не трогали".into())
        }
        "interrupted" => Outcome::Failed("во время отправки открыли другой чат".into()),
        "recipient_blocked" => Outcome::Failed(format!(
            "человек не принимает сообщения{}",
            quote(&res.text)
        )),
        "send_failed" => Outcome::Failed("Max не принял сообщение".into()),
        "attach_missing" => Outcome::Failed("файлы не дошли до страницы аккаунта".into()),
        "attach_failed" => Outcome::Failed(format!(
            "Max не принял фото или документ{}",
            quote(&res.text)
        )),
        "upload_timeout" => Outcome::Failed("фото или документ не успели загрузиться в Max".into()),
        "timeout" => Outcome::Unknown("нет ответа от страницы, проверьте чат вручную".into()),
        other => {
            if matches!(res.phase.as_str(), "sent" | "settle") {
                Outcome::Unknown(format!("ошибка после отправки ({other})"))
            } else {
                Outcome::Failed(format!("ошибка страницы ({other})"))
            }
        }
    }
}

// ---------- storage ----------

fn book_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data dir")
        .join("broadcast.json")
}

fn files_dir<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data dir")
        .join("broadcast-files")
}

/// Path of an attachment's copy; None for an id that is not ours.
fn file_path<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<PathBuf> {
    (!id.is_empty() && id.len() <= 32 && id.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| files_dir(app).join(id))
}

pub fn load<R: Runtime>(app: &AppHandle<R>) {
    let path = book_path(app);
    let read =
        |p: &PathBuf| -> Option<Book> { serde_json::from_slice(&std::fs::read(p).ok()?).ok() };
    let mut book = read(&path)
        .or_else(|| read(&path.with_extension("json.bak")))
        .unwrap_or_default();
    if book.campaign.limits.old_default() {
        book.campaign.limits = Limits::default();
    }
    book.campaign.limits = book.campaign.limits.clone().clamp();
    for a in &mut book.campaign.attachments {
        if let Some(v) = a.variant.take() {
            a.variants = clean_variants(vec![v]);
        }
    }
    // Sending never resumes by itself after a restart.
    if matches!(book.campaign.phase, Phase::Trial | Phase::Running) {
        book.campaign.phase = Phase::Paused;
        book.campaign.stop_reason = "Приложение было закрыто во время рассылки.".into();
    }
    *engine(app).book.lock().unwrap() = book;
}

fn save<R: Runtime>(app: &AppHandle<R>, book: &Book) {
    let path = book_path(app);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let Ok(data) = serde_json::to_vec_pretty(book) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, &data).is_ok() {
        if path.exists() {
            let _ = std::fs::copy(&path, path.with_extension("json.bak"));
        }
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn engine<R: Runtime>(app: &AppHandle<R>) -> &Engine {
    &app.state::<State>().inner().broadcast
}

// ---------- view for the panel ----------

#[derive(Clone, Serialize)]
pub struct AccountState {
    id: String,
    sent_hour: usize,
    sent_day: usize,
    off: Option<String>,
    next_in: u64,
    /// Seconds of rest left after Max signalled a limit.
    cooldown: u64,
}

#[derive(Clone, Serialize)]
pub struct View {
    campaign: Campaign,
    history: usize,
    accounts: Vec<AccountState>,
    doing: String,
    current: Option<String>,
}

pub fn view<R: Runtime>(app: &AppHandle<R>) -> View {
    let e = engine(app);
    let book = e.book.lock().unwrap();
    let rt = e.rt.lock().unwrap();
    let now = now_secs();
    let inst = Instant::now();
    View {
        campaign: book.campaign.clone(),
        history: book.done_phones.len(),
        accounts: book
            .campaign
            .accounts
            .iter()
            .map(|id| {
                let log = book.log.get(id).map(Vec::as_slice).unwrap_or(&[]);
                let pause = rt
                    .next_at
                    .get(id)
                    .map(|t| t.saturating_duration_since(inst).as_secs())
                    .unwrap_or(0);
                AccountState {
                    id: id.clone(),
                    sent_hour: log.iter().filter(|t| **t + 3600 > now).count(),
                    sent_day: log.iter().filter(|t| **t + 86_400 > now).count(),
                    off: rt.off.get(id).cloned(),
                    cooldown: book.cooldown.get(id).map_or(0, |t| t.saturating_sub(now)),
                    next_in: pause.max(limit_wait(log, now, &book.campaign.limits)),
                }
            })
            .collect(),
        doing: rt.doing.clone(),
        current: rt.current.as_ref().map(|c| c.1.clone()),
    }
}

pub fn notify<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit_to(PANEL_LABEL, "broadcast", view(app));
    // The rail button shows whether a broadcast is sending.
    let live = is_live(app);
    if engine(app).shown_live.swap(live, Ordering::Relaxed) != live {
        crate::notify_changed(app);
    }
}

/// A broadcast is sending (trial or full run).
pub fn is_live<R: Runtime>(app: &AppHandle<R>) -> bool {
    matches!(
        engine(app).book.lock().unwrap().campaign.phase,
        Phase::Trial | Phase::Running
    )
}

// ---------- commands' work ----------

fn editable<R: Runtime>(app: &AppHandle<R>, phase: Phase) -> Result<(), String> {
    if matches!(phase, Phase::Trial | Phase::Running) {
        Err("Сначала остановите рассылку.".into())
    } else if engine(app).rt.lock().unwrap().current.is_some() {
        Err("Дождитесь, пока закончится отправка текущего сообщения (до минуты).".into())
    } else {
        Ok(())
    }
}

pub fn import<R: Runtime>(app: &AppHandle<R>, text: &str) -> Result<Imported, String> {
    let info = {
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        let (new, info) = parse_list(text, &book.campaign.recipients, &book.done_phones);
        book.campaign.recipients.extend(new);
        save(app, &book);
        info
    };
    notify(app);
    Ok(info)
}

pub fn configure<R: Runtime>(
    app: &AppHandle<R>,
    text: &str,
    accounts: Vec<String>,
    limits: Limits,
) -> Result<usize, String> {
    let variants = split_variants(text);
    let n = variants.len();
    {
        let known: Vec<String> = app
            .state::<State>()
            .store
            .lock()
            .unwrap()
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        let c = &mut book.campaign;
        c.variants = variants;
        c.accounts = accounts.into_iter().filter(|a| known.contains(a)).collect();
        let mut seen = HashSet::new();
        c.accounts.retain(|a| seen.insert(a.clone()));
        c.limits = limits.clamp();
        save(app, &book);
    }
    notify(app);
    Ok(n)
}

/// Adds a photo or document picked by the user in the broadcast page.
pub fn attach_add<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    mime: &str,
    data: &[u8],
    variants: Vec<usize>,
) -> Result<Attachment, String> {
    let name = crate::guard::safe_file_name(name);
    let size = data.len() as u64;
    if size == 0 {
        return Err(format!("Файл «{name}» пустой."));
    }
    if size > MAX_FILE_BYTES {
        return Err(format!(
            "Файл «{name}» больше {} МБ.",
            MAX_FILE_BYTES / 1024 / 1024
        ));
    }
    let a = {
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        let c = &mut book.campaign;
        if c.attachments.len() >= MAX_ATTACHMENTS {
            return Err(format!("Не больше {MAX_ATTACHMENTS} вложений."));
        }
        let total: u64 = c.attachments.iter().map(|a| a.size).sum();
        if total + size > MAX_FILES_BYTES {
            return Err(format!(
                "Все вложения вместе — не больше {} МБ.",
                MAX_FILES_BYTES / 1024 / 1024
            ));
        }
        let a = Attachment {
            id: format!("{:016x}", rand_u64()),
            mime: mime_of(&name, mime),
            name,
            size,
            variants: clean_variants(variants),
            variant: None,
        };
        let path = file_path(app, &a.id).ok_or("bad id")?;
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("Не удалось сохранить файл: {e}"))?;
        }
        std::fs::write(&path, data).map_err(|e| format!("Не удалось сохранить файл: {e}"))?;
        c.attachments.push(a.clone());
        save(app, &book);
        a
    };
    notify(app);
    Ok(a)
}

pub fn attach_remove<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    {
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        book.campaign.attachments.retain(|a| a.id != id);
        save(app, &book);
    }
    if let Some(p) = file_path(app, id) {
        let _ = std::fs::remove_file(p);
    }
    notify(app);
    Ok(())
}

/// Valid variant indexes, sorted, each once.
pub fn clean_variants(mut v: Vec<usize>) -> Vec<usize> {
    v.retain(|x| *x < MAX_VARIANTS);
    v.sort_unstable();
    v.dedup();
    v
}

/// Which text variants the files go with (several files at once: a company's set of photos).
pub fn attach_variants<R: Runtime>(
    app: &AppHandle<R>,
    ids: &[String],
    variants: Vec<usize>,
) -> Result<(), String> {
    let variants = clean_variants(variants);
    {
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        for a in book.campaign.attachments.iter_mut() {
            if ids.contains(&a.id) {
                a.variants = variants.clone();
            }
        }
        save(app, &book);
    }
    notify(app);
    Ok(())
}

/// The bytes of an attachment, for its preview in the broadcast page.
pub fn attach_data<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<Vec<u8>, String> {
    let known = engine(app)
        .book
        .lock()
        .unwrap()
        .campaign
        .attachments
        .iter()
        .any(|a| a.id == id);
    let path = file_path(app, id)
        .filter(|_| known)
        .ok_or("Нет такого файла.")?;
    std::fs::read(path).map_err(|e| e.to_string())
}

pub fn clear_list<R: Runtime>(app: &AppHandle<R>, pending_only: bool) -> Result<(), String> {
    {
        let mut book = engine(app).book.lock().unwrap();
        editable(app, book.campaign.phase)?;
        if pending_only {
            book.campaign
                .recipients
                .retain(|r| r.status != RStatus::Pending);
        } else {
            // A new campaign: the text and accounts stay, the sent history stays.
            let c = &mut book.campaign;
            c.recipients.clear();
            c.phase = Phase::Draft;
            c.stop_reason.clear();
            c.created_at = now_secs();
        }
        save(app, &book);
    }
    notify(app);
    Ok(())
}

pub fn start<R: Runtime>(app: &AppHandle<R>, trial: bool) -> Result<(), String> {
    {
        let known: Vec<String> = app
            .state::<State>()
            .store
            .lock()
            .unwrap()
            .accounts
            .iter()
            .map(|a| a.id.clone())
            .collect();
        let mut book = engine(app).book.lock().unwrap();
        let c = &mut book.campaign;
        editable(app, c.phase)?;
        if c.variants.is_empty() {
            return Err("Напишите текст сообщения.".into());
        }
        if !c.accounts.iter().any(|a| known.contains(a)) {
            return Err("Выберите хотя бы один аккаунт для отправки.".into());
        }
        if !c.recipients.iter().any(|r| r.status == RStatus::Pending) {
            return Err("В очереди никого нет: загрузите список номеров.".into());
        }
        if let Some(a) = c
            .attachments
            .iter()
            .find(|a| !file_path(app, &a.id).is_some_and(|p| p.is_file()))
        {
            return Err(format!(
                "Файл «{}» пропал из папки приложения: удалите его из рассылки и прикрепите снова.",
                a.name
            ));
        }
        if let Some(a) = c
            .attachments
            .iter()
            .find(|a| a.variants.iter().any(|v| *v >= c.variants.len()))
        {
            return Err(format!(
                "«{}» прикреплён к варианту {}, а вариантов текста {}: выберите для него другие варианты.",
                a.name,
                a.variants.iter().max().unwrap_or(&0) + 1,
                c.variants.len()
            ));
        }
        for v in 0..c.variants.len() {
            let photos = photos_per_message(photo_pool(&c.attachments, v).len(), c.limits.photos);
            let docs = docs_for(&c.attachments, v).len();
            if photos + docs > MAX_PER_MESSAGE {
                return Err(format!(
                    "С вариантом {} уходит {} {} — больше {MAX_PER_MESSAGE} в одном сообщении: уменьшите число фото в сообщении или уберите документы.",
                    v + 1,
                    photos + docs,
                    if photos + docs < 5 { "файла" } else { "файлов" },
                ));
            }
        }
        if !trial && c.phase == Phase::Draft {
            return Err(
                "Сначала отправьте пробную партию и проверьте, как дошли сообщения.".into(),
            );
        }
        c.phase = if trial { Phase::Trial } else { Phase::Running };
        c.trial_left = if trial { c.limits.trial } else { 0 };
        c.stop_reason.clear();
        if c.created_at == 0 {
            c.created_at = now_secs();
        }
        save(app, &book);
    }
    {
        let mut rt = engine(app).rt.lock().unwrap();
        rt.off.clear();
        rt.errors.clear();
        rt.not_found_row = 0;
        rt.doing = "Запуск…".into();
    }
    notify(app);
    Ok(())
}

pub fn stop<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    {
        let mut book = engine(app).book.lock().unwrap();
        if matches!(book.campaign.phase, Phase::Trial | Phase::Running) {
            book.campaign.phase = Phase::Paused;
            book.campaign.stop_reason = reason.to_string();
            save(app, &book);
        }
    }
    release(app);
    notify(app);
}

/// Lets the accounts used by the broadcast fall asleep again.
fn release<R: Runtime>(app: &AppHandle<R>) {
    let ids: Vec<String> = {
        let mut rt = engine(app).rt.lock().unwrap();
        // The page in the middle of a send stays; the sender releases it when done.
        let busy = rt.current.as_ref().map(|c| c.0.clone());
        let ids: Vec<String> = rt
            .woken
            .keys()
            .filter(|id| Some(*id) != busy.as_ref())
            .cloned()
            .collect();
        for id in &ids {
            rt.woken.remove(id);
        }
        ids
    };
    if ids.is_empty() {
        return;
    }
    {
        let state = app.state::<State>();
        let mut live = state.live.lock().unwrap();
        for id in &ids {
            if let Some(l) = live.get_mut(id) {
                l.broadcast = false;
            }
        }
    }
    crate::reconcile(app);
}

/// Numbers Max did not find, one «+79991234567; Имя» per line (CRLF for Notepad): the lines
/// the Telegram broadcast (Hivogram «Рассылка по базе») takes as its list.
pub fn not_found_lines(recipients: &[Recipient]) -> String {
    let mut out = String::new();
    for r in recipients
        .iter()
        .filter(|r| matches!(r.status, RStatus::NotFound))
    {
        let name = r
            .name
            .split([';', '\r', '\n', '\t'])
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if name.is_empty() {
            out.push_str(&format!("{}\r\n", r.phone));
        } else {
            out.push_str(&format!("{}; {}\r\n", r.phone, name));
        }
    }
    out
}

/// «Нет в Max …txt» into Downloads\Hivo Max; returns its path.
pub fn not_found_txt<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let text = not_found_lines(&engine(app).book.lock().unwrap().campaign.recipients);
    if text.is_empty() {
        return Err("Нет номеров, которых не нашёл Max.".into());
    }
    let dir = crate::downloads_dir(app).ok_or("нет папки загрузок")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("Нет в Max {}.txt", stamp(now_secs())));
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(path)
}

/// CSV report into Downloads\Hivo Max; returns its path.
pub fn report<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = crate::downloads_dir(app).ok_or("нет папки загрузок")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let names: HashMap<String, String> = app
        .state::<State>()
        .store
        .lock()
        .unwrap()
        .accounts
        .iter()
        .map(|a| (a.id.clone(), a.name.clone()))
        .collect();
    let book = engine(app).book.lock().unwrap();
    let path = dir.join(format!("Рассылка {}.csv", stamp(now_secs())));
    let mut f = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let cell = |s: &str| format!("\"{}\"", csv_safe(s).replace('"', "\"\""));
    // BOM + «;» so Excel opens it in Russian Windows as is.
    let mut out =
        String::from("\u{feff}Телефон;Имя;Статус;Аккаунт;Время;Вариант;Фото;Примечание\r\n");
    for r in &book.campaign.recipients {
        let status = match r.status {
            RStatus::Pending => "в очереди",
            RStatus::Sent => "отправлено",
            RStatus::NotFound => "нет в Max / скрыт поиск по номеру",
            RStatus::Failed => "не отправлено",
            RStatus::Unknown => "не ясно, проверить вручную",
        };
        let acc = r
            .account
            .as_ref()
            .map(|a| names.get(a).cloned().unwrap_or_default())
            .unwrap_or_default();
        out.push_str(&format!(
            "{};{};{};{};{};{};{};{}\r\n",
            cell(&r.phone),
            cell(&r.name),
            cell(status),
            cell(&acc),
            cell(&r.at.map(stamp).unwrap_or_default()),
            r.variant.map(|v| (v + 1).to_string()).unwrap_or_default(),
            cell(&r.photos.join(", ")),
            cell(&r.note)
        ));
    }
    f.write_all(out.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Names and notes come from the imported list: a cell starting with = + - @ would be a formula
/// in Excel. Phone numbers are ours (+digits) and stay as they are.
fn csv_safe(s: &str) -> String {
    let digits_only = s
        .strip_prefix('+')
        .is_some_and(|d| d.chars().all(|c| c.is_ascii_digit()));
    if !digits_only && s.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{s}")
    } else {
        s.to_string()
    }
}

/// «2026-12-11 18-05» in UTC (no time zone database here).
fn stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}-{m:02}-{d:02} {:02}-{:02} UTC",
        rem / 3600,
        rem % 3600 / 60
    )
}

// ---------- the page side ----------

/// Called for every title of an account page; true = it was a broadcast result (not a title).
pub fn on_title<R: Runtime>(app: &AppHandle<R>, title: &str) -> bool {
    let Some(rest) = title.strip_prefix(TITLE_TAG) else {
        return false;
    };
    if let Some((nonce, json)) = rest.split_once(':') {
        engine(app)
            .results
            .lock()
            .unwrap()
            .insert(nonce.to_string(), json.to_string());
    }
    true
}

/// A file as the page script gets it: its pieces arrive separately (`part_scripts`).
#[derive(Serialize, Debug, PartialEq)]
struct PageFile {
    name: String,
    #[serde(rename = "type")]
    mime: String,
    parts: usize,
}

fn step_script(nonce: &str, phone: &str, text: &str, files: &[PageFile]) -> String {
    let total: usize = files.iter().map(|f| f.parts).sum();
    // Uploads to Max: a generous minute plus time for every piece.
    let upload_ms = 60_000 + total as u64 * 4_000;
    // The marks never reach the person: the page puts the plain text in and makes the marked
    // pieces bold / italic / struck through the way Max's own message field does.
    let (text, marks) = parse_marks(text);
    let job = serde_json::json!({
        "nonce": nonce, "phone": phone, "text": text, "marks": marks, "files": files, "uploadMs": upload_ms,
    });
    STEP_JS.replace("__JOB__", &job.to_string())
}

/// The step for the auto-reply (autoreply.rs): the text goes into the chat that is open now, as
/// typed (no **marks** parsing: an AI reply is plain text).
fn here_script(nonce: &str, text: &str) -> String {
    let job = serde_json::json!({
        "nonce": nonce, "here": true, "phone": "", "text": text, "marks": [], "files": [], "uploadMs": 60000,
    });
    STEP_JS.replace("__JOB__", &job.to_string())
}

/// What the page reported for an auto-reply send: `r` as in `outcome`, the notice text, and whether
/// the text showed up as our last message.
pub struct HereResult {
    pub r: String,
    pub text: String,
    pub appeared: bool,
}

/// Sends `text` into the chat open in the account's page (the auto-reply); blocks up to 40 s.
pub fn send_here<R: Runtime>(app: &AppHandle<R>, account: &str, text: &str) -> HereResult {
    #[derive(Deserialize, Default)]
    #[serde(default)]
    struct Here {
        r: String,
        text: String,
        appeared: bool,
    }
    let nonce = format!("{:016x}", rand_u64());
    let script = here_script(&nonce, text);
    let started = Instant::now();
    let res = loop {
        if let Some(json) = engine(app).results.lock().unwrap().remove(&nonce) {
            break serde_json::from_str::<Here>(&json).unwrap_or(Here {
                r: "error".into(),
                ..Default::default()
            });
        }
        if started.elapsed() > Duration::from_secs(40) {
            break Here {
                r: "timeout".into(),
                ..Default::default()
            };
        }
        match app.get_webview(&label_of(account)) {
            Some(w) => {
                let _ = w.eval(&script);
            }
            None => {
                break Here {
                    r: "no_page".into(),
                    ..Default::default()
                }
            }
        }
        std::thread::sleep(STEP_EVERY);
    };
    if let Some(w) = app.get_webview(&label_of(account)) {
        let _ = w.eval(CLEANUP_JS);
    }
    HereResult {
        r: res.r,
        text: res.text,
        appeared: res.appeared,
    }
}

/// Scripts that hand the files to the page, one base64 piece each.
fn part_scripts(nonce: &str, data: &[Vec<u8>]) -> (Vec<PageFile>, Vec<String>) {
    let mut scripts = Vec::new();
    let mut meta = Vec::new();
    for (i, bytes) in data.iter().enumerate() {
        let b64 = base64(bytes);
        let pieces: Vec<&str> = b64
            .as_bytes()
            .chunks(CHUNK)
            .map(|c| std::str::from_utf8(c).unwrap_or(""))
            .collect();
        for (j, p) in pieces.iter().enumerate() {
            scripts.push(format!(
                "(() => {{ const P = window.__hvbParts || (window.__hvbParts = {{}}); const f = P['{nonce}'] || (P['{nonce}'] = {{}}); f['{i}:{j}'] = '{p}'; }})();"
            ));
        }
        meta.push(PageFile {
            name: String::new(),
            mime: String::new(),
            parts: pieces.len(),
        });
    }
    (meta, scripts)
}

const CLEANUP_JS: &str = "(() => { const s = window.__hvb; if (s && document.title.startsWith('\\u2063HVB:')) document.title = s.oldTitle || ''; delete window.__hvb; delete window.__hvbParts; })();";

/// Sends one message through the account's page; blocks up to `JOB_TIMEOUT`.
fn run_job<R: Runtime>(
    app: &AppHandle<R>,
    account: &str,
    phone: &str,
    text: &str,
    attachments: &[Attachment],
) -> StepResult {
    let nonce = format!("{:016x}", rand_u64());
    let mut data = Vec::new();
    for a in attachments {
        match file_path(app, &a.id).and_then(|p| std::fs::read(p).ok()) {
            Some(d) => data.push(d),
            None => {
                return StepResult {
                    r: "attach_missing".into(),
                    text: a.name.clone(),
                    ..Default::default()
                }
            }
        }
    }
    let (mut files, parts) = part_scripts(&nonce, &data);
    drop(data);
    for (f, a) in files.iter_mut().zip(attachments) {
        f.name = a.name.clone();
        f.mime = a.mime.clone();
    }
    let script = step_script(&nonce, phone, text, &files);
    let timeout = JOB_TIMEOUT + Duration::from_secs(60 + parts.len() as u64 * 4);
    let started = Instant::now();
    if !parts.is_empty() {
        let Some(w) = app.get_webview(&label_of(account)) else {
            return StepResult {
                r: "no_page".into(),
                ..Default::default()
            };
        };
        for p in &parts {
            let _ = w.eval(p);
        }
    }
    drop(parts);
    let result = loop {
        if let Some(json) = engine(app).results.lock().unwrap().remove(&nonce) {
            break serde_json::from_str(&json).unwrap_or(StepResult {
                r: "error".into(),
                ..Default::default()
            });
        }
        if started.elapsed() > timeout {
            break StepResult {
                r: "timeout".into(),
                ..Default::default()
            };
        }
        if !running(app) && started.elapsed() < Duration::from_secs(2) {
            // Stopped before anything happened in the page.
            break StepResult {
                r: "cancelled".into(),
                ..Default::default()
            };
        }
        match app.get_webview(&label_of(account)) {
            Some(w) => {
                let _ = w.eval(&script);
            }
            None => {
                break StepResult {
                    r: "no_page".into(),
                    ..Default::default()
                }
            }
        }
        std::thread::sleep(STEP_EVERY);
    };
    if let Some(w) = app.get_webview(&label_of(account)) {
        let _ = w.eval(CLEANUP_JS);
    }
    result
}

fn running<R: Runtime>(app: &AppHandle<R>) -> bool {
    is_live(app)
}

fn set_doing<R: Runtime>(app: &AppHandle<R>, text: String) {
    let changed = {
        let mut rt = engine(app).rt.lock().unwrap();
        std::mem::replace(&mut rt.doing, text.clone()) != text
    };
    if changed {
        notify(app);
    }
}

/// Wakes the account page and keeps it loaded while the broadcast uses it.
/// Returns true once the page has had time to load.
fn hold_awake<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    crate::ensure_live(app, id, true);
    let asleep = {
        let state = app.state::<State>();
        let mut live = state.live.lock().unwrap();
        live.get_mut(id).is_none_or(|l| {
            l.broadcast = true;
            l.asleep
        })
    };
    let loaded = !asleep && app.get_webview(&label_of(id)).is_some();
    let mut rt = engine(app).rt.lock().unwrap();
    if !loaded {
        rt.woken.insert(id.to_string(), Instant::now());
        drop(rt);
        crate::reconcile(app);
        return false;
    }
    // Loaded before the broadcast needed it: no wait.
    let since = *rt
        .woken
        .entry(id.to_string())
        .or_insert_with(|| Instant::now() - WAKE_GRACE);
    since.elapsed() >= WAKE_GRACE
}

/// One turn of the sender: picks the next person and a free account, sends, records.
fn tick<R: Runtime>(app: &AppHandle<R>) {
    let e = engine(app);
    let known: Vec<String> = app
        .state::<State>()
        .store
        .lock()
        .unwrap()
        .accounts
        .iter()
        .map(|a| a.id.clone())
        .collect();
    let (idx, phone, name, variants, attachments, accounts, limits) = {
        let mut book = e.book.lock().unwrap();
        let c = &mut book.campaign;
        if !matches!(c.phase, Phase::Trial | Phase::Running) {
            return;
        }
        if c.phase == Phase::Trial && c.trial_left == 0 {
            c.phase = Phase::TrialDone;
            save(app, &book);
            drop(book);
            release(app);
            set_doing(app, String::new());
            return;
        }
        let Some(idx) = c
            .recipients
            .iter()
            .position(|r| r.status == RStatus::Pending)
        else {
            c.phase = Phase::Done;
            save(app, &book);
            drop(book);
            release(app);
            set_doing(app, String::new());
            return;
        };
        let r = &c.recipients[idx];
        (
            idx,
            r.phone.clone(),
            r.name.clone(),
            c.variants.clone(),
            c.attachments.clone(),
            c.accounts.clone(),
            c.limits.clone(),
        )
    };

    // A free account: in the campaign, not switched off, pause over, under the limits.
    // Among those, the one that sent least in the last day: the queue goes round the accounts.
    let now = now_secs();
    let inst = Instant::now();
    let shown = {
        let state = app.state::<State>();
        let open = !*state.panel_open.lock().unwrap();
        let active = state.store.lock().unwrap().active.clone();
        active.filter(|_| open)
    };
    let mut busy_shown = false;
    let (pick, soonest) = {
        let book = e.book.lock().unwrap();
        let rt = e.rt.lock().unwrap();
        let mut best: Option<(String, usize)> = None;
        let mut soonest: Option<u64> = None;
        for id in accounts.iter().filter(|a| known.contains(a)) {
            if rt.off.contains_key(id) {
                continue;
            }
            if Some(id) == shown.as_ref() {
                // The user works in this account right now: the sender would take over the
                // screen and could type into their chat.
                busy_shown = true;
                continue;
            }
            let rest = book.cooldown.get(id).map_or(0, |t| t.saturating_sub(now));
            let log = book.log.get(id).map(Vec::as_slice).unwrap_or(&[]);
            let pause = rt
                .next_at
                .get(id)
                .map(|t| t.saturating_duration_since(inst).as_secs())
                .unwrap_or(0);
            let wait = pause.max(limit_wait(log, now, &limits)).max(rest);
            if wait > 0 {
                soonest = Some(soonest.map_or(wait, |s: u64| s.min(wait)));
                continue;
            }
            let day = log.iter().filter(|t| **t + 86_400 > now).count();
            if best.as_ref().is_none_or(|b| day < b.1) {
                best = Some((id.clone(), day));
            }
        }
        (best.map(|b| b.0), soonest)
    };
    let Some(account) = pick else {
        if busy_shown && soonest.is_none() {
            set_doing(
                app,
                "Ждём: аккаунт для отправки сейчас открыт у вас. Переключитесь на другой аккаунт или в настройки.".into(),
            );
            return;
        }
        match soonest {
            Some(w) => set_doing(
                app,
                format!("Пауза: следующее сообщение через {}", human(w)),
            ),
            None => {
                let why = no_senders_reason(app, &accounts);
                stop(app, &why);
                set_doing(app, String::new());
            }
        }
        return;
    };

    if !hold_awake(app, &account) {
        set_doing(app, "Загружается аккаунт для отправки…".into());
        return;
    }
    // The auto-reply is answering in this account's page right now: wait for it.
    if !crate::page_claim(app, &account, "broadcast") {
        set_doing(
            app,
            "Ждём: в этом аккаунте сейчас отвечает автоответчик".into(),
        );
        return;
    }

    let (last, last_photos) = {
        let rt = e.rt.lock().unwrap();
        (rt.last_variant, rt.last_photos.clone())
    };
    let variant = pick_variant(variants.len(), last, rand_u64());
    let text = render(&variants[variant], &name);
    let files = pick_files(&attachments, variant, limits.photos, &last_photos, rand_u64);
    let photos: Vec<String> = files
        .iter()
        .filter(|a| a.is_media())
        .map(|a| a.name.clone())
        .collect();
    {
        let mut rt = e.rt.lock().unwrap();
        rt.last_variant = Some(variant);
        rt.last_photos = files
            .iter()
            .filter(|a| a.is_media())
            .map(|a| a.id.clone())
            .collect();
    }
    {
        // Marked before the page acts: if the app dies mid-send, this person is never written
        // to a second time (they show as «не ясно, проверить вручную»).
        let mut book = e.book.lock().unwrap();
        let r = &mut book.campaign.recipients[idx];
        r.status = RStatus::Unknown;
        r.account = Some(account.clone());
        r.at = Some(now_secs());
        r.variant = Some(variant);
        r.photos = photos.clone();
        r.note = "отправка была прервана".into();
        let phone = r.phone.clone();
        book.done_phones.insert(phone);
        save(app, &book);
    }
    {
        let mut rt = e.rt.lock().unwrap();
        rt.current = Some((account.clone(), phone.clone()));
        rt.doing = format!("Отправляется: {phone}");
    }
    notify(app);

    let res = run_job(app, &account, &phone, &text, &files);
    crate::page_release(app, &account);
    if res.r == "cancelled" {
        e.rt.lock().unwrap().current = None;
        let mut book = e.book.lock().unwrap();
        book.done_phones.remove(&phone);
        let Some(r) = book
            .campaign
            .recipients
            .iter_mut()
            .find(|r| r.phone == phone)
        else {
            return;
        };
        r.status = RStatus::Pending;
        r.account = None;
        r.at = None;
        r.variant = None;
        r.photos.clear();
        r.note.clear();
        save(app, &book);
        return;
    }
    let out = outcome(&res);
    let mut stop_reason: Option<String> = None;
    {
        let mut book = e.book.lock().unwrap();
        let mut guard = e.rt.lock().unwrap();
        let rt = &mut *guard;
        rt.current = None;
        let pause = pause_secs(&limits);
        rt.next_at
            .insert(account.clone(), Instant::now() + Duration::from_secs(pause));
        // Looked up again by number: the list may have changed while the page worked.
        let mut gone = Recipient {
            phone: phone.clone(),
            name: String::new(),
            status: RStatus::Pending,
            account: None,
            at: None,
            variant: None,
            photos: Vec::new(),
            note: String::new(),
        };
        let r = match book
            .campaign
            .recipients
            .iter_mut()
            .find(|r| r.phone == phone)
        {
            Some(r) => r,
            None => &mut gone,
        };
        r.account = Some(account.clone());
        r.at = Some(now_secs());
        r.variant = Some(variant);
        r.photos = photos;
        let mut counted = false;
        let mut book_cooldown = false;
        match &out {
            Outcome::Sent => {
                r.status = RStatus::Sent;
                r.note.clear();
                if res.fmt == "lost" {
                    r.note = "ушло без выделения: Max не принял жирный/курсив".into();
                }
                counted = true;
                rt.errors.insert(account.clone(), 0);
                rt.not_found_row = 0;
            }
            Outcome::NotFound => {
                r.status = RStatus::NotFound;
                r.note = "Max не нашёл номер (нет в Max или скрыт поиск по номеру)".into();
                rt.not_found_row += 1;
                if rt.not_found_row >= NOT_FOUND_STOP {
                    stop_reason = Some(format!(
                        "{NOT_FOUND_STOP} номеров подряд не нашлись в Max. Проверьте список: частые поиски несуществующих номеров Max считает подозрительными."
                    ));
                }
            }
            Outcome::Failed(why) => {
                r.status = RStatus::Failed;
                r.note = why.clone();
                let n = rt.errors.entry(account.clone()).or_insert(0);
                *n += 1;
                if *n >= limits.stop_errors {
                    rt.off.insert(
                        account.clone(),
                        format!("{} ошибки подряд, последняя: {why}", *n),
                    );
                }
            }
            Outcome::Unknown(why) => {
                r.status = RStatus::Unknown;
                r.note = why.clone();
                counted = true;
                let n = rt.errors.entry(account.clone()).or_insert(0);
                *n += 1;
                if *n >= limits.stop_errors {
                    rt.off
                        .insert(account.clone(), format!("ошибки подряд: {why}"));
                }
            }
            Outcome::Limited(why, after_send) => {
                if *after_send {
                    r.status = RStatus::Unknown;
                    counted = true;
                } else {
                    r.status = RStatus::Pending;
                    r.account = None;
                    r.at = None;
                    r.variant = None;
                    r.photos.clear();
                }
                r.note = why.clone();
                rt.off.insert(account.clone(), why.clone());
                book_cooldown = true;
                stop_reason = Some(format!(
                    "{why}. Рассылка остановлена, чтобы аккаунт не заблокировали. Сделайте перерыв хотя бы на сутки и уменьшите лимиты."
                ));
            }
            Outcome::AccountOff(why) => {
                r.status = RStatus::Pending;
                r.account = None;
                r.at = None;
                r.variant = None;
                r.photos.clear();
                r.note.clear();
                rt.off.insert(account.clone(), why.clone());
            }
        }
        if book_cooldown {
            book.cooldown
                .insert(account.clone(), now_secs() + COOLDOWN_SECS);
        }
        if !counted {
            // Nothing left the page: the number may be tried again in a later campaign.
            book.done_phones.remove(&phone);
        }
        if counted {
            let log = book.log.entry(account.clone()).or_default();
            log.push(now_secs());
            let cutoff = now_secs().saturating_sub(86_400);
            log.retain(|t| *t > cutoff);
            if book.campaign.phase == Phase::Trial {
                book.campaign.trial_left = book.campaign.trial_left.saturating_sub(1);
            }
        } else if book.campaign.phase == Phase::Trial
            && matches!(out, Outcome::NotFound | Outcome::Failed(_))
        {
            book.campaign.trial_left = book.campaign.trial_left.saturating_sub(1);
        }
        rt.doing = String::new();
        save(app, &book);
    }
    if let Some(why) = stop_reason {
        stop(app, &why);
    }
    if !running(app) {
        release(app);
    }
    notify(app);
}

/// Why no account can send, account by account, for the stop message.
fn no_senders_reason<R: Runtime>(app: &AppHandle<R>, accounts: &[String]) -> String {
    let names: Vec<(String, String)> = app
        .state::<State>()
        .store
        .lock()
        .unwrap()
        .accounts
        .iter()
        .map(|a| (a.id.clone(), a.name.clone()))
        .collect();
    let rt = engine(app).rt.lock().unwrap();
    let mut lines = Vec::new();
    for id in accounts {
        let Some((_, name)) = names.iter().find(|(i, _)| i == id) else {
            continue;
        };
        if let Some(why) = rt.off.get(id) {
            lines.push(format!("«{name}» — {why}"));
        }
    }
    if lines.is_empty() {
        return "Не осталось аккаунтов, которые могут отправлять: отмеченных аккаунтов больше нет в приложении. Отметьте аккаунт ниже.".into();
    }
    format!(
        "Не осталось аккаунтов, которые могут отправлять. {}. Исправьте и нажмите «Продолжить рассылку»: номера, которым не отправлено, остались в очереди.",
        lines.join("; ")
    )
}

fn human(secs: u64) -> String {
    if secs < 60 {
        format!("{secs} с")
    } else if secs < 3600 {
        format!("{} мин", secs.div_ceil(60))
    } else {
        match secs % 3600 / 60 {
            0 => format!("{} ч", secs / 3600),
            m => format!("{} ч {m} мин", secs / 3600),
        }
    }
}

/// The sender thread: one person at a time, forever.
pub fn spawn<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        tick(&app);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn not_found_lines_for_telegram() {
        let r = |phone: &str, name: &str, status: RStatus| Recipient {
            phone: phone.into(),
            name: name.into(),
            status,
            ..Default::default()
        };
        let list = [
            r("+79990001122", "Анна", RStatus::NotFound),
            r("+79990001123", "Пётр;\tИванов", RStatus::NotFound),
            r("+79990001124", "", RStatus::NotFound),
            r("+79990001125", "Олег", RStatus::Sent),
            r("+79990001126", " ; ", RStatus::NotFound),
        ];
        assert_eq!(
            super::not_found_lines(&list),
            "+79990001122; Анна\r\n+79990001123; Пётр Иванов\r\n+79990001124\r\n+79990001126\r\n"
        );
    }

    use super::*;

    #[test]
    fn phones() {
        assert_eq!(
            normalize_phone("8 (999) 123-45-67").as_deref(),
            Some("+79991234567")
        );
        assert_eq!(
            normalize_phone("+7 999 123 45 67").as_deref(),
            Some("+79991234567")
        );
        assert_eq!(
            normalize_phone("79991234567").as_deref(),
            Some("+79991234567")
        );
        assert_eq!(
            normalize_phone("9991234567").as_deref(),
            Some("+79991234567")
        );
        assert_eq!(
            normalize_phone("+375 29 123-45-67").as_deref(),
            Some("+375291234567")
        );
        assert_eq!(normalize_phone("12345"), None);
        assert_eq!(normalize_phone("Иван"), None);
    }

    #[test]
    fn list_dedupes_and_skips_sent() {
        let done: BTreeSet<String> = ["+79990000001".to_string()].into();
        let text = "телефон;имя\n+7 999 000-00-01;Пётр\n89990000002;Анна\n8 999 000 00 02, Анна\nИрина\t9990000003\n\n123\n";
        let (list, info) = parse_list(text, &[], &done);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].phone, "+79990000002");
        assert_eq!(list[0].name, "Анна");
        assert_eq!(list[1].name, "Ирина");
        assert_eq!(info.already_sent, 1);
        assert_eq!(info.duplicates, 1);
        assert_eq!(info.invalid, vec!["123".to_string()]);
        let (again, info) = parse_list("89990000002", &list, &done);
        assert!(again.is_empty());
        assert_eq!(info.duplicates, 1);
    }

    #[test]
    fn variants_and_names() {
        let v = split_variants(
            "Привет, {имя}!\nСтрока 2\n---\n{имя|Здравствуйте}, мы переехали\n----\n\n",
        );
        assert_eq!(v.len(), 2);
        assert_eq!(v[0], "Привет, {имя}!\nСтрока 2");
        assert_eq!(render(&v[0], "Анна"), "Привет, Анна!\nСтрока 2");
        assert_eq!(render(&v[0], ""), "Привет!\nСтрока 2");
        assert_eq!(render(&v[1], ""), "Здравствуйте, мы переехали");
        assert_eq!(render("{Name}: {other} {", "Ян"), "Ян: {other} {");
    }

    #[test]
    fn limits() {
        let l = Limits {
            per_hour: 2,
            per_day: 3,
            ..Default::default()
        };
        let now = 100_000;
        assert_eq!(limit_wait(&[], now, &l), 0);
        assert_eq!(limit_wait(&[now - 100], now, &l), 0);
        assert_eq!(limit_wait(&[now - 100, now - 50], now, &l), 3500);
        assert_eq!(
            limit_wait(&[now - 7000, now - 5000, now - 4000], now, &l),
            86_400 - 7000
        );
        let c = Limits {
            pause_min_s: 1,
            pause_max_s: 2,
            per_hour: 500,
            per_day: 0,
            ..Default::default()
        }
        .clamp();
        assert_eq!(
            (c.pause_min_s, c.pause_max_s, c.per_hour, c.per_day),
            (30, 40, 30, 1)
        );
        for _ in 0..50 {
            let p = pause_secs(&Limits::default());
            assert!((2100..=3600).contains(&p));
        }
    }

    #[test]
    fn variants_random_without_repeat() {
        assert_eq!(pick_variant(1, Some(0), 7), 0);
        let mut seen = [0u32; 3];
        let mut last = None;
        for i in 0..3000u64 {
            let v = pick_variant(3, last, rand_u64() ^ i);
            assert!(v < 3);
            assert_ne!(Some(v), last);
            seen[v] += 1;
            last = Some(v);
        }
        assert!(seen.iter().all(|c| *c > 800), "{seen:?}");
        assert_eq!(pick_variant(3, Some(9), 4), 1);
    }

    #[test]
    fn outcomes() {
        let r = |r: &str, phase: &str| StepResult {
            r: r.into(),
            text: "Слишком много сообщений".into(),
            phase: phase.into(),
            ..Default::default()
        };
        assert_eq!(outcome(&r("ok", "settle")), Outcome::Sent);
        assert!(matches!(
            outcome(&r("limited", "chat")),
            Outcome::Limited(_, false)
        ));
        assert!(matches!(
            outcome(&r("limited_after_send", "sent")),
            Outcome::Limited(_, true)
        ));
        assert!(matches!(outcome(&r("weird", "sent")), Outcome::Unknown(_)));
        assert!(matches!(outcome(&r("weird", "chat")), Outcome::Failed(_)));
        assert!(matches!(
            outcome(&r("logged_out", "start")),
            Outcome::AccountOff(_)
        ));
    }

    fn m(offset: usize, length: usize, kind: &'static str) -> Mark {
        Mark {
            offset,
            length,
            kind,
        }
    }

    #[test]
    fn marks_become_formats() {
        assert_eq!(
            parse_marks("Привет, **Анна**!"),
            ("Привет, Анна!".into(), vec![m(8, 4, "b")])
        );
        assert_eq!(
            parse_marks("__курсив__ и ~~старое~~"),
            ("курсив и старое".into(), vec![m(0, 6, "i"), m(9, 6, "s")])
        );
        // Nested.
        assert_eq!(
            parse_marks("a **b __c__ d** e"),
            ("a b c d e".into(), vec![m(2, 5, "b"), m(4, 1, "i")])
        );
        // Left as written.
        for t in [
            "2*3*4",
            "file_name_x",
            "**",
            "** a",
            "**  **",
            "a ** b",
            "~~~~",
            "**не\nзакрыто**",
            "* один *",
            "https://x.ru/a__b",
            "`код` [ссылка] ||спойлер||",
        ] {
            assert_eq!(parse_marks(t), (t.to_string(), vec![]), "{t}");
        }
        // Several lines: each mark on its own line.
        assert_eq!(
            parse_marks("**раз**\n**два**"),
            ("раз\nдва".into(), vec![m(0, 3, "b"), m(4, 3, "b")])
        );
        // Offsets in UTF-16 code units: an emoji before the mark counts twice.
        assert_eq!(
            parse_marks("😀 **жирный**"),
            ("😀 жирный".into(), vec![m(3, 6, "b")])
        );
        assert_eq!(parse_marks("**😀**"), ("😀".into(), vec![m(0, 2, "b")]));
        // A name goes inside the marks; a missing one takes the marks with it.
        assert_eq!(
            parse_marks(&render("Здравствуйте, **{имя}**!", "Анна")),
            ("Здравствуйте, Анна!".into(), vec![m(14, 4, "b")])
        );
        assert_eq!(render("Здравствуйте, **{имя}**!", ""), "Здравствуйте!");
        assert_eq!(render("**{имя|Друг}**, привет", ""), "**Друг**, привет");
    }

    #[test]
    fn script_gets_plain_text_and_marks() {
        let s = step_script("abc", "+79990000001", "Привет, **Анна**!", &[]);
        assert!(s.contains(r#""text":"Привет, Анна!""#));
        assert!(
            s.contains(r#""marks":[{"kind":"b","length":4,"offset":8}]"#)
                || s.contains(r#""marks":[{"offset":8,"length":4,"kind":"b"}]"#),
            "{}",
            &s[..400]
        );
    }

    #[test]
    fn here_script_types_plain_text() {
        let s = here_script("n1", "Цена **300** ₽");
        assert!(s.contains(r#""here":true"#));
        assert!(s.contains("Цена **300** ₽"), "an AI reply goes as it is");
        assert!(s.contains(r#""marks":[]"#));
    }

    #[test]
    fn script_embeds_job_safely() {
        let s = step_script(
            "abc",
            "+79990000001",
            "Текст с `кавычками` и </script> и \"\n",
            &[],
        );
        assert!(s.contains(r#""nonce":"abc""#));
        assert!(!s.contains("__JOB__"));
        assert_eq!(stamp(0), "1970-01-01 00-00 UTC");
        assert_eq!(csv_safe("=HYPERLINK(1)"), "'=HYPERLINK(1)");
        assert_eq!(csv_safe("+79990001122"), "+79990001122");
        assert_eq!(csv_safe("Анна"), "Анна");
        assert_eq!(stamp(1_781_193_600), "2026-06-11 16-00 UTC");
    }

    #[test]
    fn attachments() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(&[0xff, 0xfe, 0x00, 0x10]), "//4AEA==");
        assert_eq!(mime_of("Фото.JPG", ""), "image/jpeg");
        assert_eq!(
            mime_of("price.pdf", "application/octet-stream"),
            "application/pdf"
        );
        assert_eq!(mime_of("x.bin", "image/png"), "image/png");
        let a = |v: Option<usize>, mime: &str| Attachment {
            id: "1".into(),
            name: "a".into(),
            mime: mime.into(),
            size: 1,
            variants: v.into_iter().collect(),
            variant: None,
        };
        let all = vec![a(None, "x"), a(Some(1), "y"), a(Some(0), "z")];
        let mimes = |v| {
            docs_for(&all, v)
                .into_iter()
                .map(|x| x.mime.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(mimes(0), ["x", "z"]);
        assert_eq!(mimes(1), ["x", "y"]);
        assert_eq!(mimes(2), ["x"]);
    }

    #[test]
    fn photos_from_the_variants_own_set() {
        let f = |id: &str, v: Option<usize>, mime: &str| Attachment {
            id: id.into(),
            name: id.into(),
            mime: mime.into(),
            size: 1,
            variants: v.into_iter().collect(),
            variant: None,
        };
        let all = vec![
            f("s1", None, "image/jpeg"),
            f("s2", None, "image/png"),
            f("a1", Some(0), "image/jpeg"),
            f("a2", Some(0), "video/mp4"),
            f("a3", Some(0), "image/webp"),
            f("b1", Some(1), "image/jpeg"),
            f("doc", None, "application/pdf"),
            f("docA", Some(0), "application/pdf"),
        ];
        let ids = |v: Vec<Attachment>| v.into_iter().map(|a| a.id).collect::<Vec<_>>();
        // Own set only, never the shared photos or another variant's.
        for i in 0..50u64 {
            let mut r = i;
            let got = ids(pick_files(&all, 0, 1, &[], || {
                r = r.wrapping_mul(6364136223846793005).wrapping_add(1);
                r >> 7
            }));
            assert_eq!(got.len(), 3, "{got:?}");
            assert!(["a1", "a2", "a3"].contains(&got[0].as_str()));
            assert_eq!(&got[1..], ["doc", "docA"]);
        }
        // No own photos: the shared ones.
        let got = ids(pick_files(&all, 2, 1, &[], || 0));
        assert!(["s1", "s2"].contains(&got[0].as_str()));
        assert_eq!(got.len(), 2);
        assert_eq!(ids(pick_files(&all, 1, 5, &[], || 3)), ["b1", "doc"]);
        // 0 = the whole set.
        let mut whole = ids(pick_files(&all, 0, 0, &[], || 1));
        whole.truncate(3);
        whole.sort();
        assert_eq!(whole, ["a1", "a2", "a3"]);
        // The previous message's photos are left out while there are others.
        for k in 0..20u64 {
            let got = ids(pick_files(&all, 0, 2, &["a1".into(), "a2".into()], || k));
            assert!(got.contains(&"a3".to_string()), "{got:?}");
        }
        // One set for several variants (a company's texts), and old saved files.
        let mut co = f("c1", None, "image/jpeg");
        co.variants = vec![0, 1];
        let both = vec![co, f("d1", Some(2), "image/jpeg")];
        assert_eq!(ids(pick_files(&both, 1, 1, &[], || 0)), ["c1"]);
        assert_eq!(ids(pick_files(&both, 2, 1, &[], || 0)), ["d1"]);
        let old: Attachment = serde_json::from_str(
            r#"{"id":"x","name":"x","mime":"image/png","size":1,"variant":2}"#,
        )
        .unwrap();
        assert_eq!((old.variant, old.variants.len()), (Some(2), 0));
        assert!(!serde_json::to_string(&old).unwrap().contains("\"variant\""));
        assert_eq!(clean_variants(vec![3, 1, 3, 99]), [1, 3]);
        assert_eq!(photos_per_message(3, 0), 3);
        assert_eq!(photos_per_message(30, 0), MAX_PER_MESSAGE);
        assert_eq!(photos_per_message(3, 5), 3);
    }

    #[test]
    fn files_go_to_the_page_in_pieces() {
        let big = vec![7u8; CHUNK * 3 / 4 * 2 + 5];
        let (meta, scripts) = part_scripts("n1", &[b"hi".to_vec(), big]);
        assert_eq!(meta.iter().map(|m| m.parts).collect::<Vec<_>>(), [1, 3]);
        assert_eq!(scripts.len(), 4);
        assert!(scripts[0].contains("f['0:0'] = 'aGk='"));
        assert!(scripts[3].contains("f['1:2']"));
        assert!(scripts.iter().all(|s| s.contains("P['n1']")));
        let s = step_script("n1", "+7", "t", &meta);
        assert!(s.contains(r#""files":[{"name":"","parts":1,"type":""}"#));
        assert!(s.contains(r#""uploadMs":76000"#));
    }
}
