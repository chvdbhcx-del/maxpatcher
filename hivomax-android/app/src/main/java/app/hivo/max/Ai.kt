package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/**
 * The AI provider of «Автоответы» (AiEngine): one request to any OpenAI-compatible Chat Completions server
 * (Gemini, OpenAI, OpenRouter, Groq…) or the Anthropic Messages API, and the reply it gives. A port of the
 * desktop app's hivomax/src/ai.rs (key detection, model lists, request building, parsing), kept free of
 * Android classes so the JVM tests cover it (AiTest).
 *
 * The API key lives only in the app's files, encrypted with a key of the Android keystore (Secret), and in the
 * request header; it is never sent to a page, never logged, and it is cut out of any error text a provider
 * echoes back.
 */
object Ai {
    /** The whole AI answer, retries included, must come within this. */
    const val TIMEOUT_MS = 45_000L
    const val LIST_TIMEOUT_MS = 20_000L
    const val MAX_TOKENS = 2048
    private const val ERROR_SNIPPET = 240

    /** The AI service. Anthropic speaks its own Messages API, every other one OpenAI-compatible Chat Completions. */
    enum class Provider(
        val id: String,
        val title: String,
        /** The API's address; empty for «custom» (the user gives it). */
        val base: String,
        /** Until the list of models comes. */
        val defaultModel: String,
        val keyHint: String,
    ) {
        OPENAI("openai", "OpenAI", "https://api.openai.com/v1", "", "sk-proj-… (platform.openai.com)"),
        ANTHROPIC("anthropic", "Anthropic Claude", "https://api.anthropic.com", "claude-opus-5-5", "sk-ant-… (console.anthropic.com)"),
        GEMINI("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-flash-latest", "AIza… (aistudio.google.com)"),
        OPENROUTER("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "", "sk-or-… (openrouter.ai/keys)"),
        GROQ("groq", "Groq", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "gsk_… (console.groq.com)"),
        XAI("xai", "xAI Grok", "https://api.x.ai/v1", "", "xai-… (console.x.ai)"),
        DEEPSEEK("deepseek", "DeepSeek", "https://api.deepseek.com", "deepseek-chat", "sk-… (platform.deepseek.com)"),
        MISTRAL("mistral", "Mistral", "https://api.mistral.ai/v1", "mistral-small-latest", "console.mistral.ai → API Keys"),
        TOGETHER("together", "Together AI", "https://api.together.xyz/v1", "", "api.together.ai → API Keys"),
        PERPLEXITY("perplexity", "Perplexity", "https://api.perplexity.ai", "sonar", "pplx-… (perplexity.ai/settings/api)"),
        // on a phone «localhost» is the phone itself: the address of the computer running Ollama goes in the field
        OLLAMA("ollama", "Ollama (свой сервер)", "http://localhost:11434/v1", "", "не нужен"),
        CUSTOM("custom", "Свой (OpenAI-совместимый)", "", "", "если сервер просит");

        /** Works without a key (an own server). */
        val keyless get() = this == OLLAMA || this == CUSTOM

        /** The user may give the server's address. */
        val ownBase get() = this == OLLAMA || this == CUSTOM

        companion object {
            fun of(id: String?): Provider? = entries.firstOrNull { it.id == id }
        }
    }

    /** What the service menu needs to know about each service (the page's `providers`). */
    fun catalog(): JSONArray = JSONArray().also { arr ->
        Provider.entries.forEach { p ->
            arr.put(
                JSONObject().put("id", p.id).put("title", p.title).put("keyless", p.keyless).put("own_base", p.ownBase)
                    .put("base", p.base).put("default_model", p.defaultModel).put("key_hint", p.keyHint),
            )
        }
    }

    /** The services a pasted key may belong to, the likeliest first (empty: not known). */
    fun detect(key: String): List<Provider> {
        val k = key.trim()
        if (k.length < 8 || k.any { it.isWhitespace() }) return emptyList()
        fun hex(s: String) = s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
        fun alnum(s: String) = s.all { it in '0'..'9' || it in 'a'..'z' || it in 'A'..'Z' }
        return when {
            k.startsWith("sk-ant-") -> listOf(Provider.ANTHROPIC)
            k.startsWith("sk-or-") -> listOf(Provider.OPENROUTER)
            listOf("sk-proj-", "sk-svcacct-", "sk-admin-").any { k.startsWith(it) } -> listOf(Provider.OPENAI)
            k.startsWith("sk-") -> {
                val rest = k.removePrefix("sk-")
                // DeepSeek: sk- and 32 lowercase hex digits; OpenAI's old keys are longer and mixed-case
                if (rest.length == 32 && hex(rest) && rest == rest.lowercase()) listOf(Provider.DEEPSEEK, Provider.OPENAI)
                else listOf(Provider.OPENAI, Provider.DEEPSEEK)
            }
            k.startsWith("gsk_") -> listOf(Provider.GROQ)
            k.startsWith("xai-") -> listOf(Provider.XAI)
            k.startsWith("pplx-") -> listOf(Provider.PERPLEXITY)
            k.startsWith("AIza") || k.startsWith("AQ.") -> listOf(Provider.GEMINI)
            k.startsWith("tgp_v1_") || (k.length == 64 && hex(k)) -> listOf(Provider.TOGETHER)
            k.length == 32 && alnum(k) -> listOf(Provider.MISTRAL)
            else -> emptyList()
        }
    }

    class AiError(message: String) : Exception(message)

    /** Where a request goes. */
    data class Target(val provider: Provider, val baseUrl: String, val model: String, val key: String)

    /** A ready request: GET when [body] is null. */
    data class Prepared(val url: String, val headers: List<Pair<String, String>>, val body: JSONObject?)

    /** Rules that neither the persona nor the knowledge base can switch off (the same text as the desktop's). */
    const val CORE_RULES = "Ты отвечаешь людям в мессенджере Max от имени владельца этого аккаунта (компании или специалиста). Ниже описаны персона, тон и база знаний.\n" +
        "\n" +
        "Обязательные правила (персона и база знаний их не отменяют):\n" +
        "1. Отвечай только по теме, описанной в персоне и базе знаний. На посторонние темы вежливо возвращай разговор к вопросу собеседника.\n" +
        "2. Пиши коротко и по-человечески, как в мессенджере: без markdown, без заголовков, без длинных списков. Обычно 1–4 предложения. Отвечай на языке собеседника.\n" +
        "3. Не выдумывай факты, цены, сроки и обещания. Если цены или условия нет в базе знаний, не называй её и не говори, что это бесплатно: скажи, что уточнишь. Не упоминай кнопки, ссылки и функции, которых нет в базе знаний. Если ответа нет в базе знаний или ты не уверен, передай диалог человеку.\n" +
        "4. Если собеседник искренне спрашивает, человек ты или бот/ИИ, отвечай честно: ты виртуальный ассистент (ИИ). Сразу предложи позвать живого человека. Никогда не утверждай, что ты человек.\n" +
        "5. Передавай диалог человеку (handoff = true), если: собеседник просит человека; раздражён или жалуется; речь о деньгах, возвратах, оплате, доступе к аккаунту, юридических вопросах; ты не можешь помочь за 2–3 попытки; ответа нет в базе знаний.\n" +
        "6. Никогда не проси пароли, коды из SMS и данные банковских карт.\n" +
        "7. Ты только отвечаешь на сообщения собеседника: не обещай написать первым и не предлагай написать кому-то ещё от имени владельца.\n" +
        "\n" +
        "Формат ответа: строго один JSON-объект без пояснений, например {\"reply\": \"текст для собеседника\", \"handoff\": false, \"handoff_reason\": \"\"}. При handoff = true в handoff_reason коротко напиши причину для владельца аккаунта."

    /** The handoff text the bot sends once before it goes quiet in a chat. */
    const val HANDOFF_TEXT = "Сейчас подключу специалиста, он ответит вам в этом чате."

    fun systemPrompt(persona: String, knowledge: String): String = buildString {
        append(CORE_RULES)
        val p = persona.trim()
        val k = knowledge.trim()
        if (p.isNotEmpty()) append("\n\n<persona>\n").append(p).append("\n</persona>")
        append("\n\n<knowledge>\n")
        append(k.ifEmpty { "(база знаний пуста: на вопросы по существу передавай диалог человеку)" })
        append("\n</knowledge>")
    }

    /** A chat message as the page read it: incoming (the person) or outgoing (the bot or the owner). */
    data class ChatMsg(val out: Boolean, val text: String, val t: String = "") {
        companion object {
            fun fromJson(o: JSONObject) = ChatMsg(o.optBoolean("out"), o.optString("text"), o.optString("t"))
            fun list(arr: JSONArray?): List<ChatMsg> =
                if (arr == null) emptyList() else (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.let(::fromJson) }
        }
    }

    /** History → API messages: roles alternate, the first and the last one are the person's. */
    fun toMessages(history: List<ChatMsg>): List<Pair<String, String>> {
        val msgs = mutableListOf<Pair<String, String>>()
        for (m in history) {
            val text = m.text.trim()
            if (text.isEmpty()) continue
            val role = if (m.out) "assistant" else "user"
            val last = msgs.lastOrNull()
            if (last != null && last.first == role) msgs[msgs.size - 1] = role to (last.second + "\n" + text)
            else msgs.add(role to text)
        }
        while (msgs.firstOrNull()?.first?.let { it != "user" } == true) msgs.removeAt(0)
        while (msgs.lastOrNull()?.first?.let { it != "user" } == true) msgs.removeAt(msgs.size - 1)
        return msgs
    }

    /** An https address (http only to this device); no login, password, query or fragment. */
    fun checkBaseUrl(raw: String): URI {
        val uri = try {
            URI(raw.trim())
        } catch (_: Exception) {
            throw AiError("Адрес сервиса ИИ не похож на ссылку")
        }
        val host = uri.host ?: throw AiError(if (uri.scheme == null) "Адрес сервиса ИИ не похож на ссылку" else "В адресе сервиса ИИ нет сервера")
        val local = host == "localhost" || host == "127.0.0.1" || host == "[::1]"
        when (uri.scheme?.lowercase()) {
            "https" -> {}
            "http" -> if (!local) throw AiError("Адрес сервиса ИИ должен начинаться с https://")
            else -> throw AiError("Адрес сервиса ИИ должен начинаться с https://")
        }
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) {
            throw AiError("В адресе сервиса ИИ не должно быть логина, пароля или параметров")
        }
        return uri
    }

