//! Автоответ в нерабочее время: from «с» till «до» (19:00–09:00 by default, Kyiv time), when a
//! person writes to an account in a private chat and the manager is not at Hivo Max, a ready text
//! the user wrote goes to that chat once per night. No AI and no key: the same watcher and send
//! step as the AI auto-reply (autoreply.rs drives it, this file holds the settings and the rules).
//!
//! «Менеджер не в сети» = Hivo Max has not been the window in front with someone at the keyboard or
//! the mouse for `away_min` minutes (minimised, another program in front, or nobody touched the
//! computer). `away_min` = 0: answer in these hours always.
//!
//! It works only while Hivo Max runs on the computer: the app reads the chats in its own Max pages,
//! there is no server.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::ai::ChatMsg;
use crate::autoreply::{hash, operator_wrote, parse_hm, recent_by_clock, ChatRec};

pub const DEFAULT_TEXT: &str =
    "Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}.";
/// The choices of «менеджер не в сети», minutes (0 = always in these hours).
pub const AWAY: [u32; 6] = [0, 5, 10, 15, 30, 60];
pub const TEXT_MAX: usize = 1000;
/// Only a message this recent by the page's clock gets the reply: unread ones from the day were
/// there before the evening and are the manager's to answer.
pub const FRESH_MIN: u32 = 60;
/// Someone touched the keyboard or the mouse this recently: the person is at the computer.
#[cfg(windows)]
pub const INPUT_MS: u32 = 60_000;

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Zone {
    /// Europe/Kyiv: UTC+2, summer UTC+3 (EU rules).
    #[default]
    Kyiv,
    /// Europe/Moscow: UTC+3 all year.
    Moscow,
}

impl Zone {
    /// Minutes east of UTC at `utc` (unix seconds).
    pub fn offset_min(self, utc: u64) -> i64 {
        match self {
            Zone::Moscow => 180,
            Zone::Kyiv if eu_summer(utc) => 180,
            Zone::Kyiv => 120,
        }
    }
}

/// Days since 1970-01-01 of a date (proleptic Gregorian; H. Hinnant's algorithm).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn year_of_days(z: i64) -> i64 {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    yoe + era * 400 + i64::from(m <= 2)
}

/// The last Sunday of month `m` (3 or 10), in days since 1970.
fn last_sunday(y: i64, m: u32) -> i64 {
    let last = days_from_civil(y, m + 1, 1) - 1;
    last - (last + 4).rem_euclid(7)
}

/// EU summer time: from the last Sunday of March 01:00 UTC to the last Sunday of October 01:00 UTC.
pub fn eu_summer(utc: u64) -> bool {
    let t = utc as i64;
    let y = year_of_days(t.div_euclid(86_400));
    let start = last_sunday(y, 3) * 86_400 + 3600;
    let end = last_sunday(y, 10) * 86_400 + 3600;
    (start..end).contains(&t)
}

/// Minutes since 1970 on the zone's clock.
pub fn local_min(zone: Zone, utc: u64) -> i64 {
    (utc as i64).div_euclid(60) + zone.offset_min(utc)
}

/// Inside the window from `from` till `to` (minutes since midnight; `from` = `to` = all day):
/// Some(the day number on which this night began), the key of «once per night».
pub fn window_key(from: u32, to: u32, local: i64) -> Option<i64> {
    let m = local.rem_euclid(1440) as u32;
    let inside = match from.cmp(&to) {
        std::cmp::Ordering::Equal => true,
        std::cmp::Ordering::Less => m >= from && m < to,
        std::cmp::Ordering::Greater => m >= from || m < to,
    };
    inside.then(|| (local - from as i64).div_euclid(1440))
}

/// The hours «с» and «до» as minutes since midnight; None = a value that is no time.
pub fn hours(from: &str, to: &str) -> Option<(u32, u32)> {
    Some((parse_hm(from)?, parse_hm(to)?))
}

/// «Тихие часы» as they are kept: «9:5» becomes «09:05», a value that is no time the usual one.
pub fn clean_hours(from: &str, to: &str) -> (String, String) {
    (
        hm(parse_hm(from).unwrap_or(22 * 60)),
        hm(parse_hm(to).unwrap_or(8 * 60)),
    )
}

