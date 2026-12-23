//! «Входящие» (from Hivogram): one list of the chats that need an answer in every loaded account —
//! unread chats and chats marked «Срочно» / «Открыт» / «В работе» / «Ждёт клиента» or with a label (labels.js).
//!
//! There is no API: every few seconds the account pages are asked through `webview.eval` for
//! `window.__hvInboxScan()` (labels.js, Max's own chat data) and answer through the page title
//! (`TITLE_TAG`, put back at once). A sleeping account is not loaded and so is not in the list; the
//! list says so. Pages that a broadcast, the AI bot or the auto-repeat drive at the moment are left
//! alone until they are done. A click opens the account and the chat (`window.__hvOpenChat`).

use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::{label_of, now_secs, Lk, State, PANEL_LABEL};

pub const TITLE_TAG: &str = "\u{2063}HVI:";
/// How often a loaded page is asked: often while the list is on screen, rarely otherwise (the
/// rail's counter).
const EVERY_SHOWN: Duration = Duration::from_secs(4);
const EVERY_HIDDEN: Duration = Duration::from_secs(30);
/// up to 60 chats that wait and 60 more for «Все чаты»
const ROWS_MAX: usize = 120;

const SCAN_JS: &str = r#"(() => { if (!window.__hvInboxScan) return; const t = document.title; if (t.startsWith('\u2063')) return; let r; try { r = window.__hvInboxScan(); } catch (e) { return; } const text = '\u2063HVI:' + Date.now() + ':' + JSON.stringify(r); if (window.__hvSay && window.__hvSay(text)) return; document.title = text; setTimeout(() => { if (document.title.startsWith('\u2063HVI:')) document.title = t; }, 30); })();"#;

#[derive(Clone, Serialize, Deserialize, Default, Debug, PartialEq)]
pub struct Label {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: String,
}

/// One chat as a page reports it.
#[derive(Clone, Serialize, Deserialize, Default, Debug, PartialEq)]
pub struct Row {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub last: String,
    #[serde(default)]
    pub t: u64,
    #[serde(default)]
    pub status: String,
    /// the status's name, colour and place in the order
    #[serde(default)]
    pub sn: String,
    #[serde(default)]
    pub sc: String,
    #[serde(default)]
    pub si: u8,
    #[serde(default)]
    pub labels: Vec<Label>,
    #[serde(default)]
    pub note: bool,
    /// the note's first line, shown in the row
    #[serde(default)]
    pub nt: String,
    /// the reminder's time (ms), 0 = none
    #[serde(default)]
    pub rem: u64,
    /// waits for an answer (unread, or marked): in «Входящие»; false = only in «Все чаты».
    /// A page from before «Все чаты» sends only waiting chats.
    #[serde(default = "yes")]
    pub w: bool,
    /// put off for an hour («Отложить на 1 ч»)
    #[serde(default)]
    pub z: bool,
}

/// A chat the user acts on in the list.
#[derive(Clone, Serialize, Deserialize, Default, Debug)]
pub struct Chat {
    pub key: String,
    #[serde(default)]
    pub name: String,
}

fn yes() -> bool {
    true
}

#[derive(Default)]
pub struct Engine {
    /// account → (when, its rows)
    rows: Mutex<HashMap<String, (u64, Vec<Row>)>>,
    asked: Mutex<HashMap<String, Instant>>,
}

fn engine<R: Runtime>(app: &AppHandle<R>) -> &Engine {
    &app.state::<State>().inner().inbox
}

// ---------- pure rules (tested below) ----------

/// The user names the statuses, so an id is any short word that comes with a name; a page from before
/// that sends only these four ids (labels.js).
const FIRST_STATUSES: &[&str] = &["urgent", "new", "work", "wait", "done"];
fn status_ok(id: &str, name: &str) -> bool {
    FIRST_STATUSES.contains(&id)
        || (!name.is_empty()
            && id.len() <= 16
            && id
                .chars()
                .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit()))
}
const COLOR_OK: fn(&str) -> bool =
    |c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit());

