package app.hivo.max

import android.os.ParcelFileDescriptor
import android.util.Log
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.DataInputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

@RunWith(AndroidJUnit4::class)
class SocksWebViewTest {
    private val ins = InstrumentationRegistry.getInstrumentation()
    private val asked = CopyOnWriteArrayList<String>()
    private val server = ServerSocket(0, 50, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))

    private fun proxy() = thread(isDaemon = true) {
        while (true) {
            val s = server.accept()
            thread(isDaemon = true) {
                try {
                    val i = DataInputStream(s.getInputStream()); val o = s.getOutputStream()
                    i.readByte(); i.readFully(ByteArray(i.readUnsignedByte())); o.write(byteArrayOf(5, 2))
                    i.readByte()
                    val u = String(ByteArray(i.readUnsignedByte()).also(i::readFully)); val p = String(ByteArray(i.readUnsignedByte()).also(i::readFully))
                    if (u != "u" || p != "secret") { o.write(byteArrayOf(1, 1)); s.close(); return@thread }
                    o.write(byteArrayOf(1, 0)); i.readFully(ByteArray(3))
                    check(i.readByte().toInt() == 3)
                    val name = String(ByteArray(i.readUnsignedByte()).also(i::readFully)); val port = i.readUnsignedShort()
                    asked += name
                    val up = Socket(name, port)
                    o.write(byteArrayOf(5, 0, 0, 1, 0, 0, 0, 0, 0, 0))
                    thread(isDaemon = true) { runCatching { up.getInputStream().copyTo(o) }; s.close() }
                    runCatching { i.copyTo(up.getOutputStream()) }; up.close()
                } catch (e: Exception) { Log.i("SOCKSTEST", "proxy: $e"); s.close() }
            }
        }
    }

    private fun apply(p: Proxy) {
        val l = CountDownLatch(1)
        ins.runOnMainSync { p.apply { l.countDown() } }
        assertTrue(l.await(20, TimeUnit.SECONDS)); assertTrue(p.applied)
    }

    private fun load(url: String): String {
        val l = CountDownLatch(1); var out = ""; var last = ""
        ins.runOnMainSync {
            WebView(ins.targetContext).apply {
                settings.javaScriptEnabled = true
                webViewClient = object : WebViewClient() {
                    override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) { if (r.isForMainFrame) { out = "error ${e.description}"; l.countDown() } }
                    override fun onPageFinished(v: WebView, u: String) { last = "finished $u"; android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ if (out.isEmpty()) out = "ok ${v.title}"; l.countDown() }, 1500) }
                }
                clearCache(true); loadUrl(url)
            }
        }
        val inTime = l.await(60, TimeUnit.SECONDS); Log.i("SOCKSTEST", "$url in time $inTime $last -> $out, asked $asked"); assertTrue(inTime); return out
    }

    private fun relayOf(p: Proxy) = Proxy::class.java.getDeclaredField("relay").apply { isAccessible = true }.get(p) as SocksRelay

    private fun sh(cmd: String) = ParcelFileDescriptor.AutoCloseInputStream(ins.uiAutomation.executeShellCommand(cmd)).use { String(it.readBytes()).trim() }

    @Test
    fun webViewThroughLoginProxy() {
        proxy()
        val p = Proxy(ins.targetContext)
        val why = p.set("socks5://u:secret@127.0.0.1:${server.localPort}")
        Log.i("SOCKSTEST", "check: $why")
        assertEquals(null, why)
        apply(p)
        assertEquals("ok Example Domain", load("https://example.com/"))
        assertTrue("example.com" in asked)
        assertTrue(load("https://web.max.ru/").startsWith("ok"))
        // another app (the shell's uid) gets no answer from the relay, but gets one from an unguarded one
        val open = SocksRelay("127.0.0.1", server.localPort, "u", "secret") { true }
        val stranger = sh("sh /data/local/tmp/knock.sh ${relayOf(p).localPort}"); val control = sh("sh /data/local/tmp/knock.sh ${open.localPort}")
        Log.i("SOCKSTEST", "stranger='$stranger' control='$control'")
        assertEquals("0500", control); assertEquals("", stranger)
        // a wrong password: the page fails and nothing goes straight
        assertNotEquals(null, p.set("socks5://u:bad@127.0.0.1:${server.localPort}"))
        assertEquals(null, p.set("socks5://u:bad@127.0.0.1:${server.localPort}", force = true))
        apply(p); asked.clear()
        assertTrue(load("https://example.org/").startsWith("error")); assertTrue(asked.isEmpty())
        // off again
        assertEquals(null, p.set("")); apply(p)
        assertEquals("ok Example Domain", load("https://example.com/")); assertTrue(asked.isEmpty())
        Log.i("SOCKSTEST", "ALL PASSED")
    }
}
