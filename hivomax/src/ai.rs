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
pub const OLLAMA_BASE: &str = "http://localhost:11434/v1";
/// The model list must come within this.
const LIST_TIMEOUT: Duration = Duration::from_secs(20);

/// The AI service. Anthropic speaks its own Messages API, every other one OpenAI-compatible Chat
/// Completions. «openai» in settings saved by 0.3.0 with a server address of its own is the
/// «custom» one now (`migrate`).
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Default, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    #[default]
    Gemini,
    Openai,
    Anthropic,
    Openrouter,
    Groq,
    Xai,
    Deepseek,
    Mistral,
    Together,
    Perplexity,
    Ollama,
    Custom,
}

/// In the order the service menu shows them.
pub const PROVIDERS: [Provider; 12] = [
    Provider::Openai,
    Provider::Anthropic,
    Provider::Gemini,
    Provider::Openrouter,
    Provider::Groq,
    Provider::Xai,
    Provider::Deepseek,
    Provider::Mistral,
    Provider::Together,
    Provider::Perplexity,
    Provider::Ollama,
    Provider::Custom,
];

/// Sonar models (Perplexity has no list of its chat models: its /v1/models is the Agent API's).
const PERPLEXITY_MODELS: [&str; 3] = ["sonar", "sonar-pro", "sonar-reasoning-pro"];

impl Provider {
    pub fn title(self) -> &'static str {
        match self {
            Provider::Gemini => "Google Gemini",
            Provider::Openai => "OpenAI",
            Provider::Anthropic => "Anthropic Claude",
            Provider::Openrouter => "OpenRouter",
            Provider::Groq => "Groq",
            Provider::Xai => "xAI Grok",
            Provider::Deepseek => "DeepSeek",
            Provider::Mistral => "Mistral",
            Provider::Together => "Together AI",
            Provider::Perplexity => "Perplexity",
            Provider::Ollama => "Ollama (на этом компьютере)",
            Provider::Custom => "Свой (OpenAI-совместимый)",
        }
    }

    /// The API's address; empty for «custom» (the user gives it).
    pub fn base(self) -> &'static str {
        match self {
            Provider::Gemini => GEMINI_BASE,
            Provider::Openai => OPENAI_BASE,
            Provider::Anthropic => ANTHROPIC_BASE,
            Provider::Openrouter => "https://openrouter.ai/api/v1",
            Provider::Groq => "https://api.groq.com/openai/v1",
            Provider::Xai => "https://api.x.ai/v1",
            Provider::Deepseek => "https://api.deepseek.com",
            Provider::Mistral => "https://api.mistral.ai/v1",
            Provider::Together => "https://api.together.xyz/v1",
            Provider::Perplexity => "https://api.perplexity.ai",
            Provider::Ollama => OLLAMA_BASE,
            Provider::Custom => "",
        }
    }

    /// Works without a key (a local or own server).
    pub fn keyless(self) -> bool {
        matches!(self, Provider::Ollama | Provider::Custom)
    }

    /// The user may give the server's address.
    pub fn own_base(self) -> bool {
        matches!(self, Provider::Ollama | Provider::Custom)
    }

    /// Until the list of models comes.
    pub fn default_model(self) -> &'static str {
        match self {
            Provider::Gemini => "gemini-flash-latest",
            Provider::Anthropic => "claude-opus-5-5",
            Provider::Groq => "llama-3.3-70b-versatile",
            Provider::Deepseek => "deepseek-chat",
            Provider::Mistral => "mistral-small-latest",
            Provider::Perplexity => "sonar",
            _ => "",
        }
    }

    /// The key field's placeholder.
    pub fn key_hint(self) -> &'static str {
        match self {
            Provider::Gemini => "AIza… (aistudio.google.com)",
            Provider::Openai => "sk-proj-… (platform.openai.com)",
            Provider::Anthropic => "sk-ant-… (console.anthropic.com)",
            Provider::Openrouter => "sk-or-… (openrouter.ai/keys)",
            Provider::Groq => "gsk_… (console.groq.com)",
            Provider::Xai => "xai-… (console.x.ai)",
            Provider::Deepseek => "sk-… (platform.deepseek.com)",
            Provider::Mistral => "console.mistral.ai → API Keys",
            Provider::Together => "api.together.ai → API Keys",
            Provider::Perplexity => "pplx-… (perplexity.ai/settings/api)",
            Provider::Ollama => "не нужен",
            Provider::Custom => "если сервер просит",
        }
    }

    /// The service whose API lives at this address (settings from 0.3.0).
    fn of_base(base: &str) -> Option<Provider> {
        let b = base.trim().trim_end_matches('/');
        if b.is_empty() {
            return Some(Provider::Openai);
        }
        if b.contains("localhost:11434") || b.contains("127.0.0.1:11434") {
            return Some(Provider::Ollama);
        }
        PROVIDERS
            .into_iter()
            .find(|p| !p.base().is_empty() && b.eq_ignore_ascii_case(p.base()))
    }
}

