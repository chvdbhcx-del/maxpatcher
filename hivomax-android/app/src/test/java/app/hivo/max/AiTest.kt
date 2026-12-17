package app.hivo.max

import app.hivo.max.Ai.Provider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The AI provider layer, the same cases as the desktop's hivomax/src/ai.rs tests. */
class AiTest {
    private fun m(out: Boolean, text: String) = Ai.ChatMsg(out, text)
    private val msgs = listOf("user" to "Привет")

    private fun fails(block: () -> Unit) {
        try {
            block()
        } catch (_: Ai.AiError) {
            return
        }
        fail("expected Ai.AiError")
    }

    private fun at(p: Provider, model: String, key: String, base: String = "") = Ai.prepare(Ai.Target(p, base, model, key), "sys", msgs)

    @Test
    fun historyBecomesAlternatingMessages() {
        val h = listOf(
            m(true, "Добрый день, чем помочь?"), m(false, "Здравствуйте"), m(false, "Сколько стоит доставка?"),
            m(true, "300 ₽ по городу"), m(false, "А за город?"), m(true, ""),
        )
        val out = Ai.toMessages(h)
        assertEquals(3, out.size)
        assertEquals("user" to "Здравствуйте\nСколько стоит доставка?", out[0])
        assertEquals("assistant", out[1].first)
        assertEquals("user" to "А за город?", out[2])
        // our own message last is dropped: the model always answers the person
        assertEquals(1, Ai.toMessages(listOf(m(false, "Привет"), m(true, "Привет!"))).size)
        assertTrue(Ai.toMessages(listOf(m(true, "Добрый день"))).isEmpty())
    }

    @Test
    fun requestsPerProvider() {
        val (p, plain) = at(Provider.GEMINI, "gemini-flash-latest", "AIza-key")
        assertEquals("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", p.url)
        assertEquals("system", p.body!!.getJSONArray("messages").getJSONObject(0).getString("role"))
        assertEquals("Привет", p.body!!.getJSONArray("messages").getJSONObject(1).getString("content"))
        assertEquals("json_object", p.body!!.getJSONObject("response_format").getString("type"))
        assertEquals("low", p.body!!.getString("reasoning_effort"))
        assertFalse(plain.body!!.has("response_format"))
        assertTrue(("Authorization" to "Bearer AIza-key") in p.headers)

        val (o, _) = at(Provider.OLLAMA, "qwen", "", "http://localhost:11434/v1/")
        assertEquals("http://localhost:11434/v1/chat/completions", o.url)
        assertTrue("a local server needs no key", o.headers.isEmpty())
        assertFalse(o.body!!.has("reasoning_effort"))

        val (a, aplain) = at(Provider.ANTHROPIC, "claude-opus-5-5", "sk-ant", "https://ignored.example")
        assertEquals("https://api.anthropic.com/v1/messages", a.url)
        assertEquals("sys", a.body!!.getString("system"))
        assertEquals("low", a.body!!.getJSONObject("output_config").getString("effort"))
        assertFalse("Opus 5.5 refuses sampling settings", a.body!!.has("temperature"))
        assertFalse(aplain.body!!.has("output_config"))
        assertTrue(("x-api-key" to "sk-ant") in a.headers)

        // no model, no key, plain http elsewhere, a login in the address, no message
        fails { at(Provider.GEMINI, "", "AIza-key") }
        fails { at(Provider.GEMINI, "m", "") }
        fails { at(Provider.CUSTOM, "m", "k", "http://evil.example/v1") }
        fails { at(Provider.CUSTOM, "m", "k", "https://u:p@x.example/v1") }
        fails { Ai.prepare(Ai.Target(Provider.OPENAI, "", "m", "k"), "s", emptyList()) }
    }