/// What the list may ask of a page; the act goes into a script, so a status id is a short plain word.
fn act_ok(what: &str) -> bool {
    match what.strip_prefix("status:") {
        Some(id) => {
            id.len() <= 16
                && id
                    .chars()
                    .all(|x| x.is_ascii_lowercase() || x.is_ascii_digit())
        }
        None => ["read", "later", "back"].contains(&what),
    }
}

/// A page's answer, cleaned: whatever a page says, the list gets short text and known values.
pub fn parse(json: &str) -> Option<Vec<Row>> {
    let rows: Vec<Row> = serde_json::from_str(json).ok()?;
    Some(
        rows.into_iter()
            .filter(|r| !r.key.is_empty() && r.key.len() <= 200)
            .take(ROWS_MAX)
            .map(|r| Row {
                key: r.key,
                name: r.name.chars().take(80).collect(),
                unread: r.unread.min(9999),
                last: r.last.chars().take(120).collect(),
                t: r.t,
                status: if status_ok(&r.status, &r.sn) {
                    r.status
                } else {
                    String::new()
                },
                sn: r.sn.chars().take(24).collect(),
                sc: if COLOR_OK(&r.sc) { r.sc } else { String::new() },
                si: r.si,
                labels: r
                    .labels
                    .into_iter()
                    .take(6)
                    .map(|l| Label {
                        name: l.name.chars().take(24).collect(),
                        color: if COLOR_OK(&l.color) {
                            l.color
                        } else {
                            "#546e7a".into()
                        },
                    })
                    .collect(),
                note: r.note,
                nt: r.nt.chars().take(80).collect(),
                rem: r.rem,
                w: r.w,
                z: r.z,
            })
            .collect(),
    )
}

/// All rows, newest first, each with its account.
pub fn merge(by_account: &[(String, Vec<Row>)]) -> Vec<(String, Row)> {
    let mut all: Vec<(String, Row)> = by_account
        .iter()
        .flat_map(|(id, rows)| rows.iter().map(move |r| (id.clone(), r.clone())))
        .collect();
    all.sort_by(|a, b| b.1.t.cmp(&a.1.t).then_with(|| a.1.name.cmp(&b.1.name)));
    all
}

// ---------- for main.rs ----------

/// Called for every title of an account page; true = it was an inbox answer (not a title).
pub fn on_title<R: Runtime>(app: &AppHandle<R>, id: &str, title: &str) -> bool {
    let Some(rest) = title.strip_prefix(TITLE_TAG) else {
        return false;
    };
    if let Some(rows) = rest.split_once(':').and_then(|(_, json)| parse(json)) {
        let changed = {
            let mut all = engine(app).rows.lk();
            let same = all.get(id).is_some_and(|(_, r)| *r == rows);
            all.insert(id.to_string(), (now_secs(), rows));
            !same
        };
        if changed {
            notify(app);
        }
    }
    true
}

/// The rail's number: unread chats in the list.
/// The account was removed: its chats leave «Входящие».
pub fn forget<R: Runtime>(app: &AppHandle<R>, id: &str) {
    engine(app).rows.lk().remove(id);
    engine(app).asked.lk().remove(id);
}

pub fn unread_chats<R: Runtime>(app: &AppHandle<R>) -> u32 {
    let groups = app.state::<State>().store.lk().groups.clone();
    engine(app)
        .rows
        .lk()
        .iter()
        .filter(|(id, _)| groups.shows(id))
        .flat_map(|(_, (_, r))| r.iter())
        .filter(|r| r.unread > 0)
        .count() as u32
}

fn notify<R: Runtime>(app: &AppHandle<R>) {
    if *app.state::<State>().panel_inbox.lk() {
        let _ = app.emit_to(PANEL_LABEL, "inbox", view(app));
    }
    crate::notify_changed(app);
}

#[derive(Clone, Serialize)]
pub struct AccountView {
    id: String,
    name: String,
    color: String,
    /// loaded and answering; false = asleep (not in the list)
    on: bool,
}

#[derive(Clone, Serialize)]
pub struct RowView {
    account: String,
    #[serde(flatten)]
    row: Row,
}

