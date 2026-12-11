package app.hivo.max

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdaterTest {
    private fun rel(tag: String, pre: Boolean = false, apkUrl: String? = null): Updater.Release {
        val base = "${Updater.RELEASE_PREFIX}$tag/"
        return Updater.Release(
            tag, false, pre,
            listOf(
                Updater.Asset("HivoMax-0.2.0-android.apk", apkUrl ?: "${base}HivoMax-0.2.0-android.apk"),
                Updater.Asset(Updater.SUMS_NAME, base + Updater.SUMS_NAME),
            ),
        )
    }

    @Test
    fun tags() {
        assertTrue(Updater.isNewer("hivomax-android-v0.2.0-build.3", "0.1.0", 9))
        assertTrue(Updater.isNewer("hivomax-android-v0.1.0-build.10", "0.1.0", 9))
        assertFalse(Updater.isNewer("hivomax-android-v0.1.0-build.9", "0.1.0", 9))
        assertFalse(Updater.isNewer("hivomax-android-v0.1.0-build.10", "0.1.0", 0))
        // the common releases of both apps
        assertTrue(Updater.isNewer("hivomax-v0.2.0-build.8", "0.1.1", 7))
        assertFalse(Updater.isNewer("hivomax-v0.2.0-build.8", "0.2.0", 8))
        assertFalse(Updater.isNewer("hivomax-android-v1.0-build.1", "0.1.0", 1))
        assertFalse(Updater.isNewer("hivomax-androidx-v1.0.0-build.1", "0.1.0", 1))
        assertFalse(Updater.isNewer("hivomax-max-v1.0.0-build.1", "0.1.0", 1))
    }

    @Test
    fun picksNewestStable() {
        val u = Updater.pick(
            listOf(
                rel("hivomax-android-v0.1.0-build.5"),
                rel("hivomax-android-v0.3.0-build.7", pre = true),
                rel("hivomax-android-v0.2.0-build.6"),
            ),
            "0.1.0", 4,
        )!!
        assertEquals("hivomax-android-v0.2.0-build.6", u.tag)
        assertEquals(6, u.build)
        assertEquals("0.2.0", u.version)
    }

    @Test
    fun commonRelease() {
        val tag = "hivomax-v0.2.0-build.8"
        val base = "${Updater.RELEASE_PREFIX}$tag/"
        val both = Updater.Release(
            tag, false, false,
            listOf(
                Updater.Asset("HivoMax-0.2.0-windows-x64-setup.exe", base + "HivoMax-0.2.0-windows-x64-setup.exe"),
                Updater.Asset("SHA256SUMS-hivomax.txt", base + "SHA256SUMS-hivomax.txt"),
                Updater.Asset("HivoMax-0.2.0-android.apk", base + "HivoMax-0.2.0-android.apk"),
                Updater.Asset(Updater.SUMS_NAME, base + Updater.SUMS_NAME),
            ),
        )
        // a Windows-only release (up to 0.1.7) has no APK and is skipped
        val windowsOnly = Updater.Release(
            "hivomax-v0.3.0-build.9", false, false,
            listOf(Updater.Asset("SHA256SUMS-hivomax.txt", "${Updater.RELEASE_PREFIX}hivomax-v0.3.0-build.9/SHA256SUMS-hivomax.txt")),
        )
        val u = Updater.pick(listOf(windowsOnly, both, rel("hivomax-android-v0.1.1-build.7")), "0.1.1", 7)!!
        assertEquals(tag, u.tag)
        assertEquals(base + "HivoMax-0.2.0-android.apk", u.apkUrl)
        assertEquals(base + Updater.SUMS_NAME, u.sumsUrl)
        // the bridge release of the same build is not newer than the common one
        assertNull(Updater.pick(listOf(both, rel("hivomax-android-v0.2.0-build.8")), "0.2.0", 8))
    }

    @Test
    fun foreignUrlsRefused() {
        assertNull(Updater.pick(listOf(rel("hivomax-android-v0.2.0-build.6", apkUrl = "https://evil.example/x.apk")), "0.1.0", 1))
    }

    @Test
    fun releasesJson() {
        val json = """[{"tag_name":"hivomax-android-v0.2.0-build.2","draft":false,"prerelease":false,
            "assets":[{"name":"a.apk","browser_download_url":"https://x/a.apk"}]}]"""
        val r = Updater.parseReleases(json)
        assertEquals("hivomax-android-v0.2.0-build.2", r[0].tag)
        assertEquals("a.apk", r[0].assets[0].name)
    }

    @Test
    fun sums() {
        val s = "${"a".repeat(64)}  HivoMax-0.2.0-android.apk\n"
        assertEquals("a".repeat(64), Updater.expectedSum(s, "HivoMax-0.2.0-android.apk"))
        assertNull(Updater.expectedSum(s, "other.apk"))
    }

    /** Signed by .github/scripts/minisign.mjs with the real Hivo Max key (same vector as hivomax/src/update.rs). */
    private val signedSums = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  HivoMax-9.9.9-windows-x64-setup.exe\n"
    private val signedSig = "untrusted comment: signature from Hivo Max update key D6022E365AB58E35\n" +
        "RUQ1jrVaNi4C1hgBy9UwK6E1SDf12IQ1D+7NWRV5e4e/K61wHnf2pmlFOYf7rcfpRC78bM+KI5irLXtEW6qna5k2CduSEw/a6gU=\n" +
        "trusted comment: timestamp:1796311816\tfile:SHA256SUMS-hivomax.txt\ttag:hivomax-v9.9.9-build.1\n" +
        "nW9kdUHa8ljVxgcHrORydsJlUibZFKfMhtuz3nG0scZmeZdHbqa5NN9jlAAeMbsE1jVss8hk5ENqfkUR9lEiBQ==\n"

    @Test
    fun realSignature() {
        Updater.checkSignature(signedSums.toByteArray(), signedSig, "hivomax-v9.9.9-build.1")
        assertThrows(Minisign.Invalid::class.java) {
            Updater.checkSignature(signedSums.toByteArray(), signedSig, "hivomax-v9.9.9-build.2")
        }
        assertThrows(Minisign.Invalid::class.java) {
            Updater.checkSignature(signedSums.replace('a', 'b').toByteArray(), signedSig, "hivomax-v9.9.9-build.1")
        }
        // a changed trusted comment breaks the global signature
        assertThrows(Minisign.Invalid::class.java) {
            Updater.checkSignature(signedSums.toByteArray(), signedSig.replace("build.1", "build.7"), "hivomax-v9.9.9-build.7")
        }
    }
}
