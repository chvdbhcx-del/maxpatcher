//! «ИИ» in the strip under a chat's header (labels.js): a draft of an answer, the chat in short, a
//! translation, a voice message as text. The page gives the messages through its title (or
//! `__hvSay`, guard.rs), the request goes from here with the key and the model of «Автоответы»,
//! and the text returns with `window.__hvAiDone`. Nothing is sent to the chat.

use crate::ai::{self, Answer, Prepared, Provider, Target};
use serde::Deserialize;
use serde_json::{json, Value};
use url::Url;

pub const TITLE_TAG: &str = "\u{2063}HVQ:";
const LINES: usize = 30;
const LINE_CHARS: usize = 1200;
/// base64 of the 10 MB the page allows, with a little room
const AUDIO_MAX: usize = 14_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Draft,
    Summary,
    Translate,
    Voice,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Line {
    pub out: bool,
    pub who: String,
    pub text: String,
}

#[derive(Debug, Deserialize)]
pub struct Job {
    pub kind: Kind,
    #[serde(default)]
    pub messages: Vec<Line>,
    #[serde(default)]
    pub mime: String,
    #[serde(default)]
    pub audio: String,
}

/// «nonce:json» of a report. The nonce goes back into the page's script: letters and digits only.
pub fn parse_report(rest: &str) -> Option<(&str, Result<Job, String>)> {
    let (nonce, json) = rest.split_once(':')?;
    if nonce.is_empty() || nonce.len() > 32 || !nonce.chars().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    let job =
        serde_json::from_str(json).map_err(|_| "Не удалось прочитать сообщения чата".to_string());
    Some((nonce, job))
}

