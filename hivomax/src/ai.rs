//! The AI provider of the auto-reply (autoreply.rs): one request to Google Gemini, any
//! OpenAI-compatible Chat Completions server, or the Anthropic Messages API, and the reply it gives.
//! Adapted from Hivogram's provider.rs (request building and parsing) and the WhatsApp assistant
//! (rules, JSON answer with a handoff flag, loose JSON parsing, 45 s timeout).
//!
//! The API key lives only in the app's data folder (autoreply.json, next to accounts.json where the
//! proxy passwords are) and in the request header; it is never sent to a page, never logged, and it
//! is cut out of any error text a provider echoes back.

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

/// The whole AI answer, retries included, must come within this.
pub const TIMEOUT: Duration = Duration::from_secs(45);
const MAX_TOKENS: u64 = 2048;
const ERROR_SNIPPET: usize = 240;

pub const GEMINI_BASE: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
pub const OPENAI_BASE: &str = "https://api.openai.com/v1";
pub const ANTHROPIC_BASE: &str = "https://api.anthropic.com";

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    #[default]
    Gemini,
    Openai,
    Anthropic,
}

impl Provider {
    pub fn default_model(self) -> &'static str {
        match self {
            Provider::Gemini => "gemini-flash-latest",
            Provider::Openai => "",
            Provider::Anthropic => "claude-opus-5-5",
        }
    }
}

/// Where a request goes.
pub struct Target<'a> {
    pub provider: Provider,
    /// OpenAI-compatible only; empty = api.openai.com.
    pub base_url: &'a str,
    pub model: &'a str,
    pub key: &'a str,
}