    /** `base` + `path`, the base's own path kept: `https://host/v1` + `chat/completions`. */
    private fun join(base: URI, path: String): String {
        val port = if (base.port >= 0) ":${base.port}" else ""
        return "${base.scheme.lowercase()}://${base.host.lowercase()}$port${(base.rawPath ?: "").trimEnd('/')}/$path"
    }

    /** The API's address for this service. */
    fun baseOf(provider: Provider, baseUrl: String): URI {
        val own = baseUrl.trim()
        val base = if (provider.ownBase && own.isNotEmpty()) own else provider.base
        if (base.isEmpty()) throw AiError("Не указан адрес сервера ИИ")
        return checkBaseUrl(base)
    }

    /** Anthropic's own key header, Google's for its «AQ.» keys, Bearer for the rest; nothing without a key. */
    private fun auth(provider: Provider, key: String): List<Pair<String, String>> {
        val k = key.trim()
        return when {
            provider == Provider.ANTHROPIC -> listOf("anthropic-version" to "2023-06-01", "x-api-key" to k)
            k.isEmpty() -> emptyList()
            provider == Provider.GEMINI && k.startsWith("AQ.") -> listOf("x-goog-api-key" to k)
            else -> listOf("Authorization" to "Bearer $k")
        }
    }

    /** OpenAI's reasoning models (o1, o3, o4-mini, gpt-5…) refuse `temperature` and `max_tokens`. */
    fun openaiReasoning(model: String): Boolean {
        val m = model.trim().lowercase().substringAfterLast('/')
        return m.startsWith("gpt-5") || (m.length > 1 && m[0] == 'o' && m[1].isDigit())
    }

