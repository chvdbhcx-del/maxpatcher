package app.hivo.max

import org.json.JSONArray
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Cloud updates, the same scheme as the desktop Hivo Max (hivomax/src/update.rs): releases in the public repo
 * chvdbhcx-del/maxpatcher, published by its workflow `hivomax.yml` with the tag `hivomax-vX.Y.Z-build.N`: one
 * release page for both apps (the Windows installer and the APK, with separate checksums per platform). The
 * Android files are the APK and `SHA256SUMS-hivomax-android.txt` signed with minisign (the same Hivo Max key as
 * the desktop app; the trusted comment names the tag). Releases up to 0.1.1 had their own tag
 * `hivomax-android-vX.Y.Z-build.N`, still accepted. Both apps share one version, so a tag's version is this app's. The app checks the list, and on the user's
 * click downloads the signed checksums, checks the signature, downloads the APK, checks its SHA-256 and hands it
 * to Android's package installer, which also insists that the APK is signed with the same key as this app.
 */
object Updater {
    private const val RELEASES = "https://api.github.com/repos/chvdbhcx-del/maxpatcher/releases?per_page=100"
    const val RELEASE_PREFIX = "https://github.com/chvdbhcx-del/maxpatcher/releases/download/"
    /** The common release of both apps; the APK is one of its files. */
    const val TAG_PREFIX = "hivomax-v"
    /** Android-only releases (0.1.0, 0.1.1 and the one bridge release for phones on 0.1.1). */
    const val OLD_TAG_PREFIX = "hivomax-android-v"
    const val SUMS_NAME = "SHA256SUMS-hivomax-android.txt"
    private const val MAX_APK = 200L * 1024 * 1024
    private const val MAX_SMALL = 2L * 1024 * 1024

    /** Hivo Max update key (minisign, key id D6022E365AB58E35), the same as in hivomax/src/update.rs. */
    const val PUBLIC_KEY = "RWQ1jrVaNi4C1t+8CrboABU47ay/EUXl8w2LYFiTLyGnofg1QKRDlF9Y"

    data class Update(
        val tag: String,
        val version: String,
        val build: Int,
        val apkUrl: String,
        val apkName: String,
        val sumsUrl: String,
    )

    data class Asset(val name: String, val url: String)
    data class Release(val tag: String, val draft: Boolean, val prerelease: Boolean, val assets: List<Asset>)

    fun parseVersion(v: String): Triple<Int, Int, Int>? {
        val p = v.split('.')
        if (p.size != 3 || p.any { s -> s.isEmpty() || s.length > 6 || !s.all { it in '0'..'9' } }) return null
        return Triple(p[0].toInt(), p[1].toInt(), p[2].toInt())
    }

    private fun cmp(a: Triple<Int, Int, Int>, b: Triple<Int, Int, Int>) =
        compareValuesBy(a, b, { it.first }, { it.second }, { it.third })

    fun parseTag(tag: String): Pair<Triple<Int, Int, Int>, Int>? {
        val rest = when {
            tag.startsWith(TAG_PREFIX) -> tag.removePrefix(TAG_PREFIX)
            tag.startsWith(OLD_TAG_PREFIX) -> tag.removePrefix(OLD_TAG_PREFIX)
            else -> return null
        }
        val i = rest.indexOf("-build.")
        if (i < 0) return null
        val build = rest.substring(i + 7)
        if (build.isEmpty() || build.length > 6 || !build.all { it in '0'..'9' }) return null
        return (parseVersion(rest.substring(0, i)) ?: return null) to build.toInt()
    }

    /** Newer version, or the same version with a newer build (a hand-made build 0 only takes a newer version). */
    fun isNewer(tag: String, current: String, build: Int): Boolean {
        val (tv, tb) = parseTag(tag) ?: return false
        val cur = parseVersion(current) ?: return false
        val c = cmp(tv, cur)
        if (c != 0) return c > 0
        return build > 0 && tb > build
    }

