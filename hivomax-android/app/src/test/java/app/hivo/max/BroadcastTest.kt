package app.hivo.max

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.SecureRandom

/** «Рассылка по базе»: the same cases as the Windows app's hivomax/src/broadcast.rs tests. */
class BroadcastTest {
    private val B = Broadcast

    @Test
    fun notFoundLinesForTelegram() {
        fun r(p: String, n: String, s: Broadcast.RStatus) = Broadcast.Recipient(p, n, s)
        val list = listOf(
            r("+79990001122", "Анна", Broadcast.RStatus.NOT_FOUND),
            r("+79990001123", "Пётр;\tИванов", Broadcast.RStatus.NOT_FOUND),
            r("+79990001124", "", Broadcast.RStatus.NOT_FOUND),
            r("+79990001125", "Олег", Broadcast.RStatus.SENT),
            r("+79990001126", " ; ", Broadcast.RStatus.NOT_FOUND),
        )
        assertEquals("+79990001122; Анна\r\n+79990001123; Пётр Иванов\r\n+79990001124\r\n+79990001126\r\n", B.notFoundLines(list))
    }

    @Test
    fun phones() {
        assertEquals("+79991234567", B.normalizePhone("8 (999) 123-45-67"))
        assertEquals("+79991234567", B.normalizePhone("+7 999 123 45 67"))
        assertEquals("+79991234567", B.normalizePhone("79991234567"))
        assertEquals("+79991234567", B.normalizePhone("9991234567"))
        assertEquals("+375291234567", B.normalizePhone("+375 29 123-45-67"))
        assertNull(B.normalizePhone("12345"))
        assertNull(B.normalizePhone("Иван"))
    }

    @Test
    fun listDedupesAndSkipsSent() {
        val done = setOf("+79990000001")
        val text = "телефон;имя\n+7 999 000-00-01;Пётр\n89990000002;Анна\n8 999 000 00 02, Анна\nИрина\t9990000003\n\n123\n"
        val (list, info) = B.parseList(text, emptyList(), done)
        assertEquals(2, list.size)
        assertEquals("+79990000002", list[0].phone)
        assertEquals("Анна", list[0].name)
        assertEquals("Ирина", list[1].name)
        assertEquals(1, info.alreadySent)
        assertEquals(1, info.duplicates)
        assertEquals(listOf("123"), info.invalid)
        val (again, info2) = B.parseList("89990000002", list, done)
        assertTrue(again.isEmpty())
        assertEquals(1, info2.duplicates)
    }

    @Test
    fun variantsAndNames() {
        val v = B.splitVariants("Привет, {имя}!\nСтрока 2\n---\n{имя|Здравствуйте}, мы переехали\n----\n\n")
        assertEquals(2, v.size)
        assertEquals("Привет, {имя}!\nСтрока 2", v[0])
        assertEquals("Привет, Анна!\nСтрока 2", B.render(v[0], "Анна"))
        assertEquals("Привет!\nСтрока 2", B.render(v[0], ""))
        assertEquals("Здравствуйте, мы переехали", B.render(v[1], ""))
        assertEquals("Ян: {other} {", B.render("{Name}: {other} {", "Ян"))
    }

    @Test
    fun limits() {
        val l = Broadcast.Limits(perHour = 2, perDay = 3)
        val now = 100_000L
        assertEquals(0L, B.limitWait(emptyList(), now, l))
        assertEquals(0L, B.limitWait(listOf(now - 100), now, l))
        assertEquals(3500L, B.limitWait(listOf(now - 100, now - 50), now, l))
        assertEquals(86_400L - 7000, B.limitWait(listOf(now - 7000, now - 5000, now - 4000), now, l))
        val c = Broadcast.Limits(pauseMinS = 1, pauseMaxS = 2, perHour = 500, perDay = 0).clamp()
        assertEquals(listOf(30, 40, 30, 1), listOf(c.pauseMinS, c.pauseMaxS, c.perHour, c.perDay))
        val rnd = SecureRandom()
        repeat(50) {
            val p = B.pauseSecs(Broadcast.Limits(), rnd.nextLong())
            assertTrue(p in 2100..3600)
        }
    }