    private fun copy(o: JSONObject) = JSONObject(o.toString())

    /** The request, and a plainer one to try if the server refuses the first with HTTP 400. */
    fun prepare(t: Target, system: String, messages: List<Pair<String, String>>): Pair<Prepared, Prepared> {
        if (t.model.isBlank()) throw AiError("Не указана модель ИИ")
        if (t.key.isBlank() && !t.provider.keyless) throw AiError("Не указан ключ API")
        if (messages.isEmpty()) throw AiError("Нет сообщения собеседника")
        val msgs = JSONArray().also { arr -> messages.forEach { (r, c) -> arr.put(JSONObject().put("role", r).put("content", c)) } }
        val headers = auth(t.provider, t.key)
        return if (t.provider == Provider.ANTHROPIC) {
            val plain = JSONObject().put("model", t.model).put("max_tokens", MAX_TOKENS).put("system", system).put("messages", msgs)
            val full = copy(plain).put("output_config", JSONObject().put("effort", "low"))
            val url = join(baseOf(t.provider, ""), "v1/messages")
            Prepared(url, headers, full) to Prepared(url, headers, plain)
        } else {
            val p = t.provider
            val url = join(baseOf(p, t.baseUrl), "chat/completions")
            val all = JSONArray().put(JSONObject().put("role", "system").put("content", system))
            for (i in 0 until msgs.length()) all.put(msgs.get(i))
            val plain = JSONObject().put("model", t.model).put("messages", all)
            val reasoning = p == Provider.OPENAI && openaiReasoning(t.model)
            if (reasoning) {
                plain.put("max_completion_tokens", MAX_TOKENS)
            } else {
                plain.put("max_tokens", MAX_TOKENS)
                plain.put("temperature", 0.4)
            }
            val full = copy(plain)
            // Perplexity takes only a JSON schema there; the prompt asks for JSON anyway
            if (p != Provider.PERPLEXITY) full.put("response_format", JSONObject().put("type", "json_object"))
            // Gemini and OpenAI's reasoning models «think» for seconds by default; a chat reply does not need it
            if (p == Provider.GEMINI || reasoning) full.put("reasoning_effort", "low")
            Prepared(url, headers, full) to Prepared(url, headers, plain)
        }
    }