/// Minutes since midnight on the computer's own clock.
#[cfg(windows)]
pub fn clock_min() -> i64 {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(p: *mut [u16; 8]);
    }
    // SYSTEMTIME: year, month, day of week, day, hour, minute, second, millisecond
    let mut t = [0u16; 8];
    // SAFETY: a valid out pointer to the 16 bytes of a SYSTEMTIME.
    unsafe { GetLocalTime(&mut t) };
    i64::from(t[4]) * 60 + i64::from(t[5])
}

/// Only Windows is released; elsewhere (tests) the clock is UTC.
#[cfg(not(windows))]
pub fn clock_min() -> i64 {
    let s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    s.map_or(0, |d| (d.as_secs() / 60 % 1440) as i64)
}

fn hm(m: u32) -> String {
    format!("{:02}:{:02}", m / 60, m % 60)
}

fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    /// «19:00»
    pub from: String,
    /// «09:00»
    pub to: String,
    pub zone: Zone,
    /// The manager counts as away after this many minutes (0 = always in these hours).
    pub away_min: u32,
    pub text: String,
    /// Accounts it answers in.
    pub accounts: BTreeSet<String>,
    /// Account → its own text instead of `text`.
    pub texts: BTreeMap<String, String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            enabled: false,
            from: "19:00".into(),
            to: "09:00".into(),
            zone: Zone::Kyiv,
            away_min: 10,
            text: DEFAULT_TEXT.into(),
            accounts: BTreeSet::new(),
            texts: BTreeMap::new(),
        }
    }
}

impl Config {
    /// Checks and trims what the settings page sent.
    pub fn clean(mut self) -> Result<Self, String> {
        let from = parse_hm(&self.from).ok_or("Время «с» — в виде 19:00")?;
        let to = parse_hm(&self.to).ok_or("Время «до» — в виде 09:00")?;
        self.from = hm(from);
        self.to = hm(to);
        self.text = cut(&self.text, TEXT_MAX);
        if self.text.is_empty() {
            self.text = DEFAULT_TEXT.into();
        }
        if !AWAY.contains(&self.away_min) {
            self.away_min = 10;
        }
        self.texts = self
            .texts
            .into_iter()
            .map(|(k, v)| (k, cut(&v, TEXT_MAX)))
            .filter(|(_, v)| !v.is_empty())
            .collect();
        Ok(self)
    }

    fn minutes(&self) -> (u32, u32) {
        (
            parse_hm(&self.from).unwrap_or(19 * 60),
            parse_hm(&self.to).unwrap_or(9 * 60),
        )
    }

    /// Some(the night's key) if `utc` falls in the window.
    pub fn key_at(&self, utc: u64) -> Option<i64> {
        let (from, to) = self.minutes();
        window_key(from, to, local_min(self.zone, utc))
    }

    /// The text for this account, {с} and {до} filled in.
    pub fn text_for(&self, account: &str) -> String {
        self.texts
            .get(account)
            .unwrap_or(&self.text)
            .replace("{с}", &self.from)
            .replace("{до}", &self.to)
    }
}

