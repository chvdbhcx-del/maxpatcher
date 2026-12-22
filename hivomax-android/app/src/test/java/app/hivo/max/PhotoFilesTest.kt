package app.hivo.max

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

class PhotoFilesTest {
    private val jpg = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 1, 2, 3, 4)

    private fun send(bytes: ByteArray, size: Int = bytes.size, name: String = "001.png", dir: String = "Чат 2026"): PhotoFiles.Done? {
        val p = PhotoFiles()
        assertTrue(p.start("acc", "a1", name, dir, size))
        for (i in bytes.indices step 3) {
            if (!p.piece("acc", "a1", Base64.getEncoder().encodeToString(bytes.copyOfRange(i, minOf(i + 3, bytes.size))))) return null
        }
        return p.end("acc", "a1")
    }

    @Test
    fun piecesMakeOneFile() {
        val d = send(jpg)!!
        assertArrayEquals(jpg, d.bytes)
        // the bytes decide the extension, not the name
        assertEquals("001.jpg", d.name)
        assertEquals("image/jpeg", d.mime)
        assertEquals("Чат 2026", d.dir)
        assertNull(send(jpg, size = 100))
        assertNull(send(jpg, size = 4))
    }

    @Test
    fun anErrorPageIsNotAPhoto() = assertNull(send("<html>404</html>".toByteArray()))

    @Test
    fun noWayOutOfTheFolder() {
        val d = send(jpg, name = "../../x.apk", dir = "../..")!!
        assertEquals("x.jpg", d.name)
        assertFalse(d.dir.contains('/') || d.dir.contains(".."))
    }

    @Test
    fun badStarts() {
        val p = PhotoFiles()
        assertFalse(p.start("a", "');x('", "x", "", 5))
        assertFalse(p.start("a", "b", "x", "", 0))
        assertFalse(p.start("a", "b", "x", "", Int.MAX_VALUE))
    }

    @Test
    fun webpAndErrorPagesAreSavedAgain() {
        val u = "https://i.oneme.ru/i?r=abc&fn=w_720"
        assertTrue(PhotoFiles.wantsNormal(u, "image/webp"))
        assertTrue(PhotoFiles.wantsNormal(u, "text/html; charset=utf-8"))
        assertFalse(PhotoFiles.wantsNormal(u, "image/jpeg"))
        assertFalse(PhotoFiles.wantsNormal("https://st.max.ru/emojis/1_96.webp", "image/webp"))
        assertFalse(PhotoFiles.wantsNormal("https://evil.example/?x=oneme.ru/i?r=1", "image/webp"))
    }
}