    @Test
    fun requestsForEveryService() {
        for ((p, url) in listOf(
            Provider.OPENROUTER to "https://openrouter.ai/api/v1/chat/completions",
            Provider.GROQ to "https://api.groq.com/openai/v1/chat/completions",
            Provider.XAI to "https://api.x.ai/v1/chat/completions",
            Provider.DEEPSEEK to "https://api.deepseek.com/chat/completions",
            Provider.MISTRAL to "https://api.mistral.ai/v1/chat/completions",
            Provider.TOGETHER to "https://api.together.xyz/v1/chat/completions",
            Provider.PERPLEXITY to "https://api.perplexity.ai/chat/completions",
            Provider.OLLAMA to "http://localhost:11434/v1/chat/completions",
        )) {
            val (full, plain) = at(p, "m", "key-123")
            assertEquals(url, full.url)
            assertTrue(("Authorization" to "Bearer key-123") in full.headers)
            assertEquals(Ai.MAX_TOKENS, full.body!!.getInt("max_tokens"))
            assertFalse("$p", full.body!!.has("reasoning_effort"))
            assertEquals("$p", p != Provider.PERPLEXITY, full.body!!.has("response_format"))
            assertFalse(plain.body!!.has("response_format"))
            // a service with a key needs it
            var failed = false
            try {
                at(p, "m", "")
            } catch (_: Ai.AiError) {
                failed = true
            }
            assertEquals("$p", !p.keyless, failed)
        }
        // OpenAI reasoning models: no temperature, max_completion_tokens, low effort
        val (full, plain) = at(Provider.OPENAI, "gpt-5-mini", "sk-proj-x")
        assertEquals("https://api.openai.com/v1/chat/completions", full.url)
        assertFalse(full.body!!.has("temperature"))
        assertFalse(full.body!!.has("max_tokens"))
        assertEquals(Ai.MAX_TOKENS, full.body!!.getInt("max_completion_tokens"))
        assertEquals("low", full.body!!.getString("reasoning_effort"))
        assertFalse(plain.body!!.has("reasoning_effort"))
        assertFalse(at(Provider.OPENAI, "o4-mini", "sk-proj-x").first.body!!.has("temperature"))
        assertEquals(0.4, at(Provider.OPENAI, "gpt-4.1-mini", "sk-proj-x").first.body!!.getDouble("temperature"), 1e-9)
        // Google's AQ. keys go in its own header
        assertEquals(listOf("x-goog-api-key" to "AQ.abc"), at(Provider.GEMINI, "gemini-flash-latest", "AQ.abc").first.headers)
        // an own server: its address; none given is an error
        val (c, _) = at(Provider.CUSTOM, "m", "", "https://llm.example/api/v1")
        assertEquals("https://llm.example/api/v1/chat/completions", c.url)
        assertTrue(c.headers.isEmpty())
        fails { at(Provider.CUSTOM, "m", "") }
        // the base URL is ignored for a known service
        assertTrue(at(Provider.GROQ, "m", "gsk_x", "https://evil.example/v1").first.url.startsWith("https://api.groq.com/"))
    }

    @Test
    fun answersPerProvider() {
        fun j(s: String) = org.json.JSONObject(s)
        assertEquals(
            Ai.Answer.Text("{\"reply\":\"Да\"}"),
            Ai.parse(Provider.GEMINI, j("""{"choices":[{"message":{"content":"<think>хм</think>{\"reply\":\"Да\"}"},"finish_reason":"stop"}]}""")),
        )
        fails { Ai.parse(Provider.OPENAI, j("""{"choices":[{"message":{"content":"{\"reply\":\"Д"},"finish_reason":"length"}]}""")) }
        fails { Ai.parse(Provider.OPENAI, j("""{"choices":[{"message":{"content":""},"finish_reason":"stop"}]}""")) }
        assertEquals(
            Ai.Answer.Text("ok"),
            Ai.parse(Provider.ANTHROPIC, j("""{"content":[{"type":"thinking","thinking":""},{"type":"text","text":"ok"}],"stop_reason":"end_turn"}""")),
        )
        assertEquals(Ai.Answer.Refusal, Ai.parse(Provider.ANTHROPIC, j("""{"content":[],"stop_reason":"refusal"}""")))
    }

    @Test
    fun looseJson() {
        var r = Ai.parseLooseJson("```json\n{\"reply\": \"Доставка 300 ₽\", \"handoff\": false, \"handoff_reason\": \"\"}\n```")
        assertEquals("Доставка 300 ₽", r.reply)
        assertFalse(r.handoff)
        r = Ai.parseLooseJson("Вот: {\"reply\":\"Позову человека\",\"handoff\":\"true\",\"handoff_reason\":\"просит менеджера\"}")
        assertTrue(r.handoff)
        assertEquals("просит менеджера", r.reason)
        // broken JSON: a whole reply is kept, else an error
        r = Ai.parseLooseJson("{\"reply\": \"Сейчас \\\"уточню\\\"\", \"handoff\": true, \"handoff_rea")
        assertEquals("Сейчас \"уточню\"", r.reply)
        assertTrue(r.handoff)
        fails { Ai.parseLooseJson("{\"reply\": \"Обор") }
        // plain text is the reply
        assertEquals("Здравствуйте!", Ai.parseLooseJson("Здравствуйте!").reply)
    }

