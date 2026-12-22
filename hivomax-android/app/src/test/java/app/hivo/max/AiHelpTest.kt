package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AiHelpTest {
    private val gemini = Ai.Target(Ai.Provider.GEMINI, "", "gemini-flash-latest", "AIza-key")
    private fun line(out: Boolean, who: String, text: String) = JSONObject().put("out", out).put("who", who).put("text", text)

    @Test
    fun aReportOfThePageIsRead() {
        val (nonce, job) = AiHelp.parseReport("ab12:{\"kind\":\"draft\",\"messages\":[{\"out\":false,\"who\":\"Анна\",\"text\":\"Привет\"}]}")!!
        assertEquals("ab12", nonce)
        assertEquals(AiHelp.Kind.DRAFT, AiHelp.kindOf(job!!))
        assertEquals("Анна: Привет", AiHelp.transcript(job.optJSONArray("messages")))
        assertNull(AiHelp.parseReport("ab');alert(1);//:{}"))
        assertNull(AiHelp.parseReport("ab12:{")!!.second)
    }

    @Test
    fun theTranscriptKeepsTheLastMessages() {
        val a = JSONArray()
        for (i in 0 until 40) a.put(line(i % 2 == 0, "", "m$i"))
        val t = AiHelp.transcript(a)
        assertTrue(t.startsWith("Я: m10\nСобеседник: m11"))
        assertTrue(t.endsWith("Собеседник: m39"))
        assertEquals(1203, AiHelp.transcript(JSONArray().put(line(false, "А", "я".repeat(5000)))).length)
    }

    @Test
    fun aTextRequestAsksForPlainText() {
        val (p, _) = AiHelp.textRequest(gemini, "sys", "Анна: Привет")
        assertFalse(p.body!!.has("response_format"))
        assertTrue(AiHelp.systemPrompt(AiHelp.Kind.DRAFT, "Мастер", "").contains("<persona>\nМастер"))
        assertFalse(AiHelp.systemPrompt(AiHelp.Kind.SUMMARY, "Мастер", "").contains("Мастер"))
    }

    @Test
    fun aVoiceMessageGoesToGeminiOnly() {
        val job = JSONObject().put("kind", "voice").put("mime", "audio/ogg").put("audio", "T2dn")
        assertTrue(AiHelp.voiceRequest(gemini, job).url.endsWith("/models/gemini-flash-latest:generateContent"))
        assertThrows(Ai.AiError::class.java) { AiHelp.voiceRequest(gemini.copy(provider = Ai.Provider.OPENAI), job) }
        val v = JSONObject("{\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Буду в пять. \"}]}}]}")
        assertEquals("Буду в пять.", AiHelp.voiceText(v))
        assertThrows(Ai.AiError::class.java) { AiHelp.voiceText(JSONObject()) }
    }
}