#[derive(Debug, PartialEq)]
pub enum Decision {
    Reply,
    /// Not a private chat: remembered, never opened again.
    Group,
    /// The manager wrote in this chat by hand lately: they are there, quiet for an hour.
    OperatorPause,
    Skip(&'static str),
    /// Not answered, and this message counts as dealt with (the chat is not opened again for it).
    Done(&'static str),
}

pub struct Ctx<'a> {
    pub rec: Option<&'a ChatRec>,
    pub kind: &'a str,
    pub msgs: &'a [ChatMsg],
    pub now: u64,
    /// The page's clock, minutes since midnight.
    pub clock: Option<u32>,
    /// This night's key (window_key).
    pub night: i64,
}

/// Whether the ready text goes to this chat now.
pub fn decide(c: &Ctx) -> Decision {
    if c.kind != "private" {
        return Decision::Group;
    }
    if let Some(r) = c.rec {
        if r.group {
            return Decision::Group;
        }
        if r.stopped.is_some() {
            return Decision::Skip("в этом чате ответы отключены");
        }
        if r.paused_until > c.now {
            return Decision::Skip("чат на паузе");
        }
    }
    let Some(last_in) = c.msgs.iter().rev().find(|m| !m.out) else {
        return Decision::Skip("собеседник ничего не писал");
    };
    if operator_wrote(c.rec, c.msgs, c.clock) {
        return Decision::OperatorPause;
    }
    if c.msgs.last().is_some_and(|m| m.out) {
        return Decision::Skip("последнее сообщение уже ваше");
    }
    if c.rec.is_some_and(|r| r.night == Some(c.night)) {
        return Decision::Done("этой ночью уже отвечали");
    }
    if c.rec.is_some_and(|r| r.last_in == hash(&last_in.text)) {
        return Decision::Skip("на это сообщение уже ответили");
    }
    // a time the page shows: only a fresh message; «вчера», a date: old
    let t = last_in.t.trim();
    if !t.is_empty() && !recent_by_clock(t, c.clock, FRESH_MIN) {
        return Decision::Done("сообщение пришло раньше, днём");
    }
    Decision::Reply
}

/// The app's window is in front and not minimised. `hwnd` = the main window's handle.
#[cfg(windows)]
pub fn in_front(hwnd: isize) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetAncestor(h: isize, flags: u32) -> isize;
        fn IsIconic(h: isize) -> i32;
    }
    const GA_ROOT: u32 = 2;
    // SAFETY: plain Win32 calls; a stale handle only makes them fail.
    unsafe {
        if hwnd == 0 || IsIconic(hwnd) != 0 {
            return false;
        }
        let fg = GetForegroundWindow();
        fg != 0 && GetAncestor(fg, GA_ROOT) == hwnd
    }
}

