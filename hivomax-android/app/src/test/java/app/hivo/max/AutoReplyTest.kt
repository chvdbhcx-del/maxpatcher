package app.hivo.max

import app.hivo.max.Ai.ChatMsg
import app.hivo.max.Ai.Provider
import app.hivo.max.AutoReply.ChatRec
import app.hivo.max.AutoReply.Decision
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/** The rules of «Автоответы», the same cases as the desktop's hivomax/src/autoreply.rs tests, and the shared files. */
class AutoReplyTest {
    private fun m(out: Boolean, text: String, t: String = "") = ChatMsg(out, text, t)

    private fun decide(rec: ChatRec?, msgs: List<ChatMsg>, kind: String = "private", sentToday: Int = 0) =
        AutoReply.decide(rec, kind, msgs, 1_000_000, 12 * 60, sentToday, 100)

    @Test
    fun answersOnlyNewMessagesInPrivateChats() {
        val msgs = listOf(m(false, "Здравствуйте, сколько стоит доставка?", "11:58"))
        assertEquals(Decision.Reply, decide(null, msgs))
        // groups, channels and bots are never answered
        assertEquals(Decision.Group, decide(null, msgs, kind = "group"))
        assertEquals(Decision.Group, decide(null, msgs, kind = "bot"))
        // inbound only: nothing from the person, or our message last
        assertTrue(decide(null, emptyList()) is Decision.Skip)
        val rec = ChatRec(seenAt = 1).also { it.bot.add(AutoReply.botMark("Доставка 300 ₽")) }
        assertTrue(decide(rec, listOf(m(false, "Сколько доставка?"), m(true, "Доставка 300 ₽"))) is Decision.Skip)
        // the same message is not answered twice
        assertTrue(decide(ChatRec(lastIn = AutoReply.hash(msgs[0].text), seenAt = 1), msgs) is Decision.Skip)
        // daily limit
        assertEquals(Decision.Limit, decide(null, msgs, sentToday = 100))
    }

    @Test
    fun handoffAndPausesKeepTheBotQuiet() {
        val msgs = listOf(m(false, "Позовите менеджера"))
        assertTrue(decide(ChatRec(stopped = "передан человеку"), msgs) is Decision.Skip)
        assertTrue(decide(ChatRec(pausedUntil = 1_000_500), msgs) is Decision.Skip)
        assertEquals(Decision.Reply, decide(ChatRec(pausedUntil = 999_000), msgs))
        assertEquals(Decision.Group, decide(ChatRec(group = true), msgs))
    }

    @Test
    fun ownerWritingByHandPausesTheChat() {
        // a chat the bot knows: an outgoing message it did not send and has not seen
        val rec = ChatRec()
        AutoReply.remember(rec, "Ольга", "https://web.max.ru/1", listOf(m(false, "Привет"), m(true, "Добрый день!"), m(false, "Есть размер M?")), 10)
        rec.bot.add(AutoReply.botMark("Добрый день!"))
        assertEquals("Ольга", rec.name)
        val now = listOf(m(false, "Есть размер M?"), m(true, "Да, есть, отложить?"), m(false, "Да, пожалуйста"))
        assertEquals(Decision.OperatorPause, decide(rec, now))
        // the bot's own reply with a link preview added by Max is still the bot's
        rec.bot.add(AutoReply.botMark("Каталог здесь: sad.example.ru"))
        assertEquals(Decision.Reply, decide(rec, listOf(m(true, "Каталог здесь: sad.example.ru Сад и дом — товары для дачи"), m(false, "Спасибо!"))))
        // a chat the bot never read: only an owner message from the last hour counts
        assertEquals(Decision.Reply, decide(null, listOf(m(true, "Ждём вас завтра", "09:10"), m(false, "А можно сегодня?", "11:59"))))
        assertEquals(Decision.OperatorPause, decide(null, listOf(m(true, "Сейчас посмотрю", "11:40"), m(false, "Жду", "11:59"))))
        // across midnight
        assertTrue(AutoReply.recentByClock("23:50", 10, 60))
        assertFalse(AutoReply.recentByClock("22:00", 10, 60))
        assertFalse(AutoReply.recentByClock("", 10, 60))
    }

