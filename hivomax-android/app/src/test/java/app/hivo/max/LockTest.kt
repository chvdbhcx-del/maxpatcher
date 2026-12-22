package app.hivo.max

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.os.SystemClock
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowSystemClock
import java.io.File
import java.time.Duration

/** «Блокировка»: the password, the wait after wrong ones, the auto-lock, and a picture of its screen. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-xxhdpi")
class LockTest {
    private val app get() = RuntimeEnvironment.getApplication()

    @Test
    fun knownHash() {
        // PBKDF2-HMAC-SHA-256 ("passwd", "salt", 1), the first 32 bytes: RFC 7914, section 11
        val hex = Lock.derive("passwd", "salt".toByteArray(), 1).joinToString("") { "%02x".format(it) }
        assertEquals("55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc", hex)
    }

    @Test
    fun setOpenChangeOff() {
        val lock = Lock(app)
        assertFalse(lock.on || lock.locked)
        lock.lockNow() // no password: nothing to lock with
        assertFalse(lock.locked)
        assertEquals("Не короче 4 символов", lock.set("123", ""))
        assertNull(lock.set("пароль", ""))
        assertTrue(lock.on)
        assertFalse(lock.locked)
        lock.lockNow()
        assertTrue(lock.locked)
        assertEquals("Неверный пароль", lock.open("Пароль"))
        assertTrue(lock.locked)
        assertNull(lock.open("пароль"))
        assertFalse(lock.locked)
        assertEquals("Неверный пароль", lock.set("другой", "нет"))
        assertNull(lock.set("другой", "пароль"))
        // a new start of the app is locked, with the new password
        val next = Lock(app)
        assertTrue(next.locked)
        assertEquals("Неверный пароль", next.off(""))
        assertNull(next.open("другой"))
        assertNull(next.off("другой"))
        assertFalse(Lock(app).locked)
    }

    @Test
    fun wrongPasswordsWait() {
        val t = Lock.Tries()
        repeat(4) { t.fail(1000); assertNull(t.wait(1000)) }
        assertEquals(listOf(30L, 60L, 120L, 240L, 300L, 300L), List(6) { t.fail(1000); t.wait(1000) })
        assertNull(t.wait(301_000))
        repeat(50) { t.fail(1000) }
        assertEquals(300L, t.wait(1000))
        t.reset()
        assertNull(t.wait(1000))
        assertEquals("Слишком много попыток, подождите 30 с", Lock.words("wait:30"))
    }

    @Test
    fun locksAfterTimeOutOfSight() {
        val lock = Lock(app)
        lock.set("1234", "")
        lock.auto = 7 // not one of the choices
        assertEquals(0, lock.auto)
        lock.auto = 5
        lock.screen(false)
        ShadowSystemClock.advanceBy(Duration.ofMinutes(4))
        assertFalse(lock.locked)
        lock.screen(true)
        ShadowSystemClock.advanceBy(Duration.ofMinutes(30))
        assertFalse(lock.locked) // on the screen all that time
        lock.screen(false)
        ShadowSystemClock.advanceBy(Duration.ofMinutes(5))
        assertTrue(lock.locked) // already in the background: its notifications go without text
        lock.screen(true)
        assertTrue(lock.locked)
        assertFalse(Lock.overdue(1, 0, SystemClock.elapsedRealtime() + 1_000_000_000))
    }

    private fun shoot(name: String) {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        LockScreen(activity, { null }, {}).show()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
        val root = ShadowDialog.getLatestDialog().window!!.decorView
        val dm = activity.resources.displayMetrics
        val w = (393 * dm.density).toInt()
        val h = (851 * dm.density).toInt()
        root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        root.layout(0, 0, w, h)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bmp))
        // nothing of the app may show through
        assertTrue((bmp.getPixel(4, h / 2) ushr 24) == 0xff)
        System.getProperty("hivo.shots")?.let { dir ->
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test
    fun screenLight() = shoot("lock-light")

    @Test
    @Config(qualifiers = "+night")
    fun screenDark() = shoot("lock-dark")
}