/// What the service menu needs to know about each service.
#[derive(Serialize, Clone, Debug)]
pub struct ProviderInfo {
    pub id: Provider,
    pub title: &'static str,
    pub keyless: bool,
    pub own_base: bool,
    pub base: &'static str,
    pub default_model: &'static str,
    pub key_hint: &'static str,
}

pub fn catalog() -> Vec<ProviderInfo> {
    PROVIDERS
        .into_iter()
        .map(|p| ProviderInfo {
            id: p,
            title: p.title(),
            keyless: p.keyless(),
            own_base: p.own_base(),
            base: p.base(),
            default_model: p.default_model(),
            key_hint: p.key_hint(),
        })
        .collect()
}

/// A provider saved by 0.3.0 («openai» = any OpenAI-compatible server) → the one it really is.
pub fn migrate(provider: Provider, base_url: &str) -> Provider {
    if provider != Provider::Openai || base_url.trim().is_empty() {
        return provider;
    }
    Provider::of_base(base_url).unwrap_or(Provider::Custom)
}

/// The services a pasted key may belong to, the likeliest first (empty: not known). A plain `sk-`
/// key is OpenAI's or DeepSeek's: the model list tells which one takes it.
pub fn detect(key: &str) -> Vec<Provider> {
    use Provider::*;
    let k = key.trim();
    let alnum = |s: &str| s.chars().all(|c| c.is_ascii_alphanumeric());
    let hex = |s: &str| s.chars().all(|c| c.is_ascii_hexdigit());
    if k.len() < 8 || k.chars().any(char::is_whitespace) {
        return vec![];
    }
    if k.starts_with("sk-ant-") {
        vec![Anthropic]
    } else if k.starts_with("sk-or-") {
        vec![Openrouter]
    } else if ["sk-proj-", "sk-svcacct-", "sk-admin-"]
        .iter()
        .any(|p| k.starts_with(p))
    {
        vec![Openai]
    } else if let Some(rest) = k.strip_prefix("sk-") {
        // DeepSeek: sk- and 32 hex digits; OpenAI's old keys are longer and mixed-case
        if rest.len() == 32 && hex(rest) && rest == rest.to_ascii_lowercase() {
            vec![Deepseek, Openai]
        } else {
            vec![Openai, Deepseek]
        }
    } else if k.starts_with("gsk_") {
        vec![Groq]
    } else if k.starts_with("xai-") {
        vec![Xai]
    } else if k.starts_with("pplx-") {
        vec![Perplexity]
    } else if k.starts_with("AIza") || k.starts_with("AQ.") {
        vec![Gemini]
    } else if k.starts_with("tgp_v1_") || (k.len() == 64 && hex(k)) {
        vec![Together]
    } else if k.len() == 32 && alnum(k) {
        vec![Mistral]
    } else {
        vec![]
    }
}

/// Where a request goes.
pub struct Target<'a> {
    pub provider: Provider,
    /// Ollama and «custom» only; empty = the service's own address.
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

/// The API's address for this service.
pub fn base_of(provider: Provider, base_url: &str) -> Result<Url, String> {
    let own = base_url.trim();
    let base = if provider.own_base() && !own.is_empty() {
        own
    } else {
        provider.base()
    };
    if base.is_empty() {
        return Err("Не указан адрес сервера ИИ".into());
    }
    check_base_url(base)
}

/// The key header: Anthropic's own, Google's for its new «AQ.» keys (the Bearer one is refused for
/// them), Bearer for the rest; nothing without a key.
fn auth(provider: Provider, key: &str) -> Vec<(&'static str, String)> {
    let key = key.trim();
    match provider {
        Provider::Anthropic => vec![
            ("anthropic-version", "2023-06-01".to_string()),
            ("x-api-key", key.to_string()),
        ],
        _ if key.is_empty() => vec![],
        Provider::Gemini if key.starts_with("AQ.") => vec![("x-goog-api-key", key.to_string())],
        _ => vec![("Authorization", format!("Bearer {key}"))],
    }
}