    @Test
    fun rulesAndErrors() {
        val s = Ai.systemPrompt("Ты Аня из «Сад и дом»", "")
        assertTrue("the rules come first", s.startsWith(Ai.CORE_RULES))
        assertTrue(s.contains("Никогда не утверждай, что ты человек"))
        assertTrue(s.contains("<persona>\nТы Аня"))
        assertTrue(s.contains("база знаний пуста"))
        var e = Ai.errorText(401, """{"error":{"message":"API key AIza-secret-123 not valid"}}""", "AIza-secret-123")
        assertFalse(e, e.contains("AIza-secret-123"))
        assertTrue(e.startsWith("HTTP 401"))
        e = Ai.errorText(429, """[{"error":{"message":"Quota exceeded"}}]""", "k")
        assertTrue(e, e.contains("Quota exceeded"))
        assertEquals("HTTP 500: сервис ИИ временно недоступен", Ai.errorText(500, "", "k"))
        e = Ai.errorText(429, """{"error":{"message":"You exceeded your current quota, no credits"}}""", "k", "OpenAI")
        assertTrue(e, e.startsWith("OpenAI: HTTP 429: на счёте сервиса закончились деньги"))
        e = Ai.errorText(429, """{"error":{"message":"Too many requests"}}""", "k", "Google Gemini")
        assertTrue(e, e.startsWith("Google Gemini: HTTP 429: слишком много запросов"))
        assertTrue(Ai.hint(e).startsWith("Слишком частые"))
    }

    @Test
    fun keysTellTheService() {
        fun one(k: String) = Ai.detect(k)
        assertEquals(listOf(Provider.ANTHROPIC), one("sk-ant-api03-abcdefghijkl"))
        assertEquals(listOf(Provider.OPENROUTER), one("sk-or-v1-0123456789abcdef"))
        assertEquals(listOf(Provider.OPENAI), one("sk-proj-AbCdEf0123456789"))
        assertEquals(listOf(Provider.OPENAI), one("sk-svcacct-AbCdEf0123456789"))
        assertEquals(listOf(Provider.GROQ), one("gsk_0123456789abcdefABCDEF"))
        assertEquals(listOf(Provider.XAI), one("xai-0123456789abcdefABCDEF"))
        assertEquals(listOf(Provider.PERPLEXITY), one("pplx-0123456789abcdef"))
        assertEquals(listOf(Provider.GEMINI), one("AIzaSyD-0123456789abcdef"))
        assertEquals(listOf(Provider.GEMINI), one("AQ.Ab8RN6L0123456789"))
        assertEquals(listOf(Provider.TOGETHER), one("tgp_v1_0123456789abcdef"))
        assertEquals(listOf(Provider.TOGETHER), one("a1".repeat(32)))
        assertEquals(listOf(Provider.MISTRAL), one("AbCdEfGhIjKlMnOpQrStUvWxYz012345"))
        assertEquals(listOf(Provider.DEEPSEEK, Provider.OPENAI), one("sk-0123456789abcdef0123456789abcdef"))
        assertEquals(listOf(Provider.OPENAI, Provider.DEEPSEEK), one("sk-AbCdEf0123456789XyZwVu0123456789AbCdEf0123456789"))
        assertEquals(listOf(Provider.ANTHROPIC), one("  sk-ant-api03-abcdefghijkl \n"))
        assertTrue(one("").isEmpty())
        assertTrue(one("hello world key").isEmpty())
        assertTrue(one("short").isEmpty())
    }