    @Test
    fun variantsRandomWithoutRepeat() {
        assertEquals(0, B.pickVariant(1, 0, 7))
        val seen = IntArray(3)
        var last: Int? = null
        val rnd = SecureRandom()
        repeat(3000) {
            val v = B.pickVariant(3, last, rnd.nextLong())
            assertTrue(v < 3)
            assertNotEquals(last, v)
            seen[v]++
            last = v
        }
        assertTrue(seen.joinToString(), seen.all { it > 800 })
        assertEquals(1, B.pickVariant(3, 9, 4))
    }

    @Test
    fun outcomes() {
        val t = "Слишком много сообщений"
        assertEquals(Broadcast.Outcome.Sent, B.outcome("ok", t, "settle"))
        assertEquals(false, (B.outcome("limited", t, "chat") as Broadcast.Outcome.Limited).afterSend)
        assertEquals(true, (B.outcome("limited_after_send", t, "sent") as Broadcast.Outcome.Limited).afterSend)
        assertTrue(B.outcome("weird", t, "sent") is Broadcast.Outcome.Unknown)
        assertTrue(B.outcome("weird", t, "chat") is Broadcast.Outcome.Failed)
        assertTrue(B.outcome("logged_out", t, "start") is Broadcast.Outcome.AccountOff)
    }

    private fun m(o: Int, l: Int, k: String) = Broadcast.Mark(o, l, k)

    @Test
    fun marksBecomeFormats() {
        assertEquals("Привет, Анна!" to listOf(m(8, 4, "b")), B.parseMarks("Привет, **Анна**!"))
        assertEquals("курсив и старое" to listOf(m(0, 6, "i"), m(9, 6, "s")), B.parseMarks("__курсив__ и ~~старое~~"))
        assertEquals("a b c d e" to listOf(m(2, 5, "b"), m(4, 1, "i")), B.parseMarks("a **b __c__ d** e"))
        for (t in listOf("2*3*4", "file_name_x", "**", "** a", "**  **", "a ** b", "~~~~", "**не\nзакрыто**", "* один *", "https://x.ru/a__b", "`код` [ссылка] ||спойлер||")) {
            assertEquals(t, t to emptyList<Broadcast.Mark>(), B.parseMarks(t))
        }
        assertEquals("раз\nдва" to listOf(m(0, 3, "b"), m(4, 3, "b")), B.parseMarks("**раз**\n**два**"))
        assertEquals("😀 жирный" to listOf(m(3, 6, "b")), B.parseMarks("😀 **жирный**"))
        assertEquals("😀" to listOf(m(0, 2, "b")), B.parseMarks("**😀**"))
        assertEquals("Здравствуйте, Анна!" to listOf(m(14, 4, "b")), B.parseMarks(B.render("Здравствуйте, **{имя}**!", "Анна")))
        assertEquals("Здравствуйте!", B.render("Здравствуйте, **{имя}**!", ""))
        assertEquals("**Друг**, привет", B.render("**{имя|Друг}**, привет", ""))
    }

    @Test
    fun jobGetsPlainTextAndMarks() {
        val j = B.stepJob("abc", "+79990000001", "Привет, **Анна**!", emptyList())
        assertEquals("Привет, Анна!", j.getString("text"))
        assertEquals(8, j.getJSONArray("marks").getJSONObject(0).getInt("offset"))
        assertEquals("abc", j.getString("nonce"))
        val f = B.stepJob("n1", "+7", "t", listOf(Triple("", "", 1), Triple("", "", 3)))
        assertEquals(76_000L, f.getLong("uploadMs"))
        assertEquals(B.csvSafe("=HYPERLINK(1)"), "'=HYPERLINK(1)")
        assertEquals(B.csvSafe("+79990001122"), "+79990001122")
        assertEquals(B.csvSafe("Анна"), "Анна")
    }

    private fun f(id: String, v: Int?, mime: String) = Broadcast.Attachment(id, id, mime, 1, listOfNotNull(v))

