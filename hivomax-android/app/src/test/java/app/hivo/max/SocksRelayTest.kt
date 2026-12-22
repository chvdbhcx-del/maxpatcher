package app.hivo.max

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.DataInputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

class SocksRelayTest {
    private val lo = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
    private val server = ServerSocket(0, 50, lo)
    private val asked = CopyOnWriteArrayList<String>()
    private var relay: SocksRelay? = null

    /** A proxy that wants u / пароль, writes down who is asked for and then echoes. */
    private fun proxy() = thread(isDaemon = true) {
        while (true) {
            val s = try { server.accept() } catch (_: Exception) { return@thread }
            thread(isDaemon = true) {
                s.use {
                    val i = DataInputStream(it.getInputStream())
                    val o = it.getOutputStream()
                    i.readByte()
                    val methods = ByteArray(i.readUnsignedByte()).also(i::readFully)
                    if (2.toByte() !in methods) { o.write(byteArrayOf(5, -1)); return@use }
                    o.write(byteArrayOf(5, 2))
                    i.readByte()
                    val u = String(ByteArray(i.readUnsignedByte()).also(i::readFully))
                    val p = String(ByteArray(i.readUnsignedByte()).also(i::readFully))
                    if (u != "u" || p != "пароль") { o.write(byteArrayOf(1, 1)); return@use }
                    o.write(byteArrayOf(1, 0))
                    i.readFully(ByteArray(4))
                    val name = String(ByteArray(i.readUnsignedByte()).also(i::readFully))
                    asked += "$name:${i.readUnsignedShort()}"
                    o.write(byteArrayOf(5, if (name == "blocked.example") 2 else 0, 0, 1, 0, 0, 0, 0, 0, 0))
                    i.copyTo(o)
                }
            }
        }
    }

    private fun relay(pass: String = "пароль", ours: (Int) -> Boolean = { true }) =
        SocksRelay("127.0.0.1", server.localPort, "u", pass, ours).also { relay = it }

    /** What a WebView does: SOCKS5 without a login, the name left to the proxy. */
    private fun open(r: SocksRelay, name: String) =
        Socket(java.net.Proxy(java.net.Proxy.Type.SOCKS, InetSocketAddress(lo, r.localPort))).apply {
            soTimeout = 5000
            connect(InetSocketAddress.createUnresolved(name, 443), 5000)
        }

    @After
    fun down() {
        relay?.stop()
        server.close()
    }

    @Test
    fun carriesBothWaysToTheEnd() {
        proxy()
        val r = relay()
        val data = ByteArray(1_000_000) { (it * 31).toByte() }
        repeat(3) {
            open(r, "web.max.ru").use { s ->
                thread(isDaemon = true) { s.getOutputStream().write(data); s.shutdownOutput() }
                assertArrayEquals(data, s.getInputStream().readBytes())
            }
        }
        assertEquals(List(3) { "web.max.ru:443" }, asked)
    }

    private fun refused(r: SocksRelay) = try {
        open(r, "web.max.ru").close()
        fail("connected")
    } catch (_: java.io.IOException) {
    }

    @Test
    fun wrongLoginAndStrangersGetNothing() {
        proxy()
        refused(relay(pass = "x"))
        relay?.stop()
        refused(relay(ours = { false }))
        assertTrue(asked.isEmpty())
    }

    @Test
    fun stopEndsLiveConnections() {
        proxy()
        val r = relay()
        val s = open(r, "web.max.ru")
        r.stop()
        assertEquals(-1, runCatching { s.getInputStream().read() }.getOrDefault(-1))
        refused(r)
    }

    @Test
    fun checkSaysWhy() {
        proxy()
        fun why(user: String, pass: String, name: String) = runCatching {
            SocksRelay.check("127.0.0.1", server.localPort, user, pass, name, 443)
        }.exceptionOrNull()?.message
        assertEquals(null, why("u", "пароль", "web.max.ru"))
        assertEquals("прокси не принял логин и пароль", why("u", "x", "web.max.ru"))
        assertEquals("прокси требует логин и пароль", why("", "", "web.max.ru"))
        assertEquals("прокси запрещает это соединение", why("u", "пароль", "blocked.example"))
    }
}
