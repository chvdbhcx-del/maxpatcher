package app.hivo.max

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ProxyTest {
    private fun ok(t: String) = Proxy.parse(t).getOrThrow()

    @Test
    fun forms() {
        assertEquals(Proxy.Spec("http", "1.2.3.4", 3128), ok("1.2.3.4:3128"))
        assertEquals(Proxy.Spec("http", "1.2.3.4", 3128, "u", "p:w"), ok("http://u:p:w@1.2.3.4:3128/"))
        assertEquals(Proxy.Spec("http", "proxy.example.com", 8080, "u", "p"), ok("proxy.example.com:8080:u:p"))
        assertEquals(Proxy.Spec("socks5", "1.2.3.4", 1080), ok(" socks5://1.2.3.4:1080 "))
        assertEquals("socks5://1.2.3.4:1080", ok("socks5h://1.2.3.4:1080").rule())
        assertEquals(Proxy.Spec("socks5", "1.2.3.4", 1080, "u", "p:w"), ok("socks5://u:p:w@1.2.3.4:1080"))
        assertTrue(ok("socks5://u:p@1.2.3.4:1080").relayed)
        assertFalse(ok("socks5://1.2.3.4:1080").relayed || ok("http://u:p@1.2.3.4:3128").relayed)
    }

    @Test
    fun refused() {
        for (t in listOf("1.2.3.4", "1.2.3.4:0", "1.2.3.4:99999", "https://1.2.3.4:443", "ftp://1.2.3.4:21", "socks5://${"u".repeat(256)}:p@1.2.3.4:1080", ":80")) {
            assertTrue(t, Proxy.parse(t).isFailure)
        }
    }
}
