package app.hivo.max

import android.app.Activity
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowChoreographer
import java.time.Duration

/** Accounts of the strip under a finger: a pull after the long press moves one, the long press alone opens its menu. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-xxhdpi")
class StripDragTest {
    private val said = mutableListOf<String>()
    private val listener = object : AccountBar.Listener {
        override fun onOpen(id: String) { said += "open $id" }
        override fun onMenu(id: String, anchor: View) { said += "menu $id" }
        override fun onMove(id: String, target: String) { said += "move $id to $target" }
        override fun onAdd() {}
        override fun onSettings() {}
    }
    private lateinit var bar: AccountBar
    private var dp = 1f
    private var down = 0L

    private fun show() {
        // frames follow the test's clock; otherwise the edge scroll, posted on every frame, never lets the looper rest
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_HivoMax)
        dp = activity.resources.displayMetrics.density
        bar = AccountBar(activity, listener)
        activity.setContentView(bar)
        bar.render(listOf("a", "b", "c", "d").map {
            AccountBar.TileState(id = it, name = it, color = "#E0533D", unread = 0, selected = it == "a", asleep = false, keep = false)
        }, settingsOpen = false, updateReady = false)
        pass(100)
    }

    /** Frame by frame: in one jump the press itself is noticed only at the end of it. */
    private fun pass(ms: Long) = repeat((ms / 16 + 1).toInt()) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16)) }

    /** The finger at the middle of tile [at] (they are 56 dp wide after 4 dp of padding). */
    private fun touch(action: Int, at: Float) {
        val now = SystemClock.uptimeMillis()
        if (action == MotionEvent.ACTION_DOWN) down = now
        val e = MotionEvent.obtain(down, now, action, (4 + 56 * at + 28) * dp, bar.height / 2f, 0)
        bar.dispatchTouchEvent(e)
        e.recycle()
    }

    private fun pull(from: Int, to: Int, hold: Long) {
        touch(MotionEvent.ACTION_DOWN, from.toFloat())
        pass(hold)
        for (i in 1..10) {
            touch(MotionEvent.ACTION_MOVE, from + (to - from) * i / 10f)
            pass(16)
        }
        touch(MotionEvent.ACTION_UP, to.toFloat())
        pass(600)
    }

    @Test
    fun aHeldTileGoesToItsNewPlace() {
        show()
        pull(0, 2, hold = 700)
        assertEquals(listOf("move a to c"), said)
        // the strip shows it already: b, c, a, d
        pull(3, 1, hold = 700)
        assertEquals("move d to c", said.last())
    }

    @Test
    fun aLongPressOpensTheMenu() {
        show()
        pull(1, 1, hold = 700)
        assertEquals(listOf("menu b"), said)
    }

    @Test
    fun aTapOpensAndASwipeMovesNothing() {
        show()
        pull(1, 1, hold = 20)
        pull(0, 2, hold = 20)
        assertEquals(listOf("open b"), said)
    }
}