    @Test
    fun helpers() {
        assertEquals(AutoReply.hash("Привет,  мир"), AutoReply.hash("привет, мир"))
        assertNotEquals(AutoReply.hash("a"), AutoReply.hash("b"))
        // FNV-1a 64 of "a", the desktop's value
        assertEquals(0xaf63dc4c8601ec8cuL.toLong(), AutoReply.hash("a"))
        assertEquals("name:Анна", AutoReply.chatKey("", "Анна"))
        assertEquals("https://web.max.ru/5", AutoReply.chatKey("https://web.max.ru/5", "Анна"))
        assertEquals(545, AutoReply.parseHm("9:05"))
        assertNull(AutoReply.parseHm("25:00"))
        assertEquals(2, AutoReply.sentInDay(listOf(10L, 90_000L, 100_000L), 100_000))
        assertEquals(listOf("c", "d"), AutoReply.tailIn(listOf(m(false, "a"), m(true, "b"), m(false, "c"), m(false, "d"))))
        assertTrue(AutoReply.tailIn(listOf(m(true, "x"))).isEmpty())
        assertEquals(60, AutoReply.botMark("я".repeat(100)).length)
    }

    @Test
    fun settingsAreChecked() {
        var c = AutoReply.Config(pauseS = 3, dailyLimit = 0, handoffText = " ", baseUrl = "https://x.example/v1", operatorPauseMin = 7).clean()
        assertEquals(2, c.pauseS)
        assertEquals(1, c.dailyLimit)
        assertEquals(60, c.operatorPauseMin)
        assertEquals(Ai.HANDOFF_TEXT, c.handoffText)
        assertTrue("the base URL is only for own servers", c.baseUrl.isEmpty())
        try {
            AutoReply.Config(provider = Provider.OPENAI, baseUrl = "http://evil.example").clean()
            fail("plain http to another host")
        } catch (_: Ai.AiError) {
        }
        c = AutoReply.Config(provider = Provider.OPENAI, baseUrl = "https://openrouter.ai/api/v1").clean()
        assertEquals(Provider.OPENROUTER, c.provider)
        assertEquals("", c.baseUrl)
        c = AutoReply.Config(provider = Provider.OPENAI, baseUrl = "https://llm.example/v1").clean()
        assertEquals(Provider.CUSTOM, c.provider)
        assertEquals("https://llm.example/v1", c.baseUrl)
        c = AutoReply.Config(provider = Provider.OLLAMA, baseUrl = "http://localhost:11434/v1/").clean()
        assertTrue("Ollama's own address is not stored", c.baseUrl.isEmpty())
        // the saved key goes to another service only if it may be that service's
        val sk = "sk-0123456789abcdef0123456789abcdef"
        assertTrue(AutoReply.keyFits(sk, Provider.OPENAI, Provider.DEEPSEEK))
        assertFalse(AutoReply.keyFits(sk, Provider.OPENAI, Provider.ANTHROPIC))
        assertFalse(AutoReply.keyFits(null, Provider.OPENAI, Provider.GROQ))
        assertTrue(AutoReply.keyFits(null, Provider.GROQ, Provider.GROQ))
        val d = AutoReply.Config()
        assertFalse("off until the user switches it on", d.enabled)
        assertEquals(2, d.pauseS)
        assertEquals(100, d.dailyLimit)
        assertEquals(60, d.operatorPauseMin)
        assertTrue(d.skipMuted)
        assertEquals("Сейчас подключу специалиста, он ответит вам в этом чате.", d.handoffText)
        // old files without new fields load
        val old = AutoReply.Book.fromJson(JSONObject("""{"config":{"enabled":true}}"""))
        assertTrue(old.config.enabled)
        assertEquals(100, old.config.dailyLimit)
    }

    @Test
    fun bookRoundTrips() {
        val b = AutoReply.Book()
        b.config.enabled = true
        b.config.accounts.add("a1")
        b.recs("a1")["https://web.max.ru/1"] = ChatRec(name = "Ольга", stopped = "передан человеку", repliedAt = 5).also { it.known.add(AutoReply.hash("x")) }
        b.sent["a1"] = mutableListOf(1L, 2L)
        b.paused["a1"] = "поставлено вами"
        repeat(AutoReply.JOURNAL_MAX + 5) { b.log(it.toLong(), "a1", "Ольга", "  текст \n ответа ", "sent", "") }
        assertEquals(AutoReply.JOURNAL_MAX, b.journal.size)
        assertEquals("текст ответа", b.journal.last().text)
        val c = AutoReply.Book.fromJson(JSONObject(b.toJson().toString()))
        assertTrue(c.config.enabled)
        assertEquals(setOf("a1"), c.config.accounts)
        val r = c.chats["a1"]!!["https://web.max.ru/1"]!!
        assertEquals("передан человеку", r.stopped)
        assertEquals(listOf(AutoReply.hash("x")), r.known)
        assertEquals(listOf(1L, 2L), c.sent["a1"])
        assertEquals("поставлено вами", c.paused["a1"])
        assertEquals(AutoReply.JOURNAL_MAX, c.journal.size)
        assertFalse("no key in the book", b.toJson().toString().contains("key\""))
    }