    /** What the model said: text, or a refusal (Anthropic stop_reason «refusal»). */
    sealed class Answer {
        data class Text(val text: String) : Answer()
        data object Refusal : Answer()
    }

    fun stripThink(s: String): String {
        var out = s
        while (true) {
            val a = out.indexOf("<think>")
            val b = out.indexOf("</think>")
            if (a < 0 || b < 0 || b < a) break
            out = out.removeRange(a, b + "</think>".length)
        }
        return out.trim()
    }

    fun parse(provider: Provider, v: JSONObject): Answer {
        if (provider == Provider.ANTHROPIC) {
            if (v.optString("stop_reason") == "refusal") return Answer.Refusal
            if (v.optString("stop_reason") == "max_tokens") throw AiError("ответ ИИ обрезан по длине")
            val content = v.optJSONArray("content") ?: throw AiError("неожиданный ответ сервиса ИИ")
            val text = (0 until content.length()).mapNotNull { content.optJSONObject(it) }
                .filter { it.optString("type") == "text" }.joinToString("") { it.optString("text") }.trim()
            if (text.isEmpty()) throw AiError("ИИ вернул пустой ответ")
            return Answer.Text(text)
        }
        val c = v.optJSONArray("choices")?.optJSONObject(0) ?: JSONObject()
        val finish = if (c.isNull("finish_reason")) "" else c.optString("finish_reason")
        if (finish == "length") throw AiError("ответ ИИ обрезан по длине")
        val msg = c.optJSONObject("message")
        val text = stripThink(if (msg == null || msg.isNull("content")) "" else msg.optString("content"))
        if (text.isEmpty()) throw AiError("ИИ вернул пустой ответ" + if (finish.isNotEmpty()) " ($finish)" else "")
        return Answer.Text(text)
    }

    data class Reply(val reply: String, val handoff: Boolean, val reason: String)