/// OpenAI's reasoning models (o1, o3, o4-mini, gpt-5…) refuse `temperature` and `max_tokens`.
fn openai_reasoning(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    let m = m.rsplit('/').next().unwrap_or(&m);
    m.starts_with("gpt-5")
        || (m.starts_with('o') && m[1..].starts_with(|c: char| c.is_ascii_digit()))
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
    if t.key.trim().is_empty() && !t.provider.keyless() {
        return Err("Не указан ключ API".into());
    }
    if messages.is_empty() {
        return Err("Нет сообщения собеседника".into());
    }
    let msgs: Vec<Value> = messages
        .iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();
    let headers = auth(t.provider, t.key);
    let (url, full, plain) = match t.provider {
        Provider::Anthropic => {
            let plain = json!({ "model": t.model, "max_tokens": MAX_TOKENS, "system": system, "messages": msgs });
            let mut full = plain.clone();
            full["output_config"] = json!({ "effort": "low" });
            (join(base_of(t.provider, "")?, "v1/messages"), full, plain)
        }
        p => {
            let url = join(base_of(p, t.base_url)?, "chat/completions");
            let mut all = vec![json!({ "role": "system", "content": system })];
            all.extend(msgs);
            let mut plain = json!({ "model": t.model, "messages": all });
            let reasoning = p == Provider::Openai && openai_reasoning(t.model);
            if reasoning {
                plain["max_completion_tokens"] = json!(MAX_TOKENS);
            } else {
                plain["max_tokens"] = json!(MAX_TOKENS);
                plain["temperature"] = json!(0.4);
            }
            let mut full = plain.clone();
            // Perplexity takes only a JSON schema there; the prompt asks for JSON anyway
            if p != Provider::Perplexity {
                full["response_format"] = json!({ "type": "json_object" });
            }
            // Gemini and OpenAI's reasoning models «think» for seconds by default; a chat reply
            // does not need it.
            if p == Provider::Gemini || reasoning {
                full["reasoning_effort"] = json!("low");
            }
            (url, full, plain)
        }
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
        _ => {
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

/// What to do about a common error, in plain words (from the WhatsApp assistant's
/// explainAIError); empty if nothing helpful to say.
pub fn hint(msg: &str) -> &'static str {
    let m = msg.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| m.contains(w));
    if has(&[
        "no longer available",
        "not found",
        "does not exist",
        "http 404",
        "decommissioned",
    ]) {
        "Такой модели нет или она отключена. Обновите список и выберите другую."
    } else if has(&[
        "http 401",
        "http 403",
        "api key",
        "unauthor",
        "permission",
        "invalid_api_key",
    ]) {
        "Ключ не подошёл: проверьте, что он скопирован полностью и выдан именно этим сервисом."
    } else if has(&["http 429", "quota", "rate limit", "credits", "insufficient"]) {
        "Превышен лимит или закончились деньги на счёте сервиса. Подождите или выберите другую модель."
    } else if has(&["http 503", "overload", "high demand", "unavailable"]) {
        "Сервис перегружен. Обычно это ненадолго; можно выбрать другую модель."
    } else if has(&["location", "region", "country"]) {
        "Сервис недоступен из вашей страны: включите для приложения прокси или WireGuard."
    } else if has(&["не найден", "не удалось соединиться", "не ответил"])
    {
        "Нет связи с сервисом: проверьте интернет, прокси и адрес сервера."
    } else {
        ""
    }
}

/// The error with its hint after it.
pub fn explain(msg: String) -> String {
    match hint(&msg) {
        "" => msg,
        h => format!("{msg}. {h}"),
    }
}

fn agent(socks_port: Option<u16>) -> Result<ureq::Agent, String> {
    let mut b = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .redirects(0)
        .user_agent("HivoMax");
    if let Some(port) = socks_port {
        let proxy = ureq::Proxy::new(format!("socks5://127.0.0.1:{port}"))
            .map_err(|e| format!("прокси: {e}"))?;
        b = b.proxy(proxy);
    }
    Ok(b.build())
}

fn transport_error(e: &ureq::Transport, host: &str, timed_out: bool, limit: Duration) -> String {
    match e.kind() {
        ureq::ErrorKind::Io if timed_out => {
            format!("ИИ не ответил за {} с", limit.as_secs())
        }
        ureq::ErrorKind::Dns => format!("{host}: сервер не найден (нет связи или нужен прокси)"),
        ureq::ErrorKind::ConnectionFailed => {
            format!("{host}: не удалось соединиться (нет связи или нужен прокси)")
        }
        ureq::ErrorKind::ProxyConnect | ureq::ErrorKind::ProxyUnauthorized => {
            format!("{host}: прокси или туннель аккаунта не пропустил запрос")
        }
        kind => format!("{host}: {kind}"),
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
    let agent = agent(socks_port)?;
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
            Err(ureq::Error::Status(429 | 503, _)) if !retried => {
                retried = true;
                std::thread::sleep(Duration::from_secs(3));
            }
            Err(ureq::Error::Status(code, resp)) => {
                let body = resp.into_string().unwrap_or_default();
                return Err(error_text(code, &body, key));
            }
            Err(ureq::Error::Transport(e)) => {
                let late = started.elapsed() + Duration::from_secs(1) >= TIMEOUT;
                return Err(transport_error(&e, &host, late, TIMEOUT));
            }
        }
    }
}

// ---------- the list of models ----------

/// One model in the list the page shows.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Model {
    pub id: String,
    /// OpenRouter: costs nothing
    pub free: bool,
    pub recommended: bool,
}

/// GET {base}/models (Anthropic: /v1/models with its own headers); None: the service has no list
/// (Perplexity), the built-in one is used.
pub fn models_request(
    provider: Provider,
    base_url: &str,
    key: &str,
) -> Result<Option<Prepared>, String> {
    if key.trim().is_empty() && !provider.keyless() {
        return Err("Не указан ключ API".into());
    }
    let url = match provider {
        Provider::Perplexity => return Ok(None),
        Provider::Anthropic => {
            let mut u = join(base_of(provider, "")?, "v1/models");
            u.set_query(Some("limit=1000"));
            u
        }
        p => join(base_of(p, base_url)?, "models"),
    };
    Ok(Some(Prepared {
        url,
        headers: auth(provider, key),
        body: Value::Null,
    }))
}