#[derive(Clone, Serialize)]
pub struct View {
    accounts: Vec<AccountView>,
    rows: Vec<RowView>,
    /// the user's own statuses, None = those of a new install (ui/inbox.js knows them)
    statuses: Option<serde_json::Value>,
}

pub fn view<R: Runtime>(app: &AppHandle<R>) -> View {
    let state = app.state::<State>();
    let accounts: Vec<(String, String, String)> = {
        let store = state.store.lk();
        store
            .accounts
            .iter()
            .filter(|a| store.groups.shows(&a.id))
            .map(|a| (a.id.clone(), a.name.clone(), a.color.clone()))
            .collect()
    };
    let loaded = |id: &str| {
        state.live.lk().get(id).is_some_and(|l| !l.asleep)
            && app.get_webview(&label_of(id)).is_some()
    };
    let rows = engine(app).rows.lk().clone();
    let by: Vec<(String, Vec<Row>)> = accounts
        .iter()
        .filter(|(id, ..)| loaded(id))
        .filter_map(|(id, ..)| rows.get(id).map(|(_, r)| (id.clone(), r.clone())))
        .collect();
    let statuses = crate::newest_statuses(&state.store.lk().meta).map(|(list, _)| list);
    View {
        accounts: accounts
            .iter()
            .map(|(id, name, color)| AccountView {
                id: id.clone(),
                name: name.clone(),
                color: color.clone(),
                on: loaded(id),
            })
            .collect(),
        rows: merge(&by)
            .into_iter()
            .map(|(account, row)| RowView { account, row })
            .collect(),
        statuses,
    }
}

/// A click on a row: show the account, then open the chat in it once its page can.
pub fn go<R: Runtime>(app: &AppHandle<R>, id: &str, key: &str) -> Result<(), String> {
    let known = app
        .state::<State>()
        .store
        .lk()
        .accounts
        .iter()
        .any(|a| a.id == id);
    if !known {
        return Err("нет такого аккаунта".into());
    }
    crate::select(app, id);
    let script = format!(
        "window.__hvOpenChat && window.__hvOpenChat({})",
        serde_json::to_string(key).unwrap_or_else(|_| "''".into())
    );
    let app = app.clone();
    let id = id.to_string();
    std::thread::spawn(move || {
        // the page may be waking up: a few tries (opening an open chat again changes nothing)
        for wait in [150, 800, 2500] {
            std::thread::sleep(Duration::from_millis(wait));
            if let Some(w) = app.get_webview(&label_of(&id)) {
                let _ = w.eval(&script);
            }
        }
    });
    Ok(())
}

/// «Прочитано» / «Отложить на 1 ч» / «Вернуть» / a status («status:<id>», empty = none) for chats of one account (labels.js, __hvChatsAct).
pub fn act<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    chats: &[Chat],
    what: &str,
) -> Result<(), String> {
    if !act_ok(what) {
        return Err("неизвестное действие".into());
    }
    let state = app.state::<State>();
    if what == "read" && state.page_jobs.lk().contains_key(id) {
        return Err("Аккаунт сейчас занят рассылкой или автоответом, попробуйте чуть позже".into());
    }
    let asleep = state.live.lk().get(id).is_none_or(|l| l.asleep);
    let page = app.get_webview(&label_of(id)).filter(|_| !asleep);
    let Some(page) = page else {
        return Err("Аккаунт спит: откройте его".into());
    };
    let list = serde_json::to_string(&chats.iter().take(ROWS_MAX).collect::<Vec<_>>())
        .map_err(|e| e.to_string())?;
    page.eval(format!(
        "window.__hvChatsAct && window.__hvChatsAct({list}, '{what}')"
    ))
    .map_err(|e| e.to_string())?;
    // the list shows it in a moment, not at the next round
    engine(app).asked.lk().remove(id);
    Ok(())
}

