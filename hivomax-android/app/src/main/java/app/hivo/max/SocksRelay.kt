package app.hivo.max

import android.os.ParcelFileDescriptor
import android.system.Os
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

/**
 * A SOCKS5 proxy with a login for a WebView, which cannot log in to one itself: the WebView goes to this relay on
 * 127.0.0.1 (no login), the relay goes to the real proxy and logs in. After the login the bytes pass unchanged both
 * ways, so the real proxy also resolves the names. If the proxy fails, the connection fails: nothing goes straight.
 */
class SocksRelay(private val host: String, private val port: Int, private val user: String, private val pass: String,
                 private val ours: (Int) -> Boolean = OwnSockets()) {
    private val loopback = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
    @Volatile private var stopped = false
    @Volatile private var server = ServerSocket(0, BACKLOG, loopback)
    private val live = HashSet<Socket>()

    /** The port on 127.0.0.1, the same for the relay's whole life. */
    val localPort: Int = server.localPort

    init {
        thread(isDaemon = true, name = "socks-relay") { listen() }
    }

    fun stop() {
        stopped = true
        close(server)
        synchronized(live) { live.toList() }.forEach(::close)
    }

    private fun listen() {
        while (!stopped) {
            try {
                val s = server.accept()
                try {
                    thread(isDaemon = true, name = "socks-conn") { serve(s) }
                } catch (_: OutOfMemoryError) { // no room for one more thread
                    close(s)
                }
            } catch (_: IOException) {
                if (stopped) break
                Thread.sleep(RETRY_MS)
                // the system took the listener away: again on the same port, the WebView knows only that one
                if (server.isClosed) runCatching { server = ServerSocket(localPort, BACKLOG, loopback) }
            }
        }
        close(server)
    }

    private fun serve(client: Socket) {
        val up = Socket()
        val both = listOf(client, up)
        synchronized(live) { live.addAll(both) }
        try {
            // another app on the phone may find the port: the user's proxy is not for it
            if (stopped || !ours(client.port)) return
            client.tcpNoDelay = true
            client.soTimeout = TIMEOUT_MS
            greeting(client.getInputStream())
            login(up, host, port, user, pass)
            client.getOutputStream().write(byteArrayOf(5, 0))
            client.soTimeout = 0
            up.soTimeout = 0
            val back = thread(isDaemon = true, name = "socks-back") { pipe(up, client) }
            pipe(client, up)
            back.join()
        } catch (_: Exception) {
        } finally {
            both.forEach(::close)
            synchronized(live) { live.removeAll(both.toSet()) }
        }
    }

    /** One direction, until its end; a break ends the other one too. */
    private fun pipe(from: Socket, to: Socket) {
        try {
            val input = from.getInputStream()
            val out = to.getOutputStream()
            val buf = ByteArray(16 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
            }
            to.shutdownOutput()
        } catch (_: Exception) {
            close(from)
            close(to)
        }
    }

    companion object {
        private const val BACKLOG = 128
        private const val RETRY_MS = 200L
        private const val TIMEOUT_MS = 10_000

        private fun close(c: java.io.Closeable) {
            runCatching { c.close() }
        }

        private fun InputStream.exactly(n: Int): ByteArray {
            val b = ByteArray(n)
            var at = 0
            while (at < n) {
                val r = read(b, at, n - at)
                if (r < 0) throw EOFException("прокси закрыл соединение")
                at += r
            }
            return b
        }

        private fun greeting(input: InputStream) {
            val head = input.exactly(2)
            if (head[0].toInt() != 5) throw IOException("not SOCKS5")
            input.exactly(head[1].toInt() and 0xff)
        }

        /** Connects [s] to the proxy and logs in (RFC 1928, 1929); after it the proxy waits for a request. */
        private fun login(s: Socket, host: String, port: Int, user: String, pass: String) {
            s.tcpNoDelay = true
            s.keepAlive = true
            s.connect(InetSocketAddress(host, port), TIMEOUT_MS)
            s.soTimeout = TIMEOUT_MS
            val input = s.getInputStream()
            val out = s.getOutputStream()
            out.write(if (user.isEmpty()) byteArrayOf(5, 1, 0) else byteArrayOf(5, 2, 0, 2))
            val a = input.exactly(2)
            if (a[0].toInt() != 5) throw IOException("это не SOCKS5 прокси")
            when (a[1].toInt()) {
                0 -> Unit
                2 -> {
                    val u = user.toByteArray()
                    val p = pass.toByteArray()
                    if (user.isEmpty()) throw IOException("прокси требует логин и пароль")
                    out.write(byteArrayOf(1, u.size.toByte()) + u + byteArrayOf(p.size.toByte()) + p)
                    if (input.exactly(2)[1].toInt() != 0) throw IOException("прокси не принял логин и пароль")
                }
                else -> throw IOException(if (user.isEmpty()) "прокси требует логин и пароль" else "прокси не принимает вход по логину")
            }
        }

        /** Opens a tunnel through the proxy to [target]:[targetPort] and closes it; throws why it did not work. */
        fun check(host: String, port: Int, user: String, pass: String, target: String, targetPort: Int) {
            Socket().use { s ->
                login(s, host, port, user, pass)
                val name = target.toByteArray()
                s.getOutputStream().write(byteArrayOf(5, 1, 0, 3, name.size.toByte()) + name +
                    byteArrayOf((targetPort shr 8).toByte(), targetPort.toByte()))
                val code = s.getInputStream().exactly(2)[1].toInt()
                if (code != 0) throw IOException(when (code) {
                    2 -> "прокси запрещает это соединение"
                    3, 4 -> "прокси не нашёл этот адрес"
                    5 -> "сервер отказал прокси в соединении"
                    else -> "прокси ответил ошибкой $code"
                })
            }
        }
    }
}

/**
 * Whether a connection from a port of 127.0.0.1 is this app's own: its other end is then among the process's own
 * sockets (a WebView keeps its network code in the app's process). Android gives no other way to know.
 */
private class OwnSockets : (Int) -> Boolean {
    @Volatile private var seen = false

    override fun invoke(port: Int): Boolean {
        val mine = File("/proc/self/fd").list().orEmpty().any { name -> name.toIntOrNull()?.let { portOf(it) } == port }
        // never seen one of ours: this WebView has its network code elsewhere, and refusing would cut Max off
        if (mine) seen = true
        return mine || !seen
    }

    private fun portOf(fd: Int): Int? = try {
        ParcelFileDescriptor.fromFd(fd).use { d ->
            (Os.getsockname(d.fileDescriptor) as? InetSocketAddress)?.takeIf { it.address?.isLoopbackAddress == true }?.port
        }
    } catch (_: Exception) {
        null // not a socket, or already closed
    }
}