/// The ids (and whether each is free) in a /models answer: `{data: [...]}`, `{models: [...]}` or a
/// bare array (Together); Together's entries carry a type: embedding, image… ones are dropped.
pub fn parse_models(v: &Value) -> Vec<(String, bool)> {
    let list = v
        .as_array()
        .or_else(|| v["data"].as_array())
        .or_else(|| v["models"].as_array());
    let Some(list) = list else {
        return vec![];
    };
    list.iter()
        .filter(|m| {
            let t = m["type"].as_str().unwrap_or_default();
            !NOT_CHAT_TYPES.contains(&t)
        })
        .filter_map(|m| {
            let id = m["id"].as_str().or(m["name"].as_str())?;
            let id = id.trim().trim_start_matches("models/").to_string();
            let zero = |x: &Value| {
                x.as_str()
                    .and_then(|s| s.parse::<f64>().ok())
                    .or(x.as_f64())
                    == Some(0.0)
            };
            let free = id.ends_with(":free")
                || (zero(&m["pricing"]["prompt"]) && zero(&m["pricing"]["completion"]));
            (!id.is_empty()).then_some((id, free))
        })
        .collect()
}

const NOT_CHAT_TYPES: [&str; 8] = [
    "embedding",
    "image",
    "moderation",
    "rerank",
    "audio",
    "transcribe",
    "video",
    "language",
];

/// Models that cannot chat: embeddings, speech, pictures, video, moderation… (the WhatsApp
/// assistant's NOT_CHAT, and a few more).
const NOT_CHAT: [&str; 31] = [
    "embed",
    "tts",
    "image",
    "audio",
    "whisper",
    "transcri",
    "speech",
    "moderation",
    "guard",
    "realtime",
    "live",
    "native-audio",
    "veo",
    "imagen",
    "lyria",
    "aqa",
    "robotics",
    "computer-use",
    "omni",
    "-exp-",
    "learnlm",
    "dall-e",
    "sora",
    "ocr",
    "rerank",
    "babbage",
    "davinci",
    "nano-banana",
    "playai",
    "flux",
    "stable-diffusion",
];

fn is_chat(provider: Provider, id: &str) -> bool {
    let l = id.to_ascii_lowercase();
    if NOT_CHAT.iter().any(|w| l.contains(w)) {
        return false;
    }
    match provider {
        // text Gemini and Gemma only; Google turned the 1.x and 2.x series off for new keys
        Provider::Gemini => {
            (l.starts_with("gemini-") || l.starts_with("gemma-"))
                && !l.starts_with("gemini-1.")
                && !l.starts_with("gemini-2.")
        }
        // chat models without dated snapshots and Responses-only ones
        Provider::Openai => {
            let chat = l.starts_with("gpt-")
                || l.starts_with("chatgpt-")
                || (l.starts_with('o') && l[1..].starts_with(|c: char| c.is_ascii_digit()));
            let tail = l.rsplit('-').next().unwrap_or("");
            let dated = (tail.len() == 4 && tail.chars().all(|c| c.is_ascii_digit()))
                || (l.len() > 11 && {
                    let d = &l[l.len() - 10..];
                    d.as_bytes()[4] == b'-'
                        && d.as_bytes()[7] == b'-'
                        && d.chars().filter(char::is_ascii_digit).count() == 8
                });
            chat && !dated
                && !["instruct", "codex", "-pro", "deep-research", "search"]
                    .iter()
                    .any(|w| l.contains(w))
        }
        Provider::Anthropic => l.starts_with("claude-"),
        _ => true,
    }
}

/// Natural order: «gemini-3.10» after «gemini-3.9», «gpt-5» after «gpt-4.1».
fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    fn parts(s: &str) -> Vec<(bool, String)> {
        let mut out: Vec<(bool, String)> = Vec::new();
        for c in s.to_ascii_lowercase().chars() {
            let d = c.is_ascii_digit();
            match out.last_mut() {
                Some((ld, part)) if *ld == d => part.push(c),
                _ => out.push((d, c.to_string())),
            }
        }
        out
    }
    let (pa, pb) = (parts(a), parts(b));
    for (x, y) in pa.iter().zip(pb.iter()) {
        let o = match (x.0, y.0) {
            (true, true) => {
                let (nx, ny) = (x.1.trim_start_matches('0'), y.1.trim_start_matches('0'));
                nx.len().cmp(&ny.len()).then_with(|| nx.cmp(ny))
            }
            _ => x.1.cmp(&y.1),
        };
        if o.is_ne() {
            return o;
        }
    }
    pa.len().cmp(&pb.len())
}

/// The newest `prefix<version>suffix` model, e.g. «gemini-3.5-flash» of «gemini-*-flash».
fn newest<'a>(ids: &'a [String], prefix: &str, suffix: &str) -> Option<&'a String> {
    ids.iter()
        .filter(|id| {
            id.strip_prefix(prefix)
                .and_then(|r| r.strip_suffix(suffix))
                .is_some_and(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == '.'))
        })
        .max_by(|a, b| natural(a, b))
}

