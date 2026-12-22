package app.hivo.max

import android.content.Context
import android.os.SystemClock
import android.util.Base64
import androidx.core.content.edit
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * «Блокировка»: a password over the whole app, as on Windows (lock.rs) and in Hivogram. Only the salt and the
 * PBKDF2-SHA256 hash of the password are kept, never the password; they stay out of the backup file. With a
 * password the app starts locked, and locks itself after [auto] minutes out of sight. The accounts go on working,
 * a reminder's notification carries no text while locked. This is a lock of the screen: Max's own data in
 * the phone is not encrypted by it.
 */
class Lock(context: Context) {
    private val prefs = context.getSharedPreferences("lock", Context.MODE_PRIVATE)
    private val tries = Tries()
    private var away = 0L
    private var closed = on

    val on get() = prefs.contains(HASH)

    /** Minutes out of sight before the app locks itself; 0 = never. */
    var auto: Int
        get() = prefs.getInt(AUTO, 0)
        set(v) { if (v in AUTO_MINUTES) prefs.edit { putInt(AUTO, v) } }

    /** Locked now; an auto-lock that came due while the app was out of sight counts from its minute on. */
    val locked: Boolean
        @Synchronized get() {
            if (!closed && on && overdue(away, auto, SystemClock.elapsedRealtime())) closed = true
            return closed
        }

    /** The app's screen went out of sight ([shown] = false) or came back. */
    @Synchronized
    fun screen(shown: Boolean) {
        if (shown) {
            locked // the time away is over: is it due?
            away = 0
        } else if (away == 0L) {
            away = SystemClock.elapsedRealtime()
        }
    }

    @Synchronized
    fun lockNow() {
        if (on) closed = true
    }

    /** Checks the password: null = right (the lock opens), else what is wrong; «wait:N» = N seconds to the next try. */
    fun open(password: String): String? = check(password).also { if (it == null) synchronized(this) { closed = false } }

    /** Sets the password or changes it ([current] = the one that is set). Slow (the hash): not on the main thread. */
    fun set(password: String, current: String): String? {
        check(current)?.let { return it }
        if (password.codePointCount(0, password.length) < MIN_LENGTH) return "Не короче $MIN_LENGTH символов"
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
        val hash = derive(password, salt, ITERATIONS)
        prefs.edit(commit = true) {
            putString(SALT, b64(salt))
            putString(HASH, b64(hash))
            putInt(ROUNDS, ITERATIONS)
        }
        return null
    }

    fun off(current: String): String? {
        check(current)?.let { return it }
        prefs.edit(commit = true) { clear() }
        return null
    }

    // one check at a time, so that parallel tries cannot get around the wait
    private fun check(password: String): String? = synchronized(tries) {
        if (!on) return null
        val now = SystemClock.elapsedRealtime()
        tries.wait(now)?.let { return "wait:$it" }
        val salt = Base64.decode(prefs.getString(SALT, ""), Base64.NO_WRAP)
        val hash = Base64.decode(prefs.getString(HASH, ""), Base64.NO_WRAP)
        if (password.isNotEmpty() && MessageDigest.isEqual(derive(password, salt, prefs.getInt(ROUNDS, ITERATIONS)), hash)) {
            tries.reset()
            return null
        }
        tries.fail(now)
        return tries.wait(now)?.let { "wait:$it" } ?: "Неверный пароль"
    }

    private fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)

    /** Five wrong passwords are free, then a wait: 30 s, doubling up to five minutes. */
    class Tries {
        private var failed = 0
        private var until = 0L

        /** Seconds left to the next try, null = now. */
        fun wait(now: Long): Long? = (until - now).takeIf { it > 0 }?.let { (it + 999) / 1000 }

        fun fail(now: Long) {
            failed++
            if (failed >= FREE) until = now + minOf(FIRST_MS shl minOf(failed - FREE, 8), MAX_MS)
        }

        fun reset() {
            failed = 0
            until = 0
        }

        private companion object {
            const val FREE = 5
            const val FIRST_MS = 30_000L
            const val MAX_MS = 300_000L
        }
    }

    companion object {
        const val MIN_LENGTH = 4
        val AUTO_MINUTES = listOf(0, 1, 5, 15, 60, 240)
        private const val ITERATIONS = 310_000
        private const val SALT = "salt"
        private const val HASH = "hash"
        private const val ROUNDS = "iterations"
        private const val AUTO = "auto"

        fun derive(password: String, salt: ByteArray, rounds: Int): ByteArray {
            val spec = PBEKeySpec(password.ifEmpty { "\u0000" }.toCharArray(), salt, rounds, 256)
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        }

        /** [away] = since when the app is out of sight (0 = it is on the screen), [auto] in minutes. */
        fun overdue(away: Long, auto: Int, now: Long) = away > 0 && auto > 0 && now - away >= auto * 60_000L

        /** «wait:N» in words. */
        fun words(error: String) =
            if (error.startsWith("wait:")) "Слишком много попыток, подождите ${error.removePrefix("wait:")} с" else error
    }
}
