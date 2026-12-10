package app.hivo.max

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    @Test
    fun unreadFromTitle() {
        assertEquals(3, Rules.parseUnread("(3) MAX"))
        assertEquals(12, Rules.parseUnread("MAX (12)"))
        assertEquals(0, Rules.parseUnread("MAX"))
        assertEquals(0, Rules.parseUnread(null))
        assertEquals(0, Rules.parseUnread("(без чисел) MAX"))
    }

    @Test
    fun navigation() {
        assertEquals(Rules.Nav.INSIDE, Rules.navigation("https://web.max.ru/123"))
        assertEquals(Rules.Nav.INSIDE, Rules.navigation("https://id.vk.com/auth"))
        assertEquals(Rules.Nav.EXTERNAL, Rules.navigation("https://example.com/"))
        assertEquals(Rules.Nav.EXTERNAL, Rules.navigation("https://max.ru.evil.com/"))
        assertEquals(Rules.Nav.EXTERNAL, Rules.navigation("http://web.max.ru/"))
        assertEquals(Rules.Nav.EXTERNAL, Rules.navigation("tel:+79990000000"))
        assertEquals(Rules.Nav.BLOCK, Rules.navigation("intent://scan/#Intent;scheme=zxing;end"))
        assertEquals(Rules.Nav.BLOCK, Rules.navigation("file:///sdcard/DCIM/a.jpg"))
        assertEquals(Rules.Nav.BLOCK, Rules.navigation("content://media/external/images/1"))
        assertTrue(Rules.hostAllowed("st.max.ru"))
        assertFalse(Rules.hostAllowed("notmax.ru"))
    }

    @Test
    fun initials() {
        assertEquals("РА", Rules.initials("Работа"))
        assertEquals("ЛД", Rules.initials("Личный дом"))
        assertEquals("А12", Rules.initials("Аккаунт 12"))
        assertEquals("ОВ", Rules.initials("ООО «Вектор»"))
        assertEquals("?", Rules.initials("  "))
    }

    @Test
    fun fileNames() {
        assertEquals("passwd", Rules.safeFileName("../../etc/passwd"))
        assertEquals("a.txt", Rules.safeFileName("C:\\Windows\\a.txt"))
        assertEquals("file", Rules.safeFileName(""))
        assertEquals("file", Rules.safeFileName(".."))
        assertEquals("abc.pdf", Rules.safeFileName("a<b>c.pdf"))
        val long = Rules.safeFileName("x".repeat(300) + ".jpg")
        assertEquals(120, long.length)
        assertTrue(long.endsWith(".jpg"))
    }

    @Test
    fun unreadText() {
        assertEquals("1 непрочитанное сообщение", Hub.unreadText(1))
        assertEquals("3 непрочитанных сообщения", Hub.unreadText(3))
        assertEquals("11 непрочитанных сообщений", Hub.unreadText(11))
        assertEquals("21 непрочитанное сообщение", Hub.unreadText(21))
    }
}