/// The model to suggest: a quick, cheap one good enough for chat replies.
pub fn recommend(provider: Provider, ids: &[String]) -> Option<String> {
    let has = |id: &str| ids.iter().find(|x| x.as_str() == id);
    let first_of = |list: &[&str]| list.iter().find_map(|id| has(id));
    let pick = match provider {
        Provider::Gemini => newest(ids, "gemini-", "-flash").or_else(|| has("gemini-flash-latest")),
        Provider::Openai => newest(ids, "gpt-", "-mini").or_else(|| newest(ids, "gpt-", "")),
        Provider::Anthropic => has("claude-opus-5-5")
            .or_else(|| ids.iter().find(|id| id.starts_with("claude-opus-")))
            .or_else(|| ids.iter().find(|id| id.starts_with("claude-sonnet-"))),
        Provider::Groq => first_of(&["llama-3.3-70b-versatile"]),
        Provider::Deepseek => first_of(&["deepseek-chat"]),
        Provider::Mistral => first_of(&[
            "mistral-small-latest",
            "mistral-medium-latest",
            "mistral-large-latest",
        ]),
        Provider::Together => first_of(&["meta-llama/Llama-3.3-70B-Instruct-Turbo"])
            .or_else(|| ids.iter().find(|id| id.contains("Instruct"))),
        Provider::Perplexity => first_of(&["sonar"]),
        // free models first: hundreds of paid ones need money on the account
        Provider::Openrouter => [
            "deepseek/deepseek-chat",
            "meta-llama/llama-3.3-70b-instruct",
            "google/gemma",
        ]
        .iter()
        .find_map(|p| {
            ids.iter()
                .find(|id| id.starts_with(p) && id.ends_with(":free"))
        })
        .or_else(|| ids.iter().find(|id| id.ends_with(":free"))),
        Provider::Xai => ids
            .iter()
            .find(|id| id.starts_with("grok-") && id.contains("fast")),
        _ => None,
    };
    pick.or(ids.first()).cloned()
}

/// The chat models of a /models answer, newest first, the recommended one on top.
pub fn chat_models(provider: Provider, raw: Vec<(String, bool)>) -> Vec<Model> {
    let mut seen = std::collections::HashSet::new();
    let mut list: Vec<(String, bool)> = raw
        .into_iter()
        .filter(|(id, _)| is_chat(provider, id) && seen.insert(id.clone()))
        .collect();
    list.sort_by(|a, b| natural(&b.0, &a.0));
    let ids: Vec<String> = list.iter().map(|m| m.0.clone()).collect();
    let rec = recommend(provider, &ids);
    let mut out: Vec<Model> = list
        .into_iter()
        .map(|(id, free)| Model {
            recommended: rec.as_deref() == Some(id.as_str()),
            id,
            free,
        })
        .collect();
    out.sort_by_key(|m| !m.recommended);
    out
}