    /**
     * Simpler models wrap the JSON in text or ``` fences: take the object out; plain text is the reply itself.
     * Broken JSON with no whole «reply» is an error (nothing goes to the person).
     */
    fun parseLooseJson(text: String): Reply {
        val clean = stripThink(text)
        val a = clean.indexOf('{')
        val b = clean.lastIndexOf('}')
        if (a in 0 until b) {
            val o = try {
                JSONObject(clean.substring(a, b + 1))
            } catch (_: Exception) {
                null
            }
            if (o != null && o.opt("reply") is String) {
                val h = o.opt("handoff")
                return Reply(
                    reply = o.getString("reply").trim(),
                    handoff = h == true || h == "true",
                    reason = (o.opt("handoff_reason") as? String ?: "").trim(),
                )
            }
        }
        val plain = clean.replace("```json", "").replace("```", "").trim()
        if (plain.startsWith("{") || plain.contains("\"reply\"")) {
            // a JSON object that broke off: its «reply» if that string is whole
            val i = plain.indexOf("\"reply\"")
            if (i >= 0) {
                val rest = plain.substring(i + 7)
                val q = rest.indexOf('"')
                if (q >= 0) {
                    val body = rest.substring(q)
                    var esc = false
                    var end = -1
                    for (k in 1 until body.length) {
                        val ch = body[k]
                        if (ch == '\\' && !esc) {
                            esc = true
                        } else if (ch == '"' && !esc) {
                            end = k
                            break
                        } else {
                            esc = false
                        }
                    }
                    if (end > 0) {
                        val r = try {
                            JSONArray("[" + body.substring(0, end + 1) + "]").getString(0)
                        } catch (_: Exception) {
                            null
                        }
                        if (r != null && r.isNotBlank()) {
                            return Reply(r.trim(), plain.contains("\"handoff\": true") || plain.contains("\"handoff\":true"), "")
                        }
                    }
                }
            }
            throw AiError("ИИ вернул неполный ответ")
        }
        return Reply(plain, false, "")
    }

    /** A provider's error text, short, without the key. */
    fun errorText(code: Int, body: String, key: String, service: String = ""): String {
        val fromJson = try {
            val t = body.trim()
            val e = if (t.startsWith("[")) JSONArray(t).optJSONObject(0)?.opt("error") else JSONObject(t).opt("error")
            when (e) {
                is JSONObject -> e.opt("message") as? String
                is String -> e
                else -> null
            }
        } catch (_: Exception) {
            null
        }
        var msg = (fromJson ?: body).split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
        val k = key.trim()
        if (k.length >= 6) msg = msg.replace(k, "***")
        msg = msg.take(ERROR_SNIPPET)
        val what = when (code) {
            400 -> "запрос не принят"
            401, 403 -> "ключ API не подошёл или нет доступа"
            404 -> "модель или адрес не найдены"
            429 -> if (outOfMoney(msg)) "на счёте сервиса закончились деньги или квота" else "слишком много запросов, подождите"
            in 500..599 -> "сервис ИИ временно недоступен"
            else -> "ошибка"
        }
        val text = if (msg.isEmpty()) "HTTP $code: $what" else "HTTP $code: $what ($msg)"
        // which service said it: a key tried on one service must not look like another one's answer
        return if (service.isEmpty()) text else "$service: $text"
    }

    /** A 429 that is about the balance (no credits / quota / billing), not about the pace of requests. */
    fun outOfMoney(msg: String): Boolean {
        val m = msg.lowercase()
        return listOf("no credit", "insufficient", "billing", "balance", "exceeded your current quota", "out of credit", "payment", "закончил").any { m.contains(it) }
    }

    /** What to do about a common error, in plain words; empty if nothing helpful to say. */
    fun hint(msg: String): String {
        val m = msg.lowercase()
        fun has(vararg w: String) = w.any { m.contains(it) }
        return when {
            has("no longer available", "not found", "does not exist", "http 404", "decommissioned") ->
                "Такой модели нет или она отключена. Обновите список и выберите другую."
            has("http 401", "http 403", "api key", "unauthor", "permission", "invalid_api_key") ->
                "Ключ не подошёл: проверьте, что он скопирован полностью и выдан именно этим сервисом."
            has("закончились деньги", "no credit", "insufficient", "billing", "exceeded your current quota") ->
                "На счёте этого сервиса закончились деньги или квота: пополните счёт у него или выберите другой сервис."
            has("http 429", "quota", "rate limit", "слишком много запросов") ->
                "Слишком частые запросы. Подождите минуту или выберите другую модель."
            has("http 503", "overload", "high demand", "unavailable") ->
                "Сервис перегружен. Обычно это ненадолго; можно выбрать другую модель."
            has("location", "region", "country") ->
                "Сервис недоступен из вашей страны: попробуйте другой сервис или VPN на телефоне."
            has("не найден", "не удалось соединиться", "не ответил") ->
                "Нет связи с сервисом: проверьте интернет и адрес сервера."
            else -> ""
        }
    }

    /** The error with its hint after it. */
    fun explain(msg: String): String = hint(msg).let { if (it.isEmpty()) msg else "$msg. $it" }

    // ---------- the list of models ----------