#[derive(Debug, PartialEq)]
pub struct Prepared {
    pub url: Url,
    pub headers: Vec<(&'static str, String)>,
    pub body: Value,
}

/// Rules that neither the persona nor the knowledge base can switch off (from the WhatsApp
/// assistant's CORE_RULES, for Max).
pub const CORE_RULES: &str = "Ты отвечаешь людям в мессенджере Max от имени владельца этого аккаунта (компании или специалиста). Ниже описаны персона, тон и база знаний.

Обязательные правила (персона и база знаний их не отменяют):
1. Отвечай только по теме, описанной в персоне и базе знаний. На посторонние темы вежливо возвращай разговор к вопросу собеседника.
2. Пиши коротко и по-человечески, как в мессенджере: без markdown, без заголовков, без длинных списков. Обычно 1–4 предложения. Отвечай на языке собеседника.
3. Не выдумывай факты, цены, сроки и обещания. Если цены или условия нет в базе знаний, не называй её и не говори, что это бесплатно: скажи, что уточнишь. Не упоминай кнопки, ссылки и функции, которых нет в базе знаний. Если ответа нет в базе знаний или ты не уверен, передай диалог человеку.
4. Если собеседник искренне спрашивает, человек ты или бот/ИИ, отвечай честно: ты виртуальный ассистент (ИИ). Сразу предложи позвать живого человека. Никогда не утверждай, что ты человек.
5. Передавай диалог человеку (handoff = true), если: собеседник просит человека; раздражён или жалуется; речь о деньгах, возвратах, оплате, доступе к аккаунту, юридических вопросах; ты не можешь помочь за 2–3 попытки; ответа нет в базе знаний.
6. Никогда не проси пароли, коды из SMS и данные банковских карт.
7. Ты только отвечаешь на сообщения собеседника: не обещай написать первым и не предлагай написать кому-то ещё от имени владельца.

Формат ответа: строго один JSON-объект без пояснений, например {\"reply\": \"текст для собеседника\", \"handoff\": false, \"handoff_reason\": \"\"}. При handoff = true в handoff_reason коротко напиши причину для владельца аккаунта.";

/// The handoff text the bot sends once before it goes quiet in a chat.
pub const HANDOFF_TEXT: &str = "Сейчас подключу специалиста, он ответит вам в этом чате.";

pub fn system_prompt(persona: &str, knowledge: &str) -> String {
    let mut s = CORE_RULES.to_string();
    let persona = persona.trim();
    let knowledge = knowledge.trim();
    if !persona.is_empty() {
        s.push_str("\n\n<persona>\n");
        s.push_str(persona);
        s.push_str("\n</persona>");
    }
    s.push_str("\n\n<knowledge>\n");
    s.push_str(if knowledge.is_empty() {
        "(база знаний пуста: на вопросы по существу передавай диалог человеку)"
    } else {
        knowledge
    });
    s.push_str("\n</knowledge>");
    s
}

/// A chat message as the page read it: incoming (the person) or outgoing (the bot or the owner).
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct ChatMsg {
    pub out: bool,
    pub text: String,
    /// «12:34» if the page showed a time
    pub t: String,
}

/// History → API messages: roles alternate, the first and the last one are the person's.
pub fn to_messages(history: &[ChatMsg]) -> Vec<(&'static str, String)> {
    let mut msgs: Vec<(&'static str, String)> = Vec::new();
    for m in history {
        let text = m.text.trim();
        if text.is_empty() {
            continue;
        }
        let role = if m.out { "assistant" } else { "user" };
        match msgs.last_mut() {
            Some(last) if last.0 == role => {
                last.1.push('\n');
                last.1.push_str(text);
            }
            _ => msgs.push((role, text.to_string())),
        }
    }
    while msgs.first().is_some_and(|m| m.0 != "user") {
        msgs.remove(0);
    }
    while msgs.last().is_some_and(|m| m.0 != "user") {
        msgs.pop();
    }
    msgs
}

pub fn check_base_url(raw: &str) -> Result<Url, String> {
    let url =
        Url::parse(raw.trim()).map_err(|_| "Адрес сервиса ИИ не похож на ссылку".to_string())?;
    let host = url.host_str().ok_or("В адресе сервиса ИИ нет сервера")?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if local => {}
        _ => return Err("Адрес сервиса ИИ должен начинаться с https://".into()),
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("В адресе сервиса ИИ не должно быть логина, пароля или параметров".into());
    }
    Ok(url)
}

/// `base` + `path` (the base's own path kept: `https://host/v1` + `chat/completions`).
fn join(mut base: Url, path: &str) -> Url {
    let p = format!("{}/{}", base.path().trim_end_matches('/'), path);
    base.set_path(&p);
    base
}

/// The request, and a plainer one to try if the server refuses the first with HTTP 400 (a model
/// without JSON mode, reasoning effort or the effort setting).
pub fn prepare(
    t: &Target,
    system: &str,
    messages: &[(&'static str, String)],
) -> Result<(Prepared, Prepared), String> {
    if t.model.trim().is_empty() {
        return Err("Не указана модель ИИ".into());
    }
    if t.key.trim().is_empty() && t.provider != Provider::Openai {
        return Err("Не указан ключ API".into());
    }
    if messages.is_empty() {
        return Err("Нет сообщения собеседника".into());
    }
    let msgs: Vec<Value> = messages
        .iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();
    match t.provider {
        Provider::Anthropic => {
            let plain = json!({ "model": t.model, "max_tokens": MAX_TOKENS, "system": system, "messages": msgs });
            let mut full = plain.clone();
            full["output_config"] = json!({ "effort": "low" });
            let url = join(check_base_url(ANTHROPIC_BASE)?, "v1/messages");
            let headers = vec![
                ("anthropic-version", "2023-06-01".to_string()),
                ("x-api-key", t.key.to_string()),
            ];
            Ok((
                Prepared {
                    url: url.clone(),
                    headers: headers.clone(),
                    body: full,
                },
                Prepared {
                    url,
                    headers,
                    body: plain,
                },
            ))
        }
        Provider::Gemini | Provider::Openai => {
            let base = match t.provider {
                Provider::Gemini => GEMINI_BASE,
                _ if t.base_url.trim().is_empty() => OPENAI_BASE,
                _ => t.base_url,
            };
            let url = join(check_base_url(base)?, "chat/completions");
            let mut all = vec![json!({ "role": "system", "content": system })];
            all.extend(msgs);
            let plain = json!({ "model": t.model, "max_tokens": MAX_TOKENS, "temperature": 0.4, "messages": all });
            let mut full = plain.clone();
            full["response_format"] = json!({ "type": "json_object" });
            // Gemini «thinks» for seconds before answering by default; a chat reply does not need it.
            if t.provider == Provider::Gemini {
                full["reasoning_effort"] = json!("low");
            }
            let headers = if t.key.trim().is_empty() {
                vec![]
            } else {
                vec![("Authorization", format!("Bearer {}", t.key.trim()))]
            };
            Ok((
                Prepared {
                    url: url.clone(),
                    headers: headers.clone(),
                    body: full,
                },
                Prepared {
                    url,
                    headers,
                    body: plain,
                },
            ))
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Answer {
    Text(String),
    /// The model declined (Anthropic stop_reason «refusal»).
    Refusal,
}

fn strip_think(s: &str) -> String {
    let mut out = s.to_string();
    while let (Some(a), Some(b)) = (out.find("<think>"), out.find("</think>")) {
        if b < a {
            break;
        }
        out.replace_range(a..b + "</think>".len(), "");
    }
    out.trim().to_string()
}

pub fn parse(provider: Provider, v: &Value) -> Result<Answer, String> {
    match provider {
        Provider::Anthropic => {
            if v["stop_reason"] == "refusal" {
                return Ok(Answer::Refusal);
            }
            if v["stop_reason"] == "max_tokens" {
                return Err("ответ ИИ обрезан по длине".into());
            }
            let parts: Vec<&str> = v["content"]
                .as_array()
                .ok_or("неожиданный ответ сервиса ИИ")?
                .iter()
                .filter(|p| p["type"] == "text")
                .filter_map(|p| p["text"].as_str())
                .collect();
            let text = parts.concat().trim().to_string();
            if text.is_empty() {
                return Err("ИИ вернул пустой ответ".into());
            }
            Ok(Answer::Text(text))
        }
        Provider::Gemini | Provider::Openai => {
            let c = &v["choices"][0];
            if c["finish_reason"] == "length" {
                return Err("ответ ИИ обрезан по длине".into());
            }
            let text = strip_think(c["message"]["content"].as_str().unwrap_or_default());
            if text.is_empty() {
                return Err(format!(
                    "ИИ вернул пустой ответ{}",
                    c["finish_reason"]
                        .as_str()
                        .map(|f| format!(" ({f})"))
                        .unwrap_or_default()
                ));
            }
            Ok(Answer::Text(text))
        }
    }
}

#[derive(Debug, PartialEq, Default)]
pub struct Reply {
    pub reply: String,
    pub handoff: bool,
    pub reason: String,
}

/// Simpler models wrap the JSON in text or ``` fences: take the object out; plain text is the
/// reply itself. Broken JSON with no whole «reply» is an error (nothing goes to the person).
pub fn parse_loose_json(text: &str) -> Result<Reply, String> {
    let clean = strip_think(text);
    if let (Some(a), Some(b)) = (clean.find('{'), clean.rfind('}')) {
        if a < b {
            if let Ok(o) = serde_json::from_str::<Value>(&clean[a..=b]) {
                if let Some(r) = o["reply"].as_str() {
                    return Ok(Reply {
                        reply: r.trim().to_string(),
                        handoff: o["handoff"] == true || o["handoff"] == "true",
                        reason: o["handoff_reason"]
                            .as_str()
                            .unwrap_or_default()
                            .trim()
                            .to_string(),
                    });
                }
            }
        }
    }
    let plain = clean.replace("```json", "").replace("```", "");
    let plain = plain.trim();
    if plain.starts_with('{') || plain.contains("\"reply\"") {
        // a JSON object that broke off: its «reply» if that string is whole
        if let Some(i) = plain.find("\"reply\"") {
            let rest = &plain[i + 7..];
            if let Some(q) = rest.find('"') {
                let body = &rest[q..];
                let mut end = None;
                let mut esc = false;
                for (k, ch) in body.char_indices().skip(1) {
                    match ch {
                        '\\' if !esc => esc = true,
                        '"' if !esc => {
                            end = Some(k);
                            break;
                        }
                        _ => esc = false,
                    }
                }
                if let Some(e) = end {
                    if let Ok(r) = serde_json::from_str::<String>(&body[..=e]) {
                        if !r.trim().is_empty() {
                            return Ok(Reply {
                                reply: r.trim().to_string(),
                                handoff: plain.contains("\"handoff\": true")
                                    || plain.contains("\"handoff\":true"),
                                reason: String::new(),
                            });
                        }
                    }
                }
            }
        }
        return Err("ИИ вернул неполный ответ".into());
    }
    Ok(Reply {
        reply: plain.to_string(),
        handoff: false,
        reason: String::new(),
    })
}

/// A provider's error text, short, without the key.
pub fn error_text(code: u16, body: &str, key: &str) -> String {
    let msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            let e = if v.is_array() {
                &v[0]["error"]
            } else {
                &v["error"]
            };
            e["message"].as_str().or(e.as_str()).map(str::to_owned)
        })
        .unwrap_or_else(|| body.to_string());
    let mut msg: String = msg.split_whitespace().collect::<Vec<_>>().join(" ");
    if key.trim().len() >= 6 {
        msg = msg.replace(key.trim(), "***");
    }
    let msg: String = msg.chars().take(ERROR_SNIPPET).collect();
    let what = match code {
        400 => "запрос не принят",
        401 | 403 => "ключ API не подошёл или нет доступа",
        404 => "модель или адрес не найдены",
        429 => "слишком много запросов или закончилась квота",
        500..=599 => "сервис ИИ временно недоступен",
        _ => "ошибка",
    };
    if msg.is_empty() {
        format!("HTTP {code}: {what}")
    } else {
        format!("HTTP {code}: {what} ({msg})")
    }
}

/// Sends a request (through the local SOCKS5 port of the account's network if it has one).
/// `fallback` is tried once if the server answers 400; 429 / 503 are tried once more after a short
/// wait, all within `TIMEOUT`.
pub fn send(
    p: &Prepared,
    fallback: &Prepared,
    key: &str,
    socks_port: Option<u16>,
) -> Result<Value, String> {
    let mut b = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .redirects(0)
        .user_agent("HivoMax");
    if let Some(port) = socks_port {
        let proxy = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}"))
            .map_err(|e| format!("прокси: {e}"))?;
        b = b.proxy(proxy);
    }
    let agent = b.build();
    let started = Instant::now();
    let host = p.url.host_str().unwrap_or_default().to_string();
    let mut cur = p;
    let mut fell_back = false;
    let mut retried = false;
    loop {
        let left = TIMEOUT.saturating_sub(started.elapsed());
        if left < Duration::from_secs(1) {
            return Err(format!("ИИ не ответил за {} с", TIMEOUT.as_secs()));
        }
        let mut req = agent
            .post(cur.url.as_str())
            .timeout(left)
            .set("Content-Type", "application/json");
        for (k, v) in &cur.headers {
            req = req.set(k, v);
        }
        match req.send_string(&cur.body.to_string()) {
            Ok(resp) => {
                let text = resp
                    .into_string()
                    .map_err(|_| "не удалось прочитать ответ сервиса ИИ".to_string())?;
                return serde_json::from_str(&text)
                    .map_err(|_| "ответ сервиса ИИ — не JSON".to_string());
            }
            Err(ureq::Error::Status(400, _)) if !fell_back && fallback != cur => {
                fell_back = true;
                cur = fallback;
            }
            Err(ureq::Error::Status(code @ (429 | 503), _)) if !retried => {
                let _ = code;
                retried = true;
                std::thread::sleep(Duration::from_secs(3));
            }
            Err(ureq::Error::Status(code, resp)) => {
                let body = resp.into_string().unwrap_or_default();
                return Err(error_text(code, &body, key));
            }
            Err(e) => {
                let kind = e.kind();
                return Err(match kind {
                    ureq::ErrorKind::Io
                        if started.elapsed() + Duration::from_secs(1) >= TIMEOUT =>
                    {
                        format!("ИИ не ответил за {} с", TIMEOUT.as_secs())
                    }
                    ureq::ErrorKind::Dns => {
                        format!("{host}: сервер не найден (нет связи или нужен прокси)")
                    }
                    ureq::ErrorKind::ConnectionFailed => {
                        format!("{host}: не удалось соединиться (нет связи или нужен прокси)")
                    }
                    ureq::ErrorKind::ProxyConnect | ureq::ErrorKind::ProxyUnauthorized => {
                        format!("{host}: прокси или туннель аккаунта не пропустил запрос")
                    }
                    _ => format!("{host}: {kind}"),
                });
            }
        }
    }
}

/// The whole round: request, answer, reply. A refusal becomes a handoff.
pub fn ask(
    t: &Target,
    persona: &str,
    knowledge: &str,
    history: &[ChatMsg],
    socks_port: Option<u16>,
) -> Result<Reply, String> {
    let messages = to_messages(history);
    let (p, fallback) = prepare(t, &system_prompt(persona, knowledge), &messages)?;
    let v = send(&p, &fallback, t.key, socks_port)?;
    match parse(t.provider, &v)? {
        Answer::Refusal => Ok(Reply {
            reply: String::new(),
            handoff: true,
            reason: "модель отказалась отвечать".into(),
        }),
        Answer::Text(text) => parse_loose_json(&text),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(out: bool, text: &str) -> ChatMsg {
        ChatMsg {
            out,
            text: text.into(),
            t: String::new(),
        }
    }

    #[test]
    fn history_becomes_alternating_messages() {
        let h = [
            m(true, "Добрый день, чем помочь?"),
            m(false, "Здравствуйте"),
            m(false, "Сколько стоит доставка?"),
            m(true, "300 ₽ по городу"),
            m(false, "А за город?"),
            m(true, ""),
        ];
        let msgs = to_messages(&h);
        assert_eq!(msgs.len(), 3);
        assert_eq!(
            msgs[0],
            ("user", "Здравствуйте\nСколько стоит доставка?".to_string())
        );
        assert_eq!(msgs[1].0, "assistant");
        assert_eq!(msgs[2], ("user", "А за город?".to_string()));
        // our own message last is dropped: the model always answers the person
        assert_eq!(
            to_messages(&[m(false, "Привет"), m(true, "Привет!")]).len(),
            1
        );
        assert!(to_messages(&[m(true, "Добрый день")]).is_empty());
    }

    #[test]
    fn requests_per_provider() {
        let msgs = vec![("user", "Привет".to_string())];
        let g = Target {
            provider: Provider::Gemini,
            base_url: "",
            model: "gemini-flash-latest",
            key: "AIza-key",
        };
        let (p, plain) = prepare(&g, "sys", &msgs).unwrap();
        assert_eq!(
            p.url.as_str(),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        assert_eq!(p.body["messages"][0]["role"], "system");
        assert_eq!(p.body["messages"][1]["content"], "Привет");
        assert_eq!(p.body["response_format"]["type"], "json_object");
        assert_eq!(p.body["reasoning_effort"], "low");
        assert!(plain.body.get("response_format").is_none());
        assert!(p
            .headers
            .contains(&("Authorization", "Bearer AIza-key".to_string())));

        let o = Target {
            provider: Provider::Openai,
            base_url: "http://localhost:11434/v1/",
            model: "qwen",
            key: "",
        };
        let (p, _) = prepare(&o, "sys", &msgs).unwrap();
        assert_eq!(p.url.as_str(), "http://localhost:11434/v1/chat/completions");
        assert!(p.headers.is_empty(), "a local server needs no key");
        assert!(p.body.get("reasoning_effort").is_none());

        let a = Target {
            provider: Provider::Anthropic,
            base_url: "https://ignored.example",
            model: "claude-opus-5-5",
            key: "sk-ant",
        };
        let (p, plain) = prepare(&a, "sys", &msgs).unwrap();
        assert_eq!(p.url.as_str(), "https://api.anthropic.com/v1/messages");
        assert_eq!(p.body["system"], "sys");
        assert_eq!(p.body["output_config"]["effort"], "low");
        assert!(
            p.body.get("temperature").is_none(),
            "Opus 5.5 refuses sampling settings"
        );
        assert!(plain.body.get("output_config").is_none());
        assert!(p.headers.contains(&("x-api-key", "sk-ant".to_string())));

        // no model, no key, plain http elsewhere, no message
        assert!(prepare(&Target { model: "", ..g }, "s", &msgs).is_err());
        let g = Target {
            provider: Provider::Gemini,
            base_url: "",
            model: "m",
            key: "",
        };
        assert!(prepare(&g, "s", &msgs).is_err());
        let o = Target {
            provider: Provider::Openai,
            base_url: "http://evil.example/v1",
            model: "m",
            key: "k",
        };
        assert!(prepare(&o, "s", &msgs).is_err());
        let o = Target {
            provider: Provider::Openai,
            base_url: "https://u:p@x.example/v1",
            model: "m",
            key: "k",
        };
        assert!(prepare(&o, "s", &msgs).is_err());
        let o = Target {
            provider: Provider::Openai,
            base_url: "",
            model: "m",
            key: "k",
        };
        assert!(prepare(&o, "s", &[]).is_err());
    }

    #[test]
    fn answers_per_provider() {
        let v = json!({ "choices": [{ "message": { "content": "<think>хм</think>{\"reply\":\"Да\"}" }, "finish_reason": "stop" }] });
        assert_eq!(
            parse(Provider::Gemini, &v),
            Ok(Answer::Text("{\"reply\":\"Да\"}".into()))
        );
        let v = json!({ "choices": [{ "message": { "content": "{\"reply\":\"Д" }, "finish_reason": "length" }] });
        assert!(
            parse(Provider::Openai, &v).is_err(),
            "a cut answer never goes out"
        );
        let v = json!({ "choices": [{ "message": { "content": "" }, "finish_reason": "stop" }] });
        assert!(parse(Provider::Openai, &v).is_err());
        let v = json!({ "content": [{ "type": "thinking", "thinking": "" }, { "type": "text", "text": "ok" }], "stop_reason": "end_turn" });
        assert_eq!(
            parse(Provider::Anthropic, &v),
            Ok(Answer::Text("ok".into()))
        );
        let v = json!({ "content": [], "stop_reason": "refusal" });
        assert_eq!(parse(Provider::Anthropic, &v), Ok(Answer::Refusal));
    }

    #[test]
    fn loose_json() {
        let r = parse_loose_json("```json\n{\"reply\": \"Доставка 300 ₽\", \"handoff\": false, \"handoff_reason\": \"\"}\n```").unwrap();
        assert_eq!(r.reply, "Доставка 300 ₽");
        assert!(!r.handoff);
        let r = parse_loose_json("Вот: {\"reply\":\"Позову человека\",\"handoff\":\"true\",\"handoff_reason\":\"просит менеджера\"}").unwrap();
        assert!(r.handoff);
        assert_eq!(r.reason, "просит менеджера");
        // broken JSON: a whole reply is kept, else an error
        let r = parse_loose_json(
            "{\"reply\": \"Сейчас \\\"уточню\\\"\", \"handoff\": true, \"handoff_rea",
        )
        .unwrap();
        assert_eq!(r.reply, "Сейчас \"уточню\"");
        assert!(r.handoff);
        assert!(parse_loose_json("{\"reply\": \"Обор").is_err());
        // plain text is the reply
        assert_eq!(
            parse_loose_json("Здравствуйте!").unwrap().reply,
            "Здравствуйте!"
        );
    }

    #[test]
    fn rules_and_errors() {
        let s = system_prompt("Ты Аня из «Сад и дом»", "");
        assert!(s.starts_with(CORE_RULES), "the rules come first");
        assert!(s.contains("Никогда не утверждай, что ты человек"));
        assert!(s.contains("<persona>\nТы Аня"));
        assert!(s.contains("база знаний пуста"));
        let e = error_text(
            401,
            r#"{"error":{"message":"API key AIza-secret-123 not valid"}}"#,
            "AIza-secret-123",
        );
        assert!(!e.contains("AIza-secret-123"), "{e}");
        assert!(e.starts_with("HTTP 401"));
        let e = error_text(429, r#"[{"error":{"message":"Quota exceeded"}}]"#, "k");
        assert!(e.contains("Quota exceeded"), "{e}");
    }
}