/// The models this key may use, asked from the service (through the app's proxy if it has one).
pub fn list_models(
    provider: Provider,
    base_url: &str,
    key: &str,
    socks_port: Option<u16>,
) -> Result<Vec<Model>, String> {
    let Some(req) = models_request(provider, base_url, key)? else {
        let raw = PERPLEXITY_MODELS.iter().map(|m| (m.to_string(), false));
        return Ok(chat_models(provider, raw.collect()));
    };
    let agent = agent(socks_port)?;
    let host = req.url.host_str().unwrap_or_default().to_string();
    let started = Instant::now();
    let mut r = agent.get(req.url.as_str()).timeout(LIST_TIMEOUT);
    for (k, v) in &req.headers {
        r = r.set(k, v);
    }
    let v: Value = match r.call() {
        Ok(resp) => resp
            .into_json()
            .map_err(|_| "ответ сервиса ИИ — не JSON".to_string())?,
        Err(ureq::Error::Status(code, resp)) => {
            return Err(error_text(
                code,
                &resp.into_string().unwrap_or_default(),
                key,
            ))
        }
        Err(ureq::Error::Transport(e)) => {
            let late = started.elapsed() + Duration::from_secs(1) >= LIST_TIMEOUT;
            return Err(transport_error(&e, &host, late, LIST_TIMEOUT));
        }
    };
    Ok(chat_models(provider, parse_models(&v)))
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
            provider: Provider::Ollama,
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
            provider: Provider::Custom,
            base_url: "http://evil.example/v1",
            model: "m",
            key: "k",
        };
        assert!(prepare(&o, "s", &msgs).is_err());
        let o = Target {
            provider: Provider::Custom,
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

    #[test]
    fn keys_tell_the_service() {
        use Provider::*;
        let one = |k: &str| detect(k);
        assert_eq!(one("sk-ant-api03-abcdefghijkl"), vec![Anthropic]);
        assert_eq!(one("sk-or-v1-0123456789abcdef"), vec![Openrouter]);
        assert_eq!(one("sk-proj-AbCdEf0123456789"), vec![Openai]);
        assert_eq!(one("sk-svcacct-AbCdEf0123456789"), vec![Openai]);
        assert_eq!(one("gsk_0123456789abcdefABCDEF"), vec![Groq]);
        assert_eq!(one("xai-0123456789abcdefABCDEF"), vec![Xai]);
        assert_eq!(one("pplx-0123456789abcdef"), vec![Perplexity]);
        assert_eq!(one("AIzaSyD-0123456789abcdef"), vec![Gemini]);
        assert_eq!(one("AQ.Ab8RN6L0123456789"), vec![Gemini]);
        assert_eq!(one("tgp_v1_0123456789abcdef"), vec![Together]);
        assert_eq!(one(&"a1".repeat(32)), vec![Together]);
        assert_eq!(one("AbCdEfGhIjKlMnOpQrStUvWxYz012345"), vec![Mistral]);
        // plain sk-: both, DeepSeek first when it looks like DeepSeek's
        assert_eq!(
            one("sk-0123456789abcdef0123456789abcdef"),
            vec![Deepseek, Openai]
        );
        assert_eq!(
            one("sk-AbCdEf0123456789XyZwVu0123456789AbCdEf0123456789"),
            vec![Openai, Deepseek]
        );
        assert_eq!(one("  sk-ant-api03-abcdefghijkl \n"), vec![Anthropic]);
        assert!(one("").is_empty());
        assert!(one("hello world key").is_empty());
        assert!(one("short").is_empty());
    }

    #[test]
    fn old_settings_migrate() {
        use Provider::*;
        assert_eq!(migrate(Openai, ""), Openai);
        assert_eq!(migrate(Openai, "http://localhost:11434/v1"), Ollama);
        assert_eq!(migrate(Openai, "https://openrouter.ai/api/v1/"), Openrouter);
        assert_eq!(migrate(Openai, "https://api.groq.com/openai/v1"), Groq);
        assert_eq!(migrate(Openai, "https://llm.example/v1"), Custom);
        assert_eq!(migrate(Gemini, "https://x.example"), Gemini);
        // every service has a title, and every one but «custom» an address
        for p in PROVIDERS {
            assert!(!p.title().is_empty());
            assert_eq!(p.base().is_empty(), p == Custom, "{p:?}");
            assert_eq!(base_of(p, "").is_ok(), p != Custom, "{p:?}");
        }
        let names: Vec<String> = PROVIDERS
            .iter()
            .map(|p| {
                serde_json::to_value(p)
                    .unwrap()
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        assert!(names.contains(&"openrouter".to_string()));
        assert_eq!(
            serde_json::from_str::<Provider>("\"openai\"").unwrap(),
            Openai
        );
    }

    #[test]
    fn requests_for_every_service() {
        let msgs = vec![("user", "Привет".to_string())];
        let at = |p: Provider, model: &str, key: &str| {
            prepare(
                &Target {
                    provider: p,
                    base_url: "",
                    model,
                    key,
                },
                "sys",
                &msgs,
            )
        };
        for (p, url) in [
            (
                Provider::Openrouter,
                "https://openrouter.ai/api/v1/chat/completions",
            ),
            (
                Provider::Groq,
                "https://api.groq.com/openai/v1/chat/completions",
            ),
            (Provider::Xai, "https://api.x.ai/v1/chat/completions"),
            (
                Provider::Deepseek,
                "https://api.deepseek.com/chat/completions",
            ),
            (
                Provider::Mistral,
                "https://api.mistral.ai/v1/chat/completions",
            ),
            (
                Provider::Together,
                "https://api.together.xyz/v1/chat/completions",
            ),
            (
                Provider::Perplexity,
                "https://api.perplexity.ai/chat/completions",
            ),
            (
                Provider::Ollama,
                "http://localhost:11434/v1/chat/completions",
            ),
        ] {
            let (full, plain) = at(p, "m", "key-123").unwrap();
            assert_eq!(full.url.as_str(), url);
            assert!(full
                .headers
                .contains(&("Authorization", "Bearer key-123".to_string())));
            assert_eq!(full.body["max_tokens"], MAX_TOKENS);
            assert!(full.body.get("reasoning_effort").is_none(), "{p:?}");
            assert_eq!(
                full.body.get("response_format").is_some(),
                p != Provider::Perplexity,
                "{p:?}"
            );
            assert!(plain.body.get("response_format").is_none());
            // a service with a key needs it
            assert_eq!(at(p, "m", "").is_err(), !p.keyless(), "{p:?}");
        }
        // OpenAI reasoning models: no temperature, max_completion_tokens, low effort
        let (full, plain) = at(Provider::Openai, "gpt-5-mini", "sk-proj-x").unwrap();
        assert_eq!(
            full.url.as_str(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert!(full.body.get("temperature").is_none());
        assert!(full.body.get("max_tokens").is_none());
        assert_eq!(full.body["max_completion_tokens"], MAX_TOKENS);
        assert_eq!(full.body["reasoning_effort"], "low");
        assert!(plain.body.get("reasoning_effort").is_none());
        assert_eq!(plain.body["max_completion_tokens"], MAX_TOKENS);
        let (full, _) = at(Provider::Openai, "o4-mini", "sk-proj-x").unwrap();
        assert!(full.body.get("temperature").is_none());
        let (full, _) = at(Provider::Openai, "gpt-4.1-mini", "sk-proj-x").unwrap();
        assert_eq!(full.body["temperature"], 0.4);
        assert!(at(Provider::Openai, "gpt-4.1-mini", "").is_err());
        // Google's new AQ. keys go in its own header
        let (full, _) = at(Provider::Gemini, "gemini-flash-latest", "AQ.abc").unwrap();
        assert_eq!(full.headers, vec![("x-goog-api-key", "AQ.abc".to_string())]);
        // an own server: its address; none given is an error
        let c = Target {
            provider: Provider::Custom,
            base_url: "https://llm.example/api/v1",
            model: "m",
            key: "",
        };
        let (full, _) = prepare(&c, "sys", &msgs).unwrap();
        assert_eq!(
            full.url.as_str(),
            "https://llm.example/api/v1/chat/completions"
        );
        assert!(full.headers.is_empty());
        assert!(prepare(&Target { base_url: "", ..c }, "sys", &msgs).is_err());
        // the base URL is ignored for a known service
        let g = Target {
            provider: Provider::Groq,
            base_url: "https://evil.example/v1",
            model: "m",
            key: "gsk_x",
        };
        assert!(prepare(&g, "s", &msgs)
            .unwrap()
            .0
            .url
            .as_str()
            .starts_with("https://api.groq.com/"));
    }

    #[test]
    fn model_list_requests() {
        let r = models_request(Provider::Anthropic, "", "sk-ant-x")
            .unwrap()
            .unwrap();
        assert_eq!(
            r.url.as_str(),
            "https://api.anthropic.com/v1/models?limit=1000"
        );
        assert!(r.headers.contains(&("x-api-key", "sk-ant-x".to_string())));
        assert!(r
            .headers
            .contains(&("anthropic-version", "2023-06-01".to_string())));
        let r = models_request(Provider::Openrouter, "", "sk-or-x")
            .unwrap()
            .unwrap();
        assert_eq!(r.url.as_str(), "https://openrouter.ai/api/v1/models");
        assert!(r
            .headers
            .contains(&("Authorization", "Bearer sk-or-x".to_string())));
        let r = models_request(Provider::Gemini, "", "AIza-x")
            .unwrap()
            .unwrap();
        assert_eq!(
            r.url.as_str(),
            "https://generativelanguage.googleapis.com/v1beta/openai/models"
        );
        let r = models_request(Provider::Ollama, "", "").unwrap().unwrap();
        assert_eq!(r.url.as_str(), "http://localhost:11434/v1/models");
        assert!(r.headers.is_empty());
        assert!(models_request(Provider::Perplexity, "", "pplx-x")
            .unwrap()
            .is_none());
        assert!(models_request(Provider::Openai, "", "").is_err());
        assert!(models_request(Provider::Custom, "", "").is_err());
        let perplexity = list_models(Provider::Perplexity, "", "pplx-x", None).unwrap();
        assert_eq!(perplexity[0].id, "sonar");
        assert!(perplexity[0].recommended);
    }

    fn ids(models: &[Model]) -> Vec<&str> {
        models.iter().map(|m| m.id.as_str()).collect()
    }

    #[test]
    fn chat_models_are_filtered_and_one_recommended() {
        // OpenAI: no embeddings, speech, images, snapshots or Responses-only models
        let v = json!({ "data": [
            { "id": "gpt-4.1-mini" }, { "id": "gpt-5-mini" }, { "id": "gpt-5" }, { "id": "gpt-5.1-mini" },
            { "id": "gpt-4o-mini-2024-07-18" }, { "id": "gpt-4-0613" }, { "id": "text-embedding-3-small" },
            { "id": "tts-1" }, { "id": "whisper-1" }, { "id": "dall-e-3" }, { "id": "gpt-image-1" },
            { "id": "omni-moderation-latest" }, { "id": "gpt-4o-realtime-preview" }, { "id": "o3-pro" },
            { "id": "gpt-3.5-turbo-instruct" }, { "id": "codex-mini-latest" }, { "id": "o4-mini" },
            { "id": "gpt-4o-audio-preview" }, { "id": "babbage-002" }, { "id": "sora-2" }
        ]});
        let m = chat_models(Provider::Openai, parse_models(&v));
        assert_eq!(
            ids(&m),
            vec![
                "gpt-5.1-mini",
                "o4-mini",
                "gpt-5-mini",
                "gpt-5",
                "gpt-4.1-mini"
            ]
        );
        assert!(m[0].recommended && m.iter().filter(|x| x.recommended).count() == 1);

        // Gemini: «models/» cut, text Gemini/Gemma only, no 2.x, the newest flash recommended
        let v = json!({ "data": [
            { "id": "models/gemini-2.5-flash" }, { "id": "models/gemini-3-flash" },
            { "id": "models/gemini-3.5-flash" }, { "id": "models/gemini-3.5-pro" },
            { "id": "models/gemini-flash-latest" }, { "id": "models/gemini-3.5-flash-tts" },
            { "id": "models/gemini-embedding-001" }, { "id": "models/imagen-4" },
            { "id": "models/gemma-3-27b-it" }, { "id": "models/veo-3" },
            { "id": "models/gemini-3.5-flash-live" }
        ]});
        let m = chat_models(Provider::Gemini, parse_models(&v));
        assert_eq!(m[0].id, "gemini-3.5-flash");
        assert!(m[0].recommended);
        assert!(!ids(&m).iter().any(|i| i.contains("2.5")
            || i.contains("tts")
            || i.contains("embedding")
            || i.contains("live")));
        assert!(ids(&m).contains(&"gemma-3-27b-it"));

        // OpenRouter: free models marked, a free one recommended
        let v = json!({ "data": [
            { "id": "openai/gpt-5", "pricing": { "prompt": "0.00000125", "completion": "0.00001" } },
            { "id": "deepseek/deepseek-chat-v3.1:free", "pricing": { "prompt": "0", "completion": "0" } },
            { "id": "qwen/qwen3-coder:free" },
            { "id": "openrouter/auto-zero", "pricing": { "prompt": "0", "completion": "0" } },
            { "id": "openai/text-embedding-3-large" }
        ]});
        let m = chat_models(Provider::Openrouter, parse_models(&v));
        assert_eq!(m[0].id, "deepseek/deepseek-chat-v3.1:free");
        assert!(m[0].recommended && m[0].free);
        assert!(
            m.iter()
                .find(|x| x.id == "openrouter/auto-zero")
                .unwrap()
                .free
        );
        assert!(!m.iter().find(|x| x.id == "openai/gpt-5").unwrap().free);
        assert_eq!(m.len(), 4);

        // Together answers with a bare array and model types
        let v = json!([
            { "id": "meta-llama/Llama-3.3-70B-Instruct-Turbo", "type": "chat" },
            { "id": "BAAI/bge-large-en-v1.5", "type": "embedding" },
            { "id": "black-forest-labs/FLUX.1-schnell", "type": "image" },
            { "id": "Qwen/Qwen3-235B-A22B-Instruct", "type": "chat" }
        ]);
        let m = chat_models(Provider::Together, parse_models(&v));
        assert_eq!(
            ids(&m),
            vec![
                "meta-llama/Llama-3.3-70B-Instruct-Turbo",
                "Qwen/Qwen3-235B-A22B-Instruct"
            ]
        );

        // Anthropic: claude-opus-5-5 when the key has it
        let v = json!({ "data": [
            { "id": "claude-haiku-5-5", "type": "model" }, { "id": "claude-opus-5-5", "type": "model" },
            { "id": "claude-sonnet-5-5", "type": "model" }
        ], "has_more": false });
        let m = chat_models(Provider::Anthropic, parse_models(&v));
        assert_eq!(m[0].id, "claude-opus-5-5");
        assert_eq!(m.len(), 3);

        // Groq, Mistral, DeepSeek: their usual chat model; guards, speech and OCR out
        let raw = |list: &[&str]| {
            list.iter()
                .map(|s| (s.to_string(), false))
                .collect::<Vec<_>>()
        };
        let m = chat_models(
            Provider::Groq,
            raw(&[
                "whisper-large-v3",
                "llama-guard-4-12b",
                "llama-3.3-70b-versatile",
                "qwen/qwen3-32b",
                "playai-tts",
            ]),
        );
        assert_eq!(ids(&m), vec!["llama-3.3-70b-versatile", "qwen/qwen3-32b"]);
        let m = chat_models(
            Provider::Mistral,
            raw(&[
                "mistral-large-latest",
                "mistral-small-latest",
                "mistral-embed",
                "mistral-ocr-latest",
                "mistral-moderation-latest",
            ]),
        );
        assert_eq!(
            ids(&m),
            vec!["mistral-small-latest", "mistral-large-latest"]
        );
        let m = chat_models(
            Provider::Deepseek,
            raw(&["deepseek-reasoner", "deepseek-chat"]),
        );
        assert_eq!(m[0].id, "deepseek-chat");
        // nothing recognised: the first one; nothing at all: nothing
        let m = chat_models(Provider::Custom, raw(&["b-model", "a-model"]));
        assert!(m[0].recommended && m[0].id == "b-model");
        assert!(chat_models(Provider::Custom, vec![]).is_empty());
        assert!(parse_models(&json!({ "error": "x" })).is_empty());
    }

    #[test]
    fn natural_order_and_hints() {
        use std::cmp::Ordering::*;
        assert_eq!(natural("gemini-3.10-flash", "gemini-3.9-flash"), Greater);
        assert_eq!(natural("gpt-5", "gpt-4.1"), Greater);
        assert_eq!(natural("a", "a"), Equal);
        assert!(
            hint("HTTP 404: модель или адрес не найдены (model not found)").contains("модели нет")
        );
        assert!(hint("HTTP 401: ключ API не подошёл").contains("Ключ не подошёл"));
        assert!(hint("User location is not supported").contains("страны"));
        assert_eq!(hint("что-то ещё"), "");
        assert!(explain("HTTP 429: x".into()).starts_with("HTTP 429: x. Превышен"));
    }
}
