package app.hivo.max

import java.net.URI

/** Small pure helpers, unit-tested on the JVM (src/test). */
object Rules {
    const val START_URL = "https://web.max.ru/"

    /** What the page watchdog does with one loaded page (as in the Windows app, main.rs watch_verdict). */
    enum class Watch { FINE, PING, RELOAD }

    const val PING_OPEN_MS = 10_000L
    const val PING_HIDDEN_MS = 30_000L
    /** No sign of life this long after loading or the last answer: the page is stuck (blank, white, frozen). */
    const val STUCK_OPEN_MS = 45_000L
    const val STUCK_HIDDEN_MS = 120_000L
    /** Still on about:blank this long after it was loaded. */
    const val BLANK_STUCK_MS = 20_000L

    /**
     * [since]: when the page was loaded or last answered; [pingedAt]: last asked (0 = never); [open]: the account on
     * screen; [blank]: about:blank; [failures]: recent ones, each makes the wait longer (backoff).
     */
    fun watchVerdict(now: Long, since: Long, pingedAt: Long, open: Boolean, blank: Boolean, failures: Int): Watch {
        val k = 1 + failures
        val quiet = now - since
        if ((blank && quiet >= BLANK_STUCK_MS * k) || quiet >= (if (open) STUCK_OPEN_MS else STUCK_HIDDEN_MS) * k) return Watch.RELOAD
        val every = if (open) PING_OPEN_MS else PING_HIDDEN_MS
        return if (pingedAt == 0L || now - pingedAt >= every) Watch.PING else Watch.FINE
    }
    /** WebViewAssetLoader's host for the app's own pages (settings, demo). */
    const val ASSETS_HOST = "appassets.androidplatform.net"

    /** Hosts a Max page may open inside its own WebView (sign-in, CDN, VK ID); anything else goes to the browser. */
    val ALLOWED_HOSTS = listOf(
        "max.ru", "oneme.ru", "vk.ru", "vk.com", "vkontakte.ru", "ok.ru", "okcdn.ru", "mycdn.me",
        "vkuser.net", "userapi.com", "mail.ru", "gosuslugi.ru",
    )

    /** Origins whose pages may talk to the app (unread hints, downloads) and get the guard script's reports. */
    val MAX_ORIGINS = setOf("https://web.max.ru")

    fun hostAllowed(host: String?): Boolean {
        val h = host?.lowercase()?.trimEnd('.') ?: return false
        return ALLOWED_HOSTS.any { h == it || h.endsWith(".$it") }
    }

    /** Where a link goes: stay in the account's WebView, the system browser / dialer, or nowhere. */
    enum class Nav { INSIDE, EXTERNAL, BLOCK }

    fun navigation(url: String): Nav {
        val uri = try {
            URI(url)
        } catch (_: Exception) {
            return Nav.BLOCK
        }
        return when (uri.scheme?.lowercase()) {
            "https" -> if (hostAllowed(uri.host)) Nav.INSIDE else Nav.EXTERNAL
            "http" -> Nav.EXTERNAL
            "tel", "mailto" -> Nav.EXTERNAL
            "about", "blob", "data" -> Nav.INSIDE
            else -> Nav.BLOCK // intent:, file:, content:, javascript: and app schemes
        }
    }

    /** "(3) MAX", "MAX (12)" → the number in the first brackets; otherwise 0. */
    fun parseUnread(title: String?): Int {
        val t = title ?: return 0
        val start = t.indexOf('(')
        if (start < 0) return 0
        val end = t.indexOf(')', start + 1)
        if (end < 0) return 0
        return t.substring(start + 1, end).filter { it in '0'..'9' }.take(6).toIntOrNull() ?: 0
    }

    /** Initials for an account tile, as hvInitials in hivomax/ui/icons.js: "Работа" → "РА", "Аккаунт 12" → "А12". */
    fun initials(name: String): String {
        val words = name.trim().split(Regex("\\s+"))
            .map { w -> w.filter { it.isLetterOrDigit() } }
            .filter { it.isNotEmpty() }
        if (words.isEmpty()) {
            val t = name.trim()
            if (t.isEmpty()) return "?"
            return String(Character.toChars(t.codePointAt(0)))
        }
        // a phone number: its last two digits, the first ones are the same for everybody
        if (words.none { w -> w.any { it.isLetter() } }) return words.joinToString("").takeLast(2)
        fun first(w: String) = String(Character.toChars(w.codePointAt(0)))
        if (words.size > 1 && words[1].all { it in '0'..'9' }) {
            return (first(words[0]) + words[1].take(2)).uppercase()
        }
        return if (words.size > 1) (first(words[0]) + first(words[1])).uppercase()
        else words[0].codePoints().limit(2).toArray().let { String(it, 0, it.size) }.uppercase()
    }

    /** A file name safe to save: no path, no control or reserved characters, not empty, at most 120 chars. */
    fun safeFileName(name: String?): String {
        val base = (name ?: "").substringAfterLast('/').substringAfterLast('\\')
            .filter { it >= ' ' && it !in "<>:\"|?*" }
            .trim().trimStart('.')
        val cleaned = base.ifBlank { "file" }
        if (cleaned.length <= 120) return cleaned
        val dot = cleaned.lastIndexOf('.')
        val ext = if (dot > 0 && cleaned.length - dot <= 12) cleaned.substring(dot) else ""
        return cleaned.take(120 - ext.length) + ext
    }
}