    @Test
    fun oldSettingsMigrateAndCatalog() {
        assertEquals(Provider.OPENAI, Ai.migrate(Provider.OPENAI, ""))
        assertEquals(Provider.OLLAMA, Ai.migrate(Provider.OPENAI, "http://localhost:11434/v1"))
        assertEquals(Provider.OPENROUTER, Ai.migrate(Provider.OPENAI, "https://openrouter.ai/api/v1/"))
        assertEquals(Provider.CUSTOM, Ai.migrate(Provider.OPENAI, "https://llm.example/v1"))
        assertEquals(Provider.GEMINI, Ai.migrate(Provider.GEMINI, "https://x.example"))
        for (p in Provider.entries) {
            assertTrue(p.title.isNotEmpty())
            assertEquals("$p", p == Provider.CUSTOM, p.base.isEmpty())
            var ok = true
            try {
                Ai.baseOf(p, "")
            } catch (_: Ai.AiError) {
                ok = false
            }
            assertEquals("$p", p != Provider.CUSTOM, ok)
        }
        // the menu lists all twelve services with the ids the desktop uses
        val ids = (0 until Ai.catalog().length()).map { Ai.catalog().getJSONObject(it).getString("id") }
        assertEquals(listOf("openai", "anthropic", "gemini", "openrouter", "groq", "xai", "deepseek", "mistral", "together", "perplexity", "ollama", "custom"), ids)
        assertEquals(Provider.OPENROUTER, Provider.of("openrouter"))
        assertNull(Provider.of("nope"))
    }

    @Test
    fun modelListRequests() {
        val r = Ai.modelsRequest(Provider.ANTHROPIC, "", "sk-ant-x")!!
        assertEquals("https://api.anthropic.com/v1/models?limit=1000", r.url)
        assertTrue(("x-api-key" to "sk-ant-x") in r.headers)
        assertTrue(("anthropic-version" to "2023-06-01") in r.headers)
        assertNull(r.body)
        val o = Ai.modelsRequest(Provider.OPENROUTER, "", "sk-or-x")!!
        assertEquals("https://openrouter.ai/api/v1/models", o.url)
        assertTrue(("Authorization" to "Bearer sk-or-x") in o.headers)
        assertEquals("https://generativelanguage.googleapis.com/v1beta/openai/models", Ai.modelsRequest(Provider.GEMINI, "", "AIza-x")!!.url)
        val l = Ai.modelsRequest(Provider.OLLAMA, "", "")!!
        assertEquals("http://localhost:11434/v1/models", l.url)
        assertTrue(l.headers.isEmpty())
        assertNull(Ai.modelsRequest(Provider.PERPLEXITY, "", "pplx-x"))
        fails { Ai.modelsRequest(Provider.OPENAI, "", "") }
        fails { Ai.modelsRequest(Provider.CUSTOM, "", "") }
        val perplexity = AiNet.listModels(Provider.PERPLEXITY, "", "pplx-x")
        assertEquals("sonar", perplexity[0].id)
        assertTrue(perplexity[0].recommended)
    }

    private fun ids(list: List<Ai.Model>) = list.map { it.id }