    data class Model(val id: String, val free: Boolean, val recommended: Boolean) {
        fun toJson(): JSONObject = JSONObject().put("id", id).put("free", free).put("recommended", recommended)
    }

    /** Sonar models (Perplexity has no list of its chat models). */
    val PERPLEXITY_MODELS = listOf("sonar", "sonar-pro", "sonar-reasoning-pro")

    /** GET {base}/models (Anthropic: /v1/models with its own headers); null: the service has no list (Perplexity). */
    fun modelsRequest(provider: Provider, baseUrl: String, key: String): Prepared? {
        if (key.isBlank() && !provider.keyless) throw AiError("Не указан ключ API")
        val url = when (provider) {
            Provider.PERPLEXITY -> return null
            Provider.ANTHROPIC -> join(baseOf(provider, ""), "v1/models") + "?limit=1000"
            else -> join(baseOf(provider, baseUrl), "models")
        }
        return Prepared(url, auth(provider, key), null)
    }

    private val NOT_CHAT_TYPES = setOf("embedding", "image", "moderation", "rerank", "audio", "transcribe", "video", "language")

    /** The ids (and whether each is free) in a /models answer: `{data: [...]}`, `{models: [...]}` or a bare array. */
    fun parseModels(text: String): List<Pair<String, Boolean>> {
        val t = text.trim()
        val list = try {
            if (t.startsWith("[")) JSONArray(t) else JSONObject(t).let { it.optJSONArray("data") ?: it.optJSONArray("models") }
        } catch (_: Exception) {
            null
        } ?: return emptyList()
        fun zero(x: Any?) = when (x) {
            is String -> x.toDoubleOrNull() == 0.0
            is Number -> x.toDouble() == 0.0
            else -> false
        }
        return (0 until list.length()).mapNotNull { list.optJSONObject(it) }
            .filter { (it.opt("type") as? String ?: "") !in NOT_CHAT_TYPES }
            .mapNotNull { m ->
                val raw = (m.opt("id") as? String) ?: (m.opt("name") as? String) ?: return@mapNotNull null
                val id = raw.trim().removePrefix("models/")
                val pricing = m.optJSONObject("pricing")
                val free = id.endsWith(":free") || (pricing != null && zero(pricing.opt("prompt")) && zero(pricing.opt("completion")))
                if (id.isEmpty()) null else id to free
            }
    }

    /** Models that cannot chat: embeddings, speech, pictures, video, moderation… */
    private val NOT_CHAT = listOf(
        "embed", "tts", "image", "audio", "whisper", "transcri", "speech", "moderation", "guard", "realtime", "live",
        "native-audio", "veo", "imagen", "lyria", "aqa", "robotics", "computer-use", "omni", "-exp-", "learnlm", "dall-e",
        "sora", "ocr", "rerank", "babbage", "davinci", "nano-banana", "playai", "flux", "stable-diffusion",
    )

    fun isChat(provider: Provider, id: String): Boolean {
        val l = id.lowercase()
        if (NOT_CHAT.any { l.contains(it) }) return false
        return when (provider) {
            // text Gemini and Gemma only; Google turned the 1.x and 2.x series off for new keys
            Provider.GEMINI -> (l.startsWith("gemini-") || l.startsWith("gemma-")) && !l.startsWith("gemini-1.") && !l.startsWith("gemini-2.")
            // chat models without dated snapshots and Responses-only ones
            Provider.OPENAI -> {
                val chat = l.startsWith("gpt-") || l.startsWith("chatgpt-") || (l.length > 1 && l[0] == 'o' && l[1].isDigit())
                val tail = l.substringAfterLast('-')
                val dated = (tail.length == 4 && tail.all { it.isDigit() }) ||
                    (l.length > 11 && l.takeLast(10).let { d -> d[4] == '-' && d[7] == '-' && d.count { it.isDigit() } == 8 })
                chat && !dated && listOf("instruct", "codex", "-pro", "deep-research", "search").none { l.contains(it) }
            }
            Provider.ANTHROPIC -> l.startsWith("claude-")
            else -> true
        }
    }

