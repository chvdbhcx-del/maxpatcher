//! Напоминания по чату, as in Hivogram and Hivo Space: a chat's reminder (labels.js keeps it in the
//! chat's record: `remind: {at, text}`) becomes a Windows notification at its time, once. The page
//! reports its records after every change (the `meta` copy main.rs keeps), so a reminder fires even
//! when its account sleeps.

use std::collections::BTreeMap;

use serde_json::Value;

/// A reminder that is due.
#[derive(Debug, PartialEq)]
pub struct Due {
    /// "<account>|<chat key>|<at>": shown once
    pub key: String,
    pub account: String,
    pub chat: String,
    pub text: String,
}

/// Reminders due at `now_ms` that were not shown yet. A reminder older than a week (the app was closed)
/// is not shown any more.
pub fn due(meta: &BTreeMap<String, Value>, told: &BTreeMap<String, u64>, now_ms: u64) -> Vec<Due> {
    const STALE_MS: u64 = 7 * 24 * 3600 * 1000;
    let mut out = Vec::new();
    for (account, m) in meta {
        let Some(chats) = m.get("chats").and_then(Value::as_object) else {
            continue;
        };
        for (key, r) in chats {
            let Some(at) = r.pointer("/remind/at").and_then(Value::as_f64) else {
                continue;
            };
            let at = at.max(0.0) as u64;
            if at > now_ms || now_ms - at > STALE_MS {
                continue;
            }
            let k = format!("{account}|{key}|{at}");
            if told.contains_key(&k) {
                continue;
            }
            let s = |v: Option<&Value>| {
                v.and_then(Value::as_str)
                    .unwrap_or_default()
                    .chars()
                    .take(300)
                    .collect::<String>()
            };
            out.push(Due {
                key: k,
                account: account.clone(),
                chat: s(r.get("name")),
                text: s(r.pointer("/remind/text")),
            });
        }
    }
    out
}

/// Keeps only the shown marks of the last week.
pub fn prune(told: &mut BTreeMap<String, u64>, now_ms: u64) {
    told.retain(|_, t| now_ms.saturating_sub(*t) < 8 * 24 * 3600 * 1000);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn due_once_and_not_stale() {
        let mut meta = BTreeMap::new();
        meta.insert(
            "a".to_string(),
            json!({"chats": {
                "1@c.us": {"name": "Ирина", "remind": {"at": 1000, "text": "Перезвонить"}},
                "2@c.us": {"name": "Олег", "remind": {"at": 5000}},
                "3@c.us": {"name": "Без", "status": "new"}
            }}),
        );
        let mut told = BTreeMap::new();
        let d = due(&meta, &told, 2000);
        assert_eq!(d.len(), 1);
        assert_eq!(
            (d[0].chat.as_str(), d[0].text.as_str()),
            ("Ирина", "Перезвонить")
        );
        told.insert(d[0].key.clone(), 2000);
        assert_eq!(
            due(&meta, &told, 6000).len(),
            1,
            "Олег now, Ирина already shown"
        );
        assert!(
            due(&meta, &told, 1000 + 8 * 24 * 3600 * 1000).is_empty(),
            "stale after a week"
        );
        prune(&mut told, 2000 + 9 * 24 * 3600 * 1000);
        assert!(told.is_empty());
    }
}
