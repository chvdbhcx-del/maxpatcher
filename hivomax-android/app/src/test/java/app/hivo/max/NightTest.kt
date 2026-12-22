package app.hivo.max

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** «Автоответ в нерабочее время»: the same cases as the Windows app's hivomax/src/night.rs tests. */
class NightTest {
    private fun utc(y: Long, mo: Int, d: Int, h: Long, mi: Long) = Night.daysFromCivil(y, mo, d) * 86_400 + h * 3600 + mi * 60

    @Test
    fun kyivTimeFollowsSummerTime() {
        assertEquals(0L, Night.daysFromCivil(1970, 1, 1))
        assertEquals(2026L, Night.yearOfDays(Night.daysFromCivil(2026, 12, 31)))
        assertEquals(2027L, Night.yearOfDays(Night.daysFromCivil(2027, 1, 1)))
        assertFalse(Night.euSummer(utc(2026, 3, 29, 0, 59)))
        assertTrue(Night.euSummer(utc(2026, 3, 29, 1, 0)))
        assertTrue(Night.euSummer(utc(2026, 10, 25, 0, 59)))
        assertFalse(Night.euSummer(utc(2026, 10, 25, 1, 0)))
        assertEquals(120L, Night.Zone.KYIV.offsetMin(utc(2026, 12, 17, 12, 0)))
        assertEquals(180L, Night.Zone.KYIV.offsetMin(utc(2026, 7, 1, 12, 0)))
        assertEquals(180L, Night.Zone.MOSCOW.offsetMin(utc(2026, 12, 17, 12, 0)))
        assertEquals(19L * 60, Math.floorMod(Night.localMin(Night.Zone.KYIV, utc(2026, 12, 17, 17, 0)), 1440L))
    }

    @Test
    fun theWindowAndItsNight() {
        val c = Night.Config()
        val day = Night.daysFromCivil(2026, 12, 17)
        assertNull(c.keyAt(utc(2026, 12, 17, 16, 59)))
        assertEquals(day, c.keyAt(utc(2026, 12, 17, 17, 0)))
        assertEquals(day, c.keyAt(utc(2026, 12, 17, 22, 30)))
        assertEquals(day, c.keyAt(utc(2026, 12, 18, 6, 59)))
        assertNull(c.keyAt(utc(2026, 12, 18, 7, 0)))
        assertEquals(day + 1, c.keyAt(utc(2026, 12, 18, 17, 0)))
        assertEquals(0L, Night.windowKey(13 * 60, 14 * 60, 13L * 60 + 5))
        assertNull(Night.windowKey(13 * 60, 14 * 60, 14L * 60))
        assertEquals(0L, Night.windowKey(600, 600, 1440L + 300))
        assertEquals(1L, Night.windowKey(600, 600, 1440L + 600))
    }

    @Test
    fun settingsAreChecked() {
        val c = Night.Config(from = "7:5", to = " 21:30 ", text = "  ", awayMin = 7,
            texts = sortedMapOf("a" to " свой ", "b" to "  ")).clean()
        assertEquals("07:05", c.from)
        assertEquals("21:30", c.to)
        assertEquals(Night.DEFAULT_TEXT, c.text)
        assertEquals(10, c.awayMin)
        assertEquals(1, c.texts.size)
        assertEquals("свой", c.textFor("a"))
        assertTrue(c.textFor("x").endsWith("после 21:30."))
        assertTrue(runCatching { Night.Config(from = "25:00").clean() }.isFailure)
        // the page's JSON comes back the same
        val back = Night.Config.fromJson(c.toJson())
        assertEquals(c.toJson().toString(), back.toJson().toString())
    }

    private fun m(out: Boolean, text: String, t: String) = Ai.ChatMsg(out, text, t)

    @Test
    fun answersOncePerNightOnlyFreshMessages() {
        val night = 20_000L
        val clock = 19 * 60 + 40
        val msgs = listOf(m(false, "Добрый вечер, есть доставка?", "19:35"))
        fun reply(rec: AutoReply.ChatRec?, ms: List<Ai.ChatMsg>, kind: String) =
            Night.decide(rec, kind, ms, 1000, clock, night) == Night.Decision.Reply
        assertTrue(reply(null, msgs, "private"))
        assertFalse(reply(null, msgs, "group"))
        val more = listOf(m(false, "Добрый вечер, есть доставка?", "19:35"), m(false, "Алло?", "19:39"))
        assertFalse(reply(AutoReply.ChatRec(night = night), more, "private"))
        assertTrue(reply(AutoReply.ChatRec(night = night - 1, seenAt = 1), more, "private"))
        assertFalse(reply(null, listOf(m(false, "Счёт пришёл?", "15:10")), "private"))
        assertFalse(reply(null, listOf(m(false, "Счёт пришёл?", "вчера")), "private"))
        val hand = listOf(
            m(false, "Здравствуйте", "19:20"),
            m(true, "Добрый вечер! Сейчас посмотрю", "19:30"),
            m(false, "Спасибо", "19:38"),
        )
        assertEquals(Night.Decision.OperatorPause, Night.decide(null, "private", hand, 1000, clock, night))
        assertFalse(reply(AutoReply.ChatRec(stopped = "остановлено вами"), msgs, "private"))
    }

    @Test
    fun quietHours() {
        val s = Settings.fromJson(org.json.JSONObject("""{"quiet":true,"quiet_from":"9:05","quiet_to":"xx"}"""))
        assertEquals("09:05", s.quietFrom)
        assertEquals("08:00", s.quietTo)
        s.patch(org.json.JSONObject("""{"quiet_from":"22:00"}"""))
        assertEquals(listOf(true, true, false, false), listOf(22 * 60L, 3 * 60L, 8 * 60L, 12 * 60L).map { s.quietAt(it) })
        s.quiet = false
        assertEquals(false, s.quietAt(3 * 60L))
    }
}