    @Test
    fun chatsTabSplit() {
        val now = 1_000_000L
        val answered = ChatRec(repliedAt = now - 600)
        assertTrue(AutoReply.isAnswering(answered, now))
        assertFalse(AutoReply.isQuiet(answered, now))
        assertFalse(AutoReply.isAnswering(answered, now + AutoReply.ANSWERING_SECS))
        assertFalse(AutoReply.isAnswering(ChatRec(), now))
        assertFalse(AutoReply.isAnswering(ChatRec(group = true, repliedAt = now - 600), now))
        val handed = ChatRec(stopped = "передан человеку", repliedAt = now - 600)
        assertTrue(AutoReply.isQuiet(handed, now) && !AutoReply.isAnswering(handed, now))
        val paused = ChatRec(pausedUntil = now + 60, repliedAt = now - 600)
        assertTrue(AutoReply.isQuiet(paused, now) && !AutoReply.isAnswering(paused, now))
        val over = ChatRec(pausedUntil = now - 1, repliedAt = now - 600)
        assertTrue(!AutoReply.isQuiet(over, now) && AutoReply.isAnswering(over, now))
    }

    @Test
    fun listPickSkipsGroupsSavedMutedAndQuiet() {
        val now = 1_000L
        fun c(name: String, group: Boolean = false, saved: Boolean = false, muted: Boolean = false) =
            JSONObject().put("name", name).put("href", "").put("group", group).put("saved", saved).put("muted", muted)
        val recs = mapOf("name:Ольга" to ChatRec(name = "Ольга", stopped = "передан человеку"))
        val list = listOf(c("Семья", group = true), c("Избранное", saved = true), c("Тихий", muted = true), c("Ольга"), c("Анна"))
        assertEquals("Анна", AutoReply.listPick(list, recs, now, skipMuted = true)!!.getString("name"))
        assertEquals("Тихий", AutoReply.listPick(list, recs, now, skipMuted = false)!!.getString("name"))
        assertNull(AutoReply.listPick(list.take(4), recs, now, skipMuted = true))
    }

    // ---- the files shared with the desktop (copied into the APK by the hivoUi task) ----

    private fun repo(path: String): File {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            val f = File(dir, path)
            if (f.exists()) return f
            dir = dir.parentFile
        }
        error("$path not found")
    }

    @Test
    fun pageScriptsTakeTheJob() {
        val watch = repo("hivomax/src/autoreply.js").readText()
        val step = repo("hivomax/src/broadcast.js").readText()
        for (s in listOf(watch, step)) assertEquals(1, Regex("__JOB__").findAll(s).count())
        // the phone's modes and reports
        assertTrue(watch.contains("case 'list'"))
        assertTrue(watch.contains("narrow"))
        assertTrue(watch.contains("muted"))
        assertTrue(watch.contains("'\u2063HVA:'"))
        assertTrue(step.contains("'\u2063HVB:'"))
        assertTrue(step.contains("job.here"))
        val job = JSONObject().put("mode", "open").put("name", "Анна \"А\" </script>").put("nonce", "n")
        val s = watch.replace("__JOB__", job.toString())
        assertFalse(s.contains("__JOB__"))
        assertTrue(s.contains("\"mode\":\"open\""))
    }

    @Test
    fun settingsPageHasEveryFieldOfTheSharedModule() {
        val module = repo("hivomax/ui/autoreply.js").readText()
        val page = repo("hivomax-android/app/src/main/assets/ui/settings.html").readText()
        val ids = Regex("\\$\\('#([A-Za-z0-9]+)'\\)").findAll(module).map { it.groupValues[1] }.toSet() +
            Regex("'#(ai[A-Za-z0-9]+)'").findAll(module).map { it.groupValues[1] }.toSet()
        assertTrue(ids.size > 20)
        for (id in ids) {
            val tabs = id.startsWith("aiTab") || id.startsWith("aiPane")
            if (tabs && id.removePrefix("aiTab").removePrefix("aiPane").isEmpty()) continue
            assertTrue("settings.html has no #$id", page.contains("id=\"$id\""))
        }
        for (x in listOf("Settings", "Chats", "Journal")) {
            assertTrue(page.contains("id=\"aiTab$x\""))
            assertTrue(page.contains("id=\"aiPane$x\""))
        }
        assertTrue(page.contains("<script src=\"autoreply.js\"></script>"))
    }
}