    @Test
    fun chatModelsAreFilteredAndOneRecommended() {
        var m = Ai.chatModels(
            Provider.OPENAI,
            Ai.parseModels(
                """{"data":[{"id":"gpt-4.1-mini"},{"id":"gpt-5-mini"},{"id":"gpt-5"},{"id":"gpt-5.1-mini"},
                {"id":"gpt-4o-mini-2024-07-18"},{"id":"gpt-4-0613"},{"id":"text-embedding-3-small"},{"id":"tts-1"},
                {"id":"whisper-1"},{"id":"dall-e-3"},{"id":"gpt-image-1"},{"id":"omni-moderation-latest"},
                {"id":"gpt-4o-realtime-preview"},{"id":"o3-pro"},{"id":"gpt-3.5-turbo-instruct"},{"id":"codex-mini-latest"},
                {"id":"o4-mini"},{"id":"gpt-4o-audio-preview"},{"id":"babbage-002"},{"id":"sora-2"}]}""",
            ),
        )
        assertEquals(listOf("gpt-5.1-mini", "o4-mini", "gpt-5-mini", "gpt-5", "gpt-4.1-mini"), ids(m))
        assertTrue(m[0].recommended && m.count { it.recommended } == 1)

        m = Ai.chatModels(
            Provider.GEMINI,
            Ai.parseModels(
                """{"data":[{"id":"models/gemini-2.5-flash"},{"id":"models/gemini-3-flash"},{"id":"models/gemini-3.5-flash"},
                {"id":"models/gemini-3.5-pro"},{"id":"models/gemini-flash-latest"},{"id":"models/gemini-3.5-flash-tts"},
                {"id":"models/gemini-embedding-001"},{"id":"models/imagen-4"},{"id":"models/gemma-3-27b-it"},{"id":"models/veo-3"},
                {"id":"models/gemini-3.5-flash-live"}]}""",
            ),
        )
        assertEquals("gemini-3.5-flash", m[0].id)
        assertTrue(m[0].recommended)
        assertFalse(ids(m).any { it.contains("2.5") || it.contains("tts") || it.contains("embedding") || it.contains("live") })
        assertTrue("gemma-3-27b-it" in ids(m))

        m = Ai.chatModels(
            Provider.OPENROUTER,
            Ai.parseModels(
                """{"data":[{"id":"openai/gpt-5","pricing":{"prompt":"0.00000125","completion":"0.00001"}},
                {"id":"deepseek/deepseek-chat-v3.1:free","pricing":{"prompt":"0","completion":"0"}},{"id":"qwen/qwen3-coder:free"},
                {"id":"openrouter/auto-zero","pricing":{"prompt":"0","completion":"0"}},{"id":"openai/text-embedding-3-large"}]}""",
            ),
        )
        assertEquals("deepseek/deepseek-chat-v3.1:free", m[0].id)
        assertTrue(m[0].recommended && m[0].free)
        assertTrue(m.first { it.id == "openrouter/auto-zero" }.free)
        assertFalse(m.first { it.id == "openai/gpt-5" }.free)
        assertEquals(4, m.size)

        m = Ai.chatModels(
            Provider.TOGETHER,
            Ai.parseModels(
                """[{"id":"meta-llama/Llama-3.3-70B-Instruct-Turbo","type":"chat"},{"id":"BAAI/bge-large-en-v1.5","type":"embedding"},
                {"id":"black-forest-labs/FLUX.1-schnell","type":"image"},{"id":"Qwen/Qwen3-235B-A22B-Instruct","type":"chat"}]""",
            ),
        )
        assertEquals(listOf("meta-llama/Llama-3.3-70B-Instruct-Turbo", "Qwen/Qwen3-235B-A22B-Instruct"), ids(m))

        m = Ai.chatModels(
            Provider.ANTHROPIC,
            Ai.parseModels("""{"data":[{"id":"claude-haiku-5-5","type":"model"},{"id":"claude-opus-5-5","type":"model"},{"id":"claude-sonnet-5-5","type":"model"}],"has_more":false}"""),
        )
        assertEquals("claude-opus-5-5", m[0].id)
        assertEquals(3, m.size)

        fun raw(vararg l: String) = l.map { it to false }
        assertEquals(
            listOf("llama-3.3-70b-versatile", "qwen/qwen3-32b"),
            ids(Ai.chatModels(Provider.GROQ, raw("whisper-large-v3", "llama-guard-4-12b", "llama-3.3-70b-versatile", "qwen/qwen3-32b", "playai-tts"))),
        )
        assertEquals(
            listOf("mistral-small-latest", "mistral-large-latest"),
            ids(Ai.chatModels(Provider.MISTRAL, raw("mistral-large-latest", "mistral-small-latest", "mistral-embed", "mistral-ocr-latest", "mistral-moderation-latest"))),
        )
        assertEquals("deepseek-chat", Ai.chatModels(Provider.DEEPSEEK, raw("deepseek-reasoner", "deepseek-chat"))[0].id)
        m = Ai.chatModels(Provider.CUSTOM, raw("b-model", "a-model"))
        assertTrue(m[0].recommended && m[0].id == "b-model")
        assertTrue(Ai.chatModels(Provider.CUSTOM, emptyList()).isEmpty())
        assertTrue(Ai.parseModels("""{"error":"x"}""").isEmpty())
    }

    @Test
    fun naturalOrderAndHints() {
        assertTrue(Ai.natural("gemini-3.10-flash", "gemini-3.9-flash") > 0)
        assertTrue(Ai.natural("gpt-5", "gpt-4.1") > 0)
        assertEquals(0, Ai.natural("a", "a"))
        assertTrue(Ai.hint("HTTP 404: модель или адрес не найдены (model not found)").contains("модели нет"))
        assertTrue(Ai.hint("HTTP 401: ключ API не подошёл").contains("Ключ не подошёл"))
        assertTrue(Ai.hint("User location is not supported").contains("страны"))
        assertEquals("", Ai.hint("что-то ещё"))
        assertTrue(Ai.explain("HTTP 429: x").startsWith("HTTP 429: x. Слишком частые"))
    }
}