    @Test
    fun attachments() {
        assertEquals("image/jpeg", B.mimeOf("Фото.JPG", ""))
        assertEquals("application/pdf", B.mimeOf("price.pdf", "application/octet-stream"))
        assertEquals("image/png", B.mimeOf("x.bin", "image/png"))
        val all = listOf(f("1", null, "x"), f("2", 1, "y"), f("3", 0, "z"))
        assertEquals(listOf("x", "z"), B.docsFor(all, 0).map { it.mime })
        assertEquals(listOf("x", "y"), B.docsFor(all, 1).map { it.mime })
        assertEquals(listOf("x"), B.docsFor(all, 2).map { it.mime })
    }

    @Test
    fun photosFromTheVariantsOwnSet() {
        val all = listOf(
            f("s1", null, "image/jpeg"), f("s2", null, "image/png"),
            f("a1", 0, "image/jpeg"), f("a2", 0, "video/mp4"), f("a3", 0, "image/webp"),
            f("b1", 1, "image/jpeg"), f("doc", null, "application/pdf"), f("docA", 0, "application/pdf"),
        )
        fun ids(v: List<Broadcast.Attachment>) = v.map { it.id }
        for (i in 0 until 50L) {
            var r = i
            val got = ids(B.pickFiles(all, 0, 1, emptyList()) {
                r = r * 6364136223846793005L + 1
                r ushr 7
            })
            assertEquals(got.toString(), 3, got.size)
            assertTrue(got[0] in listOf("a1", "a2", "a3"))
            assertEquals(listOf("doc", "docA"), got.drop(1))
        }
        val got = ids(B.pickFiles(all, 2, 1, emptyList()) { 0 })
        assertTrue(got[0] in listOf("s1", "s2"))
        assertEquals(2, got.size)
        assertEquals(listOf("b1", "doc"), ids(B.pickFiles(all, 1, 5, emptyList()) { 3 }))
        assertEquals(listOf("a1", "a2", "a3"), ids(B.pickFiles(all, 0, 0, emptyList()) { 1 }).take(3).sorted())
        for (k in 0 until 20L) {
            val g = ids(B.pickFiles(all, 0, 2, listOf("a1", "a2")) { k })
            assertTrue(g.toString(), "a3" in g)
        }
        val both = listOf(Broadcast.Attachment("c1", "c1", "image/jpeg", 1, listOf(0, 1)), f("d1", 2, "image/jpeg"))
        assertEquals(listOf("c1"), ids(B.pickFiles(both, 1, 1, emptyList()) { 0 }))
        assertEquals(listOf("d1"), ids(B.pickFiles(both, 2, 1, emptyList()) { 0 }))
        val old = Broadcast.Attachment.fromJson(JSONObject("""{"id":"x","name":"x","mime":"image/png","size":1,"variant":2}"""))
        assertEquals(listOf(2), old.variants)
        assertTrue("\"variant\"" !in old.toJson().toString())
        assertEquals(listOf(1, 3), B.cleanVariants(listOf(3, 1, 3, 99)))
        assertEquals(3, B.photosPerMessage(3, 0))
        assertEquals(Broadcast.MAX_PER_MESSAGE, B.photosPerMessage(30, 0))
        assertEquals(3, B.photosPerMessage(3, 5))
    }

    @Test
    fun bookRoundTripAndNoResumeAfterRestart() {
        val b = Broadcast.Book()
        b.campaign.variants = listOf("Привет")
        b.campaign.recipients += Broadcast.Recipient("+79990000001", "Анна")
        b.campaign.phase = Broadcast.Phase.RUNNING
        b.donePhones += "+79990000002"
        b.log["a"] = mutableListOf(5L, 6L)
        val back = Broadcast.Book.fromJson(JSONObject(b.toJson().toString()))
        assertEquals(Broadcast.Phase.PAUSED, back.campaign.phase)
        assertEquals("Анна", back.campaign.recipients[0].name)
        assertEquals(setOf("+79990000002"), back.donePhones.toSet())
        assertEquals(listOf(5L, 6L), back.log["a"])
    }
}
