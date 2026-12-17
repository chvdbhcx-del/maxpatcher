package app.hivo.max

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/**
 * The network half of [Ai]: HTTPS requests with HttpURLConnection (no redirects, no cookies, nothing logged).
 * Called from AiEngine's worker threads only, never on the main thread.
 */
object AiNet {
    private fun open(p: Ai.Prepared, timeoutMs: Int): HttpURLConnection {
        val c = java.net.URI(p.url).toURL().openConnection() as HttpURLConnection
        c.instanceFollowRedirects = false
        c.useCaches = false
        c.connectTimeout = minOf(15_000, timeoutMs)
        c.readTimeout = timeoutMs
        c.setRequestProperty("User-Agent", "HivoMax")
        c.setRequestProperty("Accept", "application/json")
        for ((k, v) in p.headers) c.setRequestProperty(k, v)
        return c
    }

    private class Status(val code: Int, val body: String) : Exception()

    private fun exchange(p: Ai.Prepared, timeoutMs: Int): String {
        val c = open(p, timeoutMs)
        try {
            if (p.body != null) {
                c.requestMethod = "POST"
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(p.body.toString().toByteArray()) }
            }
            val code = c.responseCode
            if (code !in 200..299) {
                val err = runCatching { c.errorStream?.bufferedReader()?.use { it.readText() } }.getOrNull() ?: ""
                throw Status(code, err.take(20_000))
            }
            return c.inputStream.bufferedReader().use { it.readText() }
        } finally {
            c.disconnect()
        }
    }

    private fun host(p: Ai.Prepared) = runCatching { java.net.URI(p.url).host }.getOrDefault("")

    private fun transport(e: IOException, host: String, late: Boolean, limitMs: Long): Ai.AiError = when {
        e is SocketTimeoutException && late -> Ai.AiError("ИИ не ответил за ${limitMs / 1000} с")
        e is SocketTimeoutException -> Ai.AiError("$host: не удалось соединиться (нет связи)")
        e is UnknownHostException -> Ai.AiError("$host: сервер не найден (нет связи)")
        e is java.net.ConnectException -> Ai.AiError("$host: не удалось соединиться (нет связи)")
        e is javax.net.ssl.SSLException -> Ai.AiError("$host: защищённое соединение не установлено")
        else -> Ai.AiError("$host: ${e.javaClass.simpleName}")
    }

    /**
     * Sends a request; `fallback` is tried once if the server answers 400; 429 / 503 are tried once more after a
     * short wait, all within [Ai.TIMEOUT_MS].
     */
    fun send(p: Ai.Prepared, fallback: Ai.Prepared, key: String, service: String = ""): JSONObject {
        val started = System.currentTimeMillis()
        var cur = p
        var fellBack = false
        var retried = false
        while (true) {
            val left = Ai.TIMEOUT_MS - (System.currentTimeMillis() - started)
            if (left < 1000) throw Ai.AiError("ИИ не ответил за ${Ai.TIMEOUT_MS / 1000} с")
            try {
                val text = exchange(cur, left.toInt())
                return try {
                    JSONObject(text)
                } catch (_: Exception) {
                    throw Ai.AiError("ответ сервиса ИИ — не JSON")
                }
            } catch (s: Status) {
                when {
                    s.code == 400 && !fellBack && fallback.body.toString() != cur.body.toString() -> {
                        fellBack = true
                        cur = fallback
                    }
                    (s.code == 429 || s.code == 503) && !retried -> {
                        retried = true
                        Thread.sleep(3000)
                    }
                    else -> throw Ai.AiError(Ai.errorText(s.code, s.body, key, service))
                }
            } catch (e: IOException) {
                val late = System.currentTimeMillis() - started + 1000 >= Ai.TIMEOUT_MS
                throw transport(e, host(cur), late, Ai.TIMEOUT_MS)
            }
        }
    }

    /** The models this key may use, asked from the service. */
    fun listModels(provider: Ai.Provider, baseUrl: String, key: String): List<Ai.Model> {
        val req = Ai.modelsRequest(provider, baseUrl, key)
            ?: return Ai.chatModels(provider, Ai.PERPLEXITY_MODELS.map { it to false })
        val started = System.currentTimeMillis()
        val text = try {
            exchange(req, Ai.LIST_TIMEOUT_MS.toInt())
        } catch (s: Status) {
            throw Ai.AiError(Ai.errorText(s.code, s.body, key, provider.title))
        } catch (e: IOException) {
            val late = System.currentTimeMillis() - started + 1000 >= Ai.LIST_TIMEOUT_MS
            throw transport(e, host(req), late, Ai.LIST_TIMEOUT_MS)
        }
        return Ai.chatModels(provider, Ai.parseModels(text))
    }

    /** The whole round: request, answer, reply. A refusal becomes a handoff. */
    fun ask(t: Ai.Target, persona: String, knowledge: String, history: List<Ai.ChatMsg>): Ai.Reply {
        val (p, fallback) = Ai.prepare(t, Ai.systemPrompt(persona, knowledge), Ai.toMessages(history))
        val v = send(p, fallback, t.key, t.provider.title)
        return when (val a = Ai.parse(t.provider, v)) {
            is Ai.Answer.Refusal -> Ai.Reply("", true, "модель отказалась отвечать")
            is Ai.Answer.Text -> Ai.parseLooseJson(a.text)
        }
    }
}