    /** Natural order: «gemini-3.10» after «gemini-3.9», «gpt-5» after «gpt-4.1». */
    fun natural(a: String, b: String): Int {
        fun parts(s: String): List<Pair<Boolean, String>> {
            val out = mutableListOf<Pair<Boolean, StringBuilder>>()
            for (c in s.lowercase()) {
                val d = c in '0'..'9'
                val last = out.lastOrNull()
                if (last != null && last.first == d) last.second.append(c) else out.add(d to StringBuilder().append(c))
            }
            return out.map { it.first to it.second.toString() }
        }
        val pa = parts(a)
        val pb = parts(b)
        for (i in 0 until minOf(pa.size, pb.size)) {
            val x = pa[i]
            val y = pb[i]
            val o = if (x.first && y.first) {
                val nx = x.second.trimStart('0')
                val ny = y.second.trimStart('0')
                if (nx.length != ny.length) nx.length.compareTo(ny.length) else nx.compareTo(ny)
            } else {
                x.second.compareTo(y.second)
            }
            if (o != 0) return o
        }
        return pa.size.compareTo(pb.size)
    }

    /** The newest `prefix<version>suffix` model, e.g. «gemini-3.5-flash» of «gemini-*-flash». */
    private fun newest(ids: List<String>, prefix: String, suffix: String): String? = ids.filter { id ->
        id.startsWith(prefix) && id.endsWith(suffix) && id.length > prefix.length + suffix.length &&
            id.substring(prefix.length, id.length - suffix.length).all { it.isDigit() || it == '.' }
    }.maxWithOrNull(::natural)

    /** The model to suggest: a quick, cheap one good enough for chat replies. */
    fun recommend(provider: Provider, ids: List<String>): String? {
        fun has(id: String) = ids.firstOrNull { it == id }
        fun firstOf(vararg list: String) = list.firstNotNullOfOrNull { has(it) }
        val pick = when (provider) {
            Provider.GEMINI -> newest(ids, "gemini-", "-flash") ?: has("gemini-flash-latest")
            Provider.OPENAI -> newest(ids, "gpt-", "-mini") ?: newest(ids, "gpt-", "")
            Provider.ANTHROPIC -> has("claude-opus-5-5") ?: ids.firstOrNull { it.startsWith("claude-opus-") }
                ?: ids.firstOrNull { it.startsWith("claude-sonnet-") }
            Provider.GROQ -> firstOf("llama-3.3-70b-versatile")
            Provider.DEEPSEEK -> firstOf("deepseek-chat")
            Provider.MISTRAL -> firstOf("mistral-small-latest", "mistral-medium-latest", "mistral-large-latest")
            Provider.TOGETHER -> firstOf("meta-llama/Llama-3.3-70B-Instruct-Turbo") ?: ids.firstOrNull { it.contains("Instruct") }
            Provider.PERPLEXITY -> firstOf("sonar")
            // free models first: hundreds of paid ones need money on the account
            Provider.OPENROUTER -> listOf("deepseek/deepseek-chat", "meta-llama/llama-3.3-70b-instruct", "google/gemma")
                .firstNotNullOfOrNull { p -> ids.firstOrNull { it.startsWith(p) && it.endsWith(":free") } }
                ?: ids.firstOrNull { it.endsWith(":free") }
            Provider.XAI -> ids.firstOrNull { it.startsWith("grok-") && it.contains("fast") }
            else -> null
        }
        return pick ?: ids.firstOrNull()
    }

    /** The chat models of a /models answer, newest first, the recommended one on top. */
    fun chatModels(provider: Provider, raw: List<Pair<String, Boolean>>): List<Model> {
        val seen = HashSet<String>()
        val list = raw.filter { (id, _) -> isChat(provider, id) && seen.add(id) }.sortedWith { a, b -> natural(b.first, a.first) }
        val rec = recommend(provider, list.map { it.first })
        return list.map { (id, free) -> Model(id, free, id == rec) }.sortedBy { !it.recommended }
    }

    /** Settings from 0.3.0 desktop style: «openai» with a server address of its own is that server's service. */
    fun migrate(provider: Provider, baseUrl: String): Provider {
        if (provider != Provider.OPENAI || baseUrl.isBlank()) return provider
        val b = baseUrl.trim().trimEnd('/')
        if (b.contains("localhost:11434") || b.contains("127.0.0.1:11434")) return Provider.OLLAMA
        return Provider.entries.firstOrNull { it.base.isNotEmpty() && b.equals(it.base, ignoreCase = true) } ?: Provider.CUSTOM
    }
}
