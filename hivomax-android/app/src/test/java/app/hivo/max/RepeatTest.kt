package app.hivo.max

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The rules of «Авто-повтор», the same cases as the Windows app's hivomax/src/repeat.rs tests. */
class RepeatTest {
    private fun cand(key: String, outN: Int, inN: Int, t: Long) = Repeat.Cand(key, key, outN, inN, t, "Здравствуйте", "")

    private fun book(enabledAt: Long) = Repeat.Book().also {
        it.config.enabled = true
        it.config.enabledAt = enabledAt
    }

    @Test
    fun onlyNewChatsWithOneMessageOfOursWait() {
        val b = book(1000)
        Repeat.fold(b, "acc", listOf(cand("a", 1, 0, 2000), cand("old", 1, 0, 500), cand("two", 2, 0, 2000), cand("ans", 1, 1, 2000)), emptyMap(), 3000)
        val w = b.waiting["acc"]!!
        assertTrue("a" in w)
        assertEquals(1, w.size)
        assertEquals(2000 + 24 * 3600L, Repeat.dueAt(w["a"]!!, b.config))
    }

    @Test
    fun answerOrOwnMessageCancelsAndNeverAgain() {
        val b = book(0)
        Repeat.fold(b, "acc", listOf(cand("a", 1, 0, 10), cand("b", 1, 0, 10)), emptyMap(), 20)
        val tr = mapOf("a" to Repeat.Tracked(1, 1), "b" to Repeat.Tracked(0, 2))
        val lines = Repeat.fold(b, "acc", emptyList(), tr, 30)
        assertEquals(2, lines.size)
        assertTrue(b.waiting["acc"]!!.isEmpty())
        // the client's message is deleted later: still never again
        Repeat.fold(b, "acc", listOf(cand("a", 1, 0, 10)), emptyMap(), 40)
        assertTrue(b.waiting["acc"]!!.isEmpty())
    }

    @Test
    fun lostChatIsDroppedAfterThreeDays() {
        val b = book(0)
        Repeat.fold(b, "acc", listOf(cand("a", 1, 0, 10)), emptyMap(), 20)
        Repeat.fold(b, "acc", emptyList(), emptyMap(), 100)
        assertTrue("a" in b.waiting["acc"]!!)
        Repeat.fold(b, "acc", emptyList(), emptyMap(), 100 + Repeat.LATE_SECS + 1)
        assertTrue(b.waiting["acc"]!!.isEmpty())
    }

    @Test
    fun textAndNight() {
        val c = Repeat.Config()
        assertEquals("Добрый вечер", Repeat.textFor(Repeat.Track(text = "Добрый вечер"), c))
        assertEquals(c.text, Repeat.textFor(Repeat.Track(media = "🖼 Фото"), c))
        c.what = "own"
        assertEquals(c.text, Repeat.textFor(Repeat.Track(text = "Добрый вечер"), c))
        assertTrue(Repeat.isNight(22 * 60))
        assertTrue(Repeat.isNight(3 * 60))
        assertFalse(Repeat.isNight(9 * 60))
        assertFalse(Repeat.isNight(20 * 60 + 59))
    }

    @Test
    fun configIsChecked() {
        val c = Repeat.Config(afterH = 5, what = "x", dailyLimit = 0)
        c.check()
        assertEquals(24, c.afterH)
        assertEquals("same", c.what)
        assertEquals(1, c.dailyLimit)
    }

    @Test
    fun dailyLimitCountsLast24Hours() {
        assertEquals(2, Repeat.sentInDay(listOf(10L, 100_000L, 150_000L), 160_000))
    }

    @Test
    fun bookSurvivesJson() {
        val b = book(5)
        Repeat.fold(b, "acc", listOf(cand("a", 1, 0, 10)), emptyMap(), 20)
        b.sent.getOrPut("acc") { ArrayList() }.add(30)
        b.log(40, "acc", "Анна", "текст", "sent", "")
        val c = Repeat.Book.fromJson(JSONObject(b.toJson().toString()))
        assertTrue(c.config.enabled)
        assertEquals(5L, c.config.enabledAt)
        assertEquals(10L, c.waiting["acc"]!!["a"]!!.sentAt)
        assertEquals(listOf(30L), c.sent["acc"])
        assertEquals("sent", c.journal.first().result)
    }
}
