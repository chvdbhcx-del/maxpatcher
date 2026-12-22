package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/**
 * «ИИ» in the strip under a chat's header (hivomax/src/labels.js): a draft of an answer, the chat in short, a
 * translation, a voice message as text. The page gives the messages through its title (or `__hvSay`, guard.js), the
 * request goes from here with the key and the model of «Автоответы», the text returns with `window.__hvAiDone`.
 * Nothing is sent to the chat. The Android port of hivomax/src/aihelp.rs.
 */
object AiHelp {
    const val TITLE_TAG = "\u2063HVQ:"
    private const val LINES = 30
    private const val LINE_CHARS = 1200
    private const val AUDIO_MAX = 14_000_000

    enum class Kind { DRAFT, SUMMARY, TRANSLATE, VOICE }

    /** «nonce:json» of a report; null = not ours. The nonce goes back into the page's script: letters and digits only. */
    fun parseReport(rest: String): Pair<String, JSONObject?>? {
        val nonce = rest.substringBefore(':', "")
        if (nonce.isEmpty() || nonce.length > 32 || !nonce.all { it in '0'..'9' || it in 'a'..'z' || it in 'A'..'Z' }) return null
        return nonce to runCatching { JSONObject(rest.substring(nonce.length + 1)) }.getOrNull()
    }

    fun kindOf(job: JSONObject): Kind? = Kind.entries.firstOrNull { it.name.lowercase() == job.optString("kind") }

    /** Who wrote what, one message under another. The helper reads a chat, it does not take a side in it. */
    fun transcript(messages: JSONArray?): String {
        val all = (0 until (messages?.length() ?: 0)).mapNotNull { messages?.optJSONObject(it) }
        return all.takeLast(LINES).mapNotNull { m ->
            val text = m.optString("text").trim()
            if (text.isEmpty()) return@mapNotNull null
            val who = if (m.optBoolean("out")) "Я" else m.optString("who").trim().ifEmpty { "Собеседник" }
            "$who: ${text.take(LINE_CHARS)}"
        }.joinToString("\n")
    }

    fun systemPrompt(kind: Kind, persona: String, knowledge: String): String = buildString {
        append(
            when (kind) {
                Kind.DRAFT -> "Ты помогаешь пользователю (его строки подписаны «Я») ответить в чате Max. Напиши одно сообщение, которое он мог бы отправить следующим: на языке и в тоне переписки, коротко, без markdown. Не выдумывай факты, цены и обещания. Верни только текст сообщения: без кавычек, пояснений и имени."
                Kind.SUMMARY -> "Кратко перескажи пользователю (его строки подписаны «Я») этот чат Max на русском: о чём он, о чём договорились или что спросили, что осталось открытым. Не больше пяти коротких предложений или пунктов, простым текстом, без markdown."
                Kind.TRANSLATE -> "Переведи сообщения этого чата Max на русский. Сохрани порядок и имена: каждое сообщение с новой строки в виде «Имя: перевод». Сообщения, которые уже на русском, оставь как есть. Верни только перевод, без пояснений и markdown."
                Kind.VOICE -> "Запиши словами, что сказано в этом голосовом сообщении, на языке говорящего, со знаками препинания. Верни только текст, без пояснений. Если речи нет, ответь: «Речи не слышно»."
            },
        )
        if (kind == Kind.DRAFT) {
            if (persona.isNotBlank()) append("\n\n<persona>\n").append(persona.trim()).append("\n</persona>")
            if (knowledge.isNotBlank()) append("\n\n<knowledge>\n").append(knowledge.trim()).append("\n</knowledge>")
        }
    }

    /** The request for a text task, and a plainer one if the server refuses the first. */
    fun textRequest(t: Ai.Target, system: String, chat: String): Pair<Ai.Prepared, Ai.Prepared> {
        val r = Ai.prepare(t, system, listOf("user" to chat))
        r.first.body?.remove("response_format") // the auto-reply's JSON: here the answer is plain text
        return r
    }

    /** A voice message goes to Gemini's own API: the other services take no Ogg sound in a chat request. */
    fun voiceRequest(t: Ai.Target, job: JSONObject): Ai.Prepared {
        if (t.provider != Ai.Provider.GEMINI) throw Ai.AiError("Голосовые расшифровывает только Gemini: выберите его в «Автоответах» и добавьте ключ")
        val audio = job.optString("audio")
        if (audio.isEmpty() || audio.length > AUDIO_MAX) throw Ai.AiError("Голосовое пустое или слишком длинное")
        val mime = job.optString("mime").takeIf { it.startsWith("audio/") } ?: "audio/ogg"
        val model = t.model.trim().removePrefix("models/")
        if (!Regex("[A-Za-z0-9._-]+").matches(model)) throw Ai.AiError("Не указана модель ИИ")
        fun parts(o: JSONObject) = JSONObject().put("parts", JSONArray().put(o))
        val body = JSONObject()
            .put("systemInstruction", parts(JSONObject().put("text", systemPrompt(Kind.VOICE, "", ""))))
            .put("contents", JSONArray().put(parts(JSONObject().put("inlineData", JSONObject().put("mimeType", mime).put("data", audio))).put("role", "user")))
            .put("generationConfig", JSONObject().put("temperature", 0.1))
        return Ai.Prepared("https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent", listOf("x-goog-api-key" to t.key.trim()), body)
    }

    fun voiceText(v: JSONObject): String {
        val c = v.optJSONArray("candidates")?.optJSONObject(0) ?: JSONObject()
        if (c.optString("finishReason") == "MAX_TOKENS") throw Ai.AiError("ответ ИИ обрезан по длине")
        val parts = c.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
        val text = (0 until parts.length()).mapNotNull { parts.optJSONObject(it) }
            .filter { !it.optBoolean("thought") }.joinToString("") { it.optString("text") }.trim()
        if (text.isEmpty()) throw Ai.AiError("ИИ вернул пустой ответ")
        return text
    }

    /** The whole round: request, answer, text. On a worker thread only. */
    fun run(t: Ai.Target, persona: String, knowledge: String, job: JSONObject): String {
        val kind = kindOf(job) ?: throw Ai.AiError("Не удалось прочитать сообщения чата")
        if (t.key.isBlank() && !t.provider.keyless) throw Ai.AiError("Сначала добавьте ключ ИИ: раздел «Автоответы»")
        if (kind == Kind.VOICE) {
            val p = voiceRequest(t, job)
            return voiceText(AiNet.send(p, p, t.key, t.provider.title))
        }
        val chat = transcript(job.optJSONArray("messages"))
        if (chat.isEmpty()) throw Ai.AiError("В этом чате не нашлось сообщений с текстом")
        val (p, plain) = textRequest(t, systemPrompt(kind, persona, knowledge), chat)
        return when (val a = Ai.parse(t.provider, AiNet.send(p, plain, t.key, t.provider.title))) {
            is Ai.Answer.Text -> a.text
            is Ai.Answer.Refusal -> throw Ai.AiError("ИИ отказался отвечать по этому чату")
        }
    }
}
