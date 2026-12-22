package app.hivo.max

import java.io.ByteArrayOutputStream
import java.util.Base64

/**
 * Pictures that hivomax/src/photos.js hands over in base64 pieces, the port of hivomax/src/photos.rs: only jpg, png
 * and gif bytes come out, the extension follows the bytes, names are cleaned. Downloads.kt writes the files.
 */
class PhotoFiles {
    class Done(val name: String, val dir: String, val mime: String, val bytes: ByteArray)
    private class Pending(val name: String, val dir: String, val size: Int, val out: ByteArrayOutputStream = ByteArrayOutputStream())

    private val pending = HashMap<Pair<String, String>, Pending>()

    /** False: refused, tell the page. */
    fun start(account: String, id: String, name: String, dir: String, size: Int): Boolean {
        if (!goodId(id) || size <= 0 || size > MAX_BYTES) return false
        // a page that was reloaded half-way leaves its pieces behind
        if (pending.size >= MAX_PENDING) pending.clear()
        pending[account to id] = Pending(name, dir, size)
        return true
    }

    fun piece(account: String, id: String, data: String): Boolean {
        val p = pending[account to id] ?: return true // already answered
        val b = runCatching { Base64.getDecoder().decode(data) }.getOrNull()
        if (b == null || p.out.size() + b.size > p.size) {
            pending.remove(account to id)
            return false
        }
        p.out.write(b)
        return true
    }

    /** The whole picture; null: pieces are missing or it is not a picture (an error page). */
    fun end(account: String, id: String): Done? {
        val p = pending.remove(account to id) ?: return null
        val bytes = p.out.toByteArray()
        val ext = extension(bytes)
        if (bytes.size != p.size || ext == null) return null
        val stem = Rules.safeFileName(p.name).substringBeforeLast('.').ifBlank { "Фото" }
        val dir = if (p.dir.isBlank()) "" else Rules.safeFileName(p.dir).trimEnd('.', ' ').ifBlank { "Чат" }
        return Done("$stem.$ext", dir, if (ext == "jpg") "image/jpeg" else "image/$ext", bytes)
    }

    companion object {
        private const val MAX_BYTES = 64 * 1024 * 1024
        private const val MAX_PENDING = 8

        /** The ids go back into a script: only what photos.js makes. */
        fun goodId(id: String) = Regex("^[A-Za-z0-9]{1,16}$").matches(id)

        fun extension(b: ByteArray): String? {
            fun starts(vararg x: Int) = b.size >= x.size && x.indices.all { b[it] == x[it].toByte() }
            return when {
                starts(0xff, 0xd8, 0xff) -> "jpg"
                starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) -> "png"
                starts(0x47, 0x49, 0x46, 0x38) -> "gif"
                else -> null
            }
        }

        /** A Max photo about to be saved as webp / avif or as a web page. */
        fun wantsNormal(url: String, mime: String?): Boolean {
            val photo = Regex("^https://([a-z0-9-]+\\.)*oneme\\.ru/[^?#]*\\?([^#]*&)?r=", RegexOption.IGNORE_CASE).containsMatchIn(url)
            val m = mime?.substringBefore(';')?.trim()?.lowercase().orEmpty()
            return photo && (m == "image/webp" || m == "image/avif" || m == "text/html" || m.isEmpty())
        }
    }
}