/// Someone works in Hivo Max right now: its window is in front, not minimised, and the keyboard or
/// the mouse was used in the last minute. `hwnd` = the main window's handle.
#[cfg(windows)]
pub fn present_now(hwnd: isize) -> bool {
    #[repr(C)]
    struct LastInput {
        size: u32,
        time: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetLastInputInfo(p: *mut LastInput) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount() -> u32;
    }
    if !in_front(hwnd) {
        return false;
    }
    // SAFETY: plain Win32 calls with a valid out pointer.
    unsafe {
        let mut li = LastInput { size: 8, time: 0 };
        if GetLastInputInfo(&mut li) == 0 {
            return true;
        }
        GetTickCount().wrapping_sub(li.time) < INPUT_MS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(y: i64, mo: u32, d: u32, h: u64, mi: u64) -> u64 {
        days_from_civil(y, mo, d) as u64 * 86_400 + h * 3600 + mi * 60
    }

    #[test]
    fn kyiv_time_follows_summer_time() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(year_of_days(days_from_civil(2026, 12, 31)), 2026);
        assert_eq!(year_of_days(days_from_civil(2027, 1, 1)), 2027);
        // 2026: summer time from 29 March 01:00 UTC to 25 October 01:00 UTC
        assert!(!eu_summer(utc(2026, 3, 29, 0, 59)));
        assert!(eu_summer(utc(2026, 3, 29, 1, 0)));
        assert!(eu_summer(utc(2026, 10, 25, 0, 59)));
        assert!(!eu_summer(utc(2026, 10, 25, 1, 0)));
        assert_eq!(Zone::Kyiv.offset_min(utc(2026, 12, 17, 12, 0)), 120);
        assert_eq!(Zone::Kyiv.offset_min(utc(2026, 7, 1, 12, 0)), 180);
        assert_eq!(Zone::Moscow.offset_min(utc(2026, 12, 17, 12, 0)), 180);
        // 17:00 UTC in December = 19:00 in Kyiv
        assert_eq!(
            local_min(Zone::Kyiv, utc(2026, 12, 17, 17, 0)).rem_euclid(1440),
            19 * 60
        );
    }

    #[test]
    fn quiet_hours_are_kept_as_times() {
        assert_eq!(clean_hours("9:05", "x"), ("09:05".into(), "08:00".into()));
        assert_eq!(hours("22:00", "08:00"), Some((1320, 480)));
        assert_eq!(hours("25:00", "08:00"), None);
        assert!((0..1440).contains(&clock_min()));
    }

    #[test]
    fn the_window_and_its_night() {
        let c = Config::default(); // 19:00–09:00 Kyiv
        let day = days_from_civil(2026, 12, 17);
        // December, Kyiv = UTC+2
        assert_eq!(c.key_at(utc(2026, 12, 17, 16, 59)), None); // 18:59
        assert_eq!(c.key_at(utc(2026, 12, 17, 17, 0)), Some(day)); // 19:00
        assert_eq!(c.key_at(utc(2026, 12, 17, 22, 30)), Some(day)); // 00:30 next day: same night
        assert_eq!(c.key_at(utc(2026, 12, 18, 6, 59)), Some(day)); // 08:59
        assert_eq!(c.key_at(utc(2026, 12, 18, 7, 0)), None); // 09:00
        assert_eq!(c.key_at(utc(2026, 12, 18, 17, 0)), Some(day + 1)); // the next evening
                                                                       // a window inside one day, and all day
        assert_eq!(window_key(13 * 60, 14 * 60, 13 * 60 + 5), Some(0));
        assert_eq!(window_key(13 * 60, 14 * 60, 14 * 60), None);
        assert_eq!(window_key(600, 600, 1440 + 300), Some(0));
        assert_eq!(window_key(600, 600, 1440 + 600), Some(1));
    }

    #[test]
    fn settings_are_checked() {
        let c = Config {
            from: "7:5".into(),
            to: " 21:30 ".into(),
            text: "  ".into(),
            away_min: 7,
            texts: [("a".into(), " свой ".into()), ("b".into(), "  ".into())].into(),
            ..Config::default()
        }
        .clean()
        .unwrap();
        assert_eq!((c.from.as_str(), c.to.as_str()), ("07:05", "21:30"));
        assert_eq!(c.text, DEFAULT_TEXT);
        assert_eq!(c.away_min, 10);
        assert_eq!(c.texts.len(), 1);
        assert_eq!(c.text_for("a"), "свой");
        assert!(c.text_for("x").ends_with("после 21:30."));
        assert!(Config {
            from: "25:00".into(),
            ..Config::default()
        }
        .clean()
        .is_err());
    }

    fn m(out: bool, text: &str, t: &str) -> ChatMsg {
        ChatMsg {
            out,
            text: text.into(),
            t: t.into(),
        }
    }

    #[test]
    fn answers_once_per_night_only_fresh_messages() {
        let night = 20_000;
        let clock = Some(19 * 60 + 40);
        let msgs = vec![m(false, "Добрый вечер, есть доставка?", "19:35")];
        let ctx = |rec: Option<&ChatRec>, msgs: &[ChatMsg], kind: &str| {
            decide(&Ctx {
                rec,
                kind,
                msgs,
                now: 1000,
                clock,
                night,
            }) == Decision::Reply
        };
        assert!(ctx(None, &msgs, "private"));
        assert!(!ctx(None, &msgs, "group"));
        // already answered this night (a new message the same night: still once)
        let done = ChatRec {
            night: Some(night),
            ..Default::default()
        };
        let more = vec![
            m(false, "Добрый вечер, есть доставка?", "19:35"),
            m(false, "Алло?", "19:39"),
        ];
        assert!(!ctx(Some(&done), &more, "private"));
        // the next night: again
        let yesterday = ChatRec {
            night: Some(night - 1),
            seen_at: 1,
            ..Default::default()
        };
        assert!(ctx(Some(&yesterday), &more, "private"));
        // a message from the day, still unread in the evening: not ours
        assert!(!ctx(None, &[m(false, "Счёт пришёл?", "15:10")], "private"));
        assert!(!ctx(None, &[m(false, "Счёт пришёл?", "вчера")], "private"));
        // the manager answered by hand ten minutes ago: they are here
        let hand = [
            m(false, "Здравствуйте", "19:20"),
            m(true, "Добрый вечер! Сейчас посмотрю", "19:30"),
            m(false, "Спасибо", "19:38"),
        ];
        assert_eq!(
            decide(&Ctx {
                rec: None,
                kind: "private",
                msgs: &hand,
                now: 1000,
                clock,
                night
            }),
            Decision::OperatorPause
        );
        // switched off in this chat
        let off = ChatRec {
            stopped: Some("остановлено вами".into()),
            ..Default::default()
        };
        assert!(!ctx(Some(&off), &msgs, "private"));
    }
}