pub fn spawn<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let shown = *app.state::<State>().panel_inbox.lk();
        let every = if shown { EVERY_SHOWN } else { EVERY_HIDDEN };
        let ids: Vec<String> = {
            let state = app.state::<State>();
            let accounts: Vec<String> = state
                .store
                .lk()
                .accounts
                .iter()
                .map(|a| a.id.clone())
                .collect();
            let live = state.live.lk();
            let jobs = state.page_jobs.lk();
            accounts
                .into_iter()
                .filter(|id| live.get(id).is_some_and(|l| !l.asleep) && !jobs.contains_key(id))
                .collect()
        };
        let busy: Vec<String> = app
            .state::<State>()
            .page_jobs
            .lk()
            .keys()
            .cloned()
            .collect();
        // a page that went to sleep leaves the list
        let gone = {
            let mut rows = engine(&app).rows.lk();
            let before = rows.len();
            rows.retain(|id, _| ids.contains(id) || busy.contains(id));
            rows.len() != before
        };
        if gone {
            notify(&app);
        }
        for id in ids {
            let due = engine(&app)
                .asked
                .lk()
                .get(&id)
                .is_none_or(|t| t.elapsed() >= every);
            if !due {
                continue;
            }
            engine(&app).asked.lk().insert(id.clone(), Instant::now());
            if let Some(w) = app.get_webview(&label_of(&id)) {
                let _ = w.eval(SCAN_JS);
            }
        }
    });
}

/// The list is opened: ask the pages now rather than in up to 30 s.
pub fn hurry<R: Runtime>(app: &AppHandle<R>) {
    engine(app).asked.lk().clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_acts_go_into_the_page() {
        for ok in [
            "read",
            "later",
            "back",
            "status:",
            "status:new",
            "status:s1abc",
        ] {
            assert!(act_ok(ok), "{ok}");
        }
        for bad in ["", "status", "status:a'b", "status:Новый", "status:a)", "x"] {
            assert!(!act_ok(bad), "{bad}");
        }
        assert!(!act_ok("status:aaaaaaaaaaaaaaaaa"));
    }

    #[test]
    fn parse_cleans_a_page_answer() {
        let json = r##"[{"key":"1@c.us","name":"Ирина","unread":2,"last":"Здравствуйте","t":5,"status":"work","labels":[{"name":"VIP","color":"#e53935"},{"name":"x","color":"red;background:url(x)"}],"note":true},
            {"key":"","name":"no key"},{"key":"2@c.us","status":"hack","unread":99999}]"##;
        let rows = parse(json).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].status, "work");
        // the user's own status: a short id, its name and colour cleaned
        let own = parse(r##"[{"key":"1","name":"x","unread":0,"last":"","t":1,"status":"sab12","sn":"Думает","sc":"#112233","si":2,"labels":[],"note":false},{"key":"2","name":"y","unread":0,"last":"","t":1,"status":"<b>","sc":"red","labels":[],"note":false}]"##).unwrap();
        assert_eq!(
            (
                own[0].status.as_str(),
                own[0].sn.as_str(),
                own[0].sc.as_str(),
                own[0].si
            ),
            ("sab12", "Думает", "#112233", 2)
        );
        assert_eq!((own[1].status.as_str(), own[1].sc.as_str()), ("", ""));
        assert_eq!(rows[0].labels[1].color, "#546e7a");
        assert_eq!(rows[1].status, "");
        assert_eq!(rows[1].unread, 9999);
        assert!(parse("not json").is_none());
        assert!(rows[0].w, "a page without «w» sends only waiting chats");
        assert!(!parse(r#"[{"key":"k","w":false}]"#).unwrap()[0].w);
        assert!(
            parse(r#"[{"key":"k","w":false,"z":true}]"#).unwrap()[0].z,
            "a chat put off for an hour"
        );
    }

    #[test]
    fn merge_puts_newest_first() {
        let r = |k: &str, t| Row {
            key: k.into(),
            name: k.into(),
            t,
            ..Default::default()
        };
        let all = merge(&[
            ("a".into(), vec![r("x", 1), r("y", 9)]),
            ("b".into(), vec![r("z", 5)]),
        ]);
        let keys: Vec<_> = all.iter().map(|(a, r)| format!("{a}:{}", r.key)).collect();
        assert_eq!(keys, ["a:y", "b:z", "a:x"]);
    }
}