    private fun plain(s: String) = s.isNotEmpty() && !s.contains("..") &&
        s.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "._-" }

    fun pick(releases: List<Release>, current: String, build: Int): Update? {
        var best: Update? = null
        var bestKey: Pair<Triple<Int, Int, Int>, Int>? = null
        for (r in releases) {
            if (r.draft || r.prerelease || !plain(r.tag) || !isNewer(r.tag, current, build)) continue
            val key = parseTag(r.tag) ?: continue
            val base = "$RELEASE_PREFIX${r.tag}/"
            val apk = r.assets.firstOrNull { it.name.endsWith(".apk") && plain(it.name) && it.url == base + it.name } ?: continue
            val sums = r.assets.firstOrNull { it.name == SUMS_NAME && it.url == base + SUMS_NAME } ?: continue
            val bk = bestKey
            if (bk != null && (cmp(bk.first, key.first).let { it > 0 || (it == 0 && bk.second >= key.second) })) continue
            bestKey = key
            val (a, b, c) = key.first
            best = Update(r.tag, "$a.$b.$c", key.second, apk.url, apk.name, sums.url)
        }
        return best
    }

    fun parseReleases(json: String): List<Release> {
        val arr = JSONArray(json)
        return (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val assets = o.optJSONArray("assets")
            Release(
                tag = o.optString("tag_name"),
                draft = o.optBoolean("draft"),
                prerelease = o.optBoolean("prerelease"),
                assets = (0 until (assets?.length() ?: 0)).mapNotNull { j ->
                    assets?.optJSONObject(j)?.let { Asset(it.optString("name"), it.optString("browser_download_url")) }
                },
            )
        }
    }

    fun expectedSum(sums: String, name: String): String? = sums.lineSequence().firstNotNullOfOrNull { line ->
        val t = line.trim()
        val sp = t.indexOfFirst { it.isWhitespace() }
        if (sp < 0) return@firstNotNullOfOrNull null
        val hex = t.substring(0, sp)
        val file = t.substring(sp).trimStart().trimStart('*')
        if (file == name && hex.length == 64 && hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) hex.lowercase() else null
    }

    /** Throws unless [sig] signs [sums] with the Hivo Max key and its trusted comment names [tag]. */
    fun checkSignature(sums: ByteArray, sig: String, tag: String) {
        val trusted = Minisign.verify(PUBLIC_KEY, sums, sig)
        if (trusted.split('\t', ' ').none { it == "tag:$tag" }) throw Minisign.Invalid("подпись от другого выпуска")
    }

    fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    private fun open(url: String): HttpURLConnection {
        val u = URL(url)
        require(u.protocol == "https") { "https only" }
        val c = u.openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 60_000
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", "HivoMax-android-updater")
        if (c.responseCode !in 200..299) {
            c.disconnect()
            throw IOException("HTTP ${c.responseCode}")
        }
        return c
    }

    private fun getBytes(url: String, max: Long): ByteArray {
        val c = open(url)
        try {
            c.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0L
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > max) throw IOException("слишком большой файл")
                    out.write(buf, 0, n)
                }
                return out.toByteArray()
            }
        } finally {
            c.disconnect()
        }
    }

    /** The newest release newer than this app, if any. Blocking: call off the main thread. */
    fun check(current: String, build: Int): Update? =
        pick(parseReleases(String(getBytes(RELEASES, 8L * 1024 * 1024))), current, build)

    /** Downloads and checks the APK into [dir] (emptied first); returns the checked file. Blocking. */
    fun download(update: Update, dir: File, progress: (Int) -> Unit): File {
        val sums = getBytes(update.sumsUrl, MAX_SMALL)
        val sig = try {
            String(getBytes(update.sumsUrl + ".minisig", MAX_SMALL))
        } catch (_: IOException) {
            throw Minisign.Invalid("выпуск не подписан")
        }
        checkSignature(sums, sig, update.tag)
        val expected = expectedSum(String(sums), update.apkName) ?: throw Minisign.Invalid("APK нет в списке контрольных сумм")
        dir.deleteRecursively()
        dir.mkdirs()
        val file = File(dir, Rules.safeFileName(update.apkName))
        val c = open(update.apkUrl)
        try {
            val length = c.contentLengthLong
            c.inputStream.use { input ->
                file.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    var shown = -1
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_APK) throw IOException("слишком большой файл")
                        out.write(buf, 0, n)
                        if (length > 0) {
                            val p = (total * 100 / length).toInt()
                            if (p != shown) { shown = p; progress(p) }
                        }
                    }
                }
            }
        } finally {
            c.disconnect()
        }
        if (sha256Hex(file) != expected) {
            file.delete()
            throw Minisign.Invalid("скачанный APK повреждён")
        }
        return file
    }
}