/// Who wrote what, one message under another. The helper reads a chat, it does not take a side in it.
pub fn transcript(lines: &[Line]) -> String {
    let from = lines.len().saturating_sub(LINES);
    lines[from..]
        .iter()
        .filter(|l| !l.text.trim().is_empty())
        .map(|l| {
            let who = match (l.out, l.who.trim()) {
                (true, _) => "Я",
                (false, "") => "Собеседник",
                (false, who) => who,
            };
            let text: String = l.text.trim().chars().take(LINE_CHARS).collect();
            format!("{who}: {text}")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn system_prompt(kind: Kind, persona: &str, knowledge: &str) -> String {
    let mut s = match kind {
        Kind::Draft => "Ты помогаешь пользователю (его строки подписаны «Я») ответить в чате Max. Напиши одно сообщение, которое он мог бы отправить следующим: на языке и в тоне переписки, коротко, без markdown. Не выдумывай факты, цены и обещания. Верни только текст сообщения: без кавычек, пояснений и имени.",
        Kind::Summary => "Кратко перескажи пользователю (его строки подписаны «Я») этот чат Max на русском: о чём он, о чём договорились или что спросили, что осталось открытым. Не больше пяти коротких предложений или пунктов, простым текстом, без markdown.",
        Kind::Translate => "Переведи сообщения этого чата Max на русский. Сохрани порядок и имена: каждое сообщение с новой строки в виде «Имя: перевод». Сообщения, которые уже на русском, оставь как есть. Верни только перевод, без пояснений и markdown.",
        Kind::Voice => "Запиши словами, что сказано в этом голосовом сообщении, на языке говорящего, со знаками препинания. Верни только текст, без пояснений. Если речи нет, ответь: «Речи не слышно».",
    }
    .to_string();
    if kind == Kind::Draft {
        for (tag, text) in [("persona", persona.trim()), ("knowledge", knowledge.trim())] {
            if !text.is_empty() {
                s.push_str(&format!("\n\n<{tag}>\n{text}\n</{tag}>"));
            }
        }
    }
    s
}

/// The request for a text task, and a plainer one if the server refuses the first.
fn text_request(t: &Target, system: &str, chat: String) -> Result<(Prepared, Prepared), String> {
    let (mut full, plain) = ai::prepare(t, system, &[("user", chat)])?;
    if let Some(o) = full.body.as_object_mut() {
        o.remove("response_format"); // the auto-reply's JSON: here the answer is plain text
    }
    Ok((full, plain))
}

/// A voice message goes to Gemini's own API: the other services take no Ogg sound in a chat request.
fn voice_request(t: &Target, job: &Job) -> Result<Prepared, String> {
    if t.provider != Provider::Gemini {
        return Err(
            "Голосовые расшифровывает только Gemini: выберите его в «Автоответах» и добавьте ключ"
                .into(),
        );
    }
    if job.audio.is_empty() || job.audio.len() > AUDIO_MAX {
        return Err("Голосовое пустое или слишком длинное".into());
    }
    let mime = if job.mime.starts_with("audio/") {
        job.mime.as_str()
    } else {
        "audio/ogg"
    };
    let model = t.model.trim().trim_start_matches("models/");
    if model.is_empty()
        || !model
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
    {
        return Err("Не указана модель ИИ".into());
    }
    let url = Url::parse(&format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    ))
    .map_err(|e| e.to_string())?;
    Ok(Prepared {
        url,
        headers: vec![("x-goog-api-key", t.key.trim().to_string())],
        body: json!({
            "systemInstruction": { "parts": [{ "text": system_prompt(Kind::Voice, "", "") }] },
            "contents": [{ "role": "user", "parts": [{ "inlineData": { "mimeType": mime, "data": job.audio } }] }],
            "generationConfig": { "temperature": 0.1 }
        }),
    })
}

fn voice_text(v: &Value) -> Result<String, String> {
    let c = &v["candidates"][0];
    if c["finishReason"] == "MAX_TOKENS" {
        return Err("ответ ИИ обрезан по длине".into());
    }
    let text: String = c["content"]["parts"]
        .as_array()
        .map(|p| {
            p.iter()
                .filter(|p| p["thought"] != true)
                .filter_map(|p| p["text"].as_str())
                .collect()
        })
        .unwrap_or_default();
    match text.trim() {
        "" => Err("ИИ вернул пустой ответ".into()),
        t => Ok(t.to_string()),
    }
}

/// The whole round: request, answer, text.
pub fn run(
    t: &Target,
    persona: &str,
    knowledge: &str,
    job: &Job,
    socks_port: Option<u16>,
) -> Result<String, String> {
    if t.key.trim().is_empty() && !t.provider.keyless() {
        return Err("Сначала добавьте ключ ИИ: раздел «Автоответы»".into());
    }
    if job.kind == Kind::Voice {
        let p = voice_request(t, job)?;
        return voice_text(&ai::send(&p, &p, t.key, socks_port)?);
    }
    let chat = transcript(&job.messages);
    if chat.is_empty() {
        return Err("В этом чате не нашлось сообщений с текстом".into());
    }
    let (p, plain) = text_request(t, &system_prompt(job.kind, persona, knowledge), chat)?;
    match ai::parse(t.provider, &ai::send(&p, &plain, t.key, socks_port)?)? {
        Answer::Text(text) => Ok(text),
        Answer::Refusal => Err("ИИ отказался отвечать по этому чату".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(out: bool, who: &str, text: &str) -> Line {
        Line {
            out,
            who: who.into(),
            text: text.into(),
        }
    }

    fn gemini() -> Target<'static> {
        Target {
            provider: Provider::Gemini,
            base_url: "",
            model: "gemini-flash-latest",
            key: "AIza-key",
        }
    }

    #[test]
    fn a_report_of_the_page_is_read() {
        let (n, job) = parse_report(
            r#"ab12:{"kind":"draft","messages":[{"out":false,"who":"Анна","text":"Привет"}]}"#,
        )
        .unwrap();
        let job = job.unwrap();
        assert_eq!((n, job.kind), ("ab12", Kind::Draft));
        assert_eq!(transcript(&job.messages), "Анна: Привет");
        assert!(parse_report("ab');alert(1);//:{}").is_none());
        assert!(parse_report("ab12:{").unwrap().1.is_err());
    }

    #[test]
    fn the_transcript_keeps_the_last_messages() {
        let mut l: Vec<Line> = (0..40)
            .map(|i| line(i % 2 == 0, "", &format!("m{i}")))
            .collect();
        l.push(line(false, "", "  "));
        let t = transcript(&l);
        assert!(t.starts_with("Собеседник: m11\nЯ: m12"));
        assert!(t.ends_with("Собеседник: m39"));
        let long = transcript(&[line(false, "А", &"я".repeat(5000))]);
        assert_eq!(long.chars().count(), LINE_CHARS + 3);
    }

    #[test]
    fn a_text_request_asks_for_plain_text() {
        let (p, _) = text_request(&gemini(), "sys", "Анна: Привет".into()).unwrap();
        assert!(p.body.get("response_format").is_none());
        assert_eq!(p.body["messages"][1]["content"], "Анна: Привет");
        assert!(system_prompt(Kind::Draft, "Мастер", "").contains("<persona>\nМастер"));
        assert!(!system_prompt(Kind::Summary, "Мастер", "").contains("Мастер"));
    }

    #[test]
    fn a_voice_message_goes_to_gemini_only() {
        let job = Job {
            kind: Kind::Voice,
            messages: vec![],
            mime: "audio/ogg".into(),
            audio: "T2dn".into(),
        };
        let p = voice_request(&gemini(), &job).unwrap();
        assert!(p
            .url
            .as_str()
            .ends_with("/models/gemini-flash-latest:generateContent"));
        assert_eq!(
            p.body["contents"][0]["parts"][0]["inlineData"]["data"],
            "T2dn"
        );
        let other = Target {
            provider: Provider::Openai,
            ..gemini()
        };
        assert!(voice_request(&other, &job).is_err());
        let v =
            json!({ "candidates": [{ "content": { "parts": [{ "text": "Буду в пять. " }] } }] });
        assert_eq!(voice_text(&v).unwrap(), "Буду в пять.");
        assert!(voice_text(&json!({})).is_err());
    }
}
