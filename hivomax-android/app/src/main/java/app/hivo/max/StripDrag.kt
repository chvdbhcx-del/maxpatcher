package app.hivo.max

import android.annotation.SuppressLint
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import kotlin.math.abs

/**
 * Accounts of the strip dragged to another place: a long press lifts the tile, it follows the finger and the others make
 * room; a tile held at an edge scrolls the strip. Let go without a move, the long press opens the account's menu.
 * The same file in Hivo WA, Hivo Max and Hivo Space.
 */
class StripDrag(
    private val strip: LinearLayout,
    /** Tiles that can be dragged and give way; the others («Группы», «Добавить») keep their places. */
    private val movable: (View) -> Boolean,
    private val onMenu: (View) -> Unit,
    /** The tile was dropped at the place of the other one; the strip shows the new order already. */
    private val onDrop: (tile: View, target: View) -> Unit,
    /** Nothing is held any more: what was left out during the drag can be drawn. */
    private val onEnd: () -> Unit = {},
) {
    private val slop = ViewConfiguration.get(strip.context).scaledTouchSlop
    private val dp = strip.resources.displayMetrics.density
    private var finger = false
    private var downX = 0f
    private var rawX = 0f
    private var downScroll = 0
    private var tile: View? = null
    private var tiles = emptyList<View>()
    private var from = 0
    private var to = 0
    private var moved = false

    /** A tile is off its place: the strip must not be rebuilt. */
    var active = false
        private set

    fun attach(v: View) {
        v.setOnLongClickListener { hold(it); true }
    }

    /** Every touch of a tile goes through here (its OnTouchListener); the tile handles it as well. */
    @SuppressLint("ClickableViewAccessibility")
    fun touch(v: View, e: MotionEvent) {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                finger = true
                downX = e.rawX
                rawX = e.rawX
            }
            MotionEvent.ACTION_MOVE -> {
                rawX = e.rawX
                if (tile !== v) return
                if (!moved && abs(rawX - downX) > slop) start()
                if (moved) follow()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                finger = false
                if (tile !== v) return
                tile = null
                when {
                    moved -> drop(v, e.actionMasked == MotionEvent.ACTION_CANCEL)
                    e.actionMasked == MotionEvent.ACTION_UP -> onMenu(v)
                }
            }
        }
    }

    private fun hold(v: View) {
        // TalkBack and a keyboard long-press without a finger: the menu at once
        if (!finger || active || !movable(v)) {
            onMenu(v)
            return
        }
        tile = v
        moved = false
        // from here the finger drags the tile, not the strip
        strip.parent?.requestDisallowInterceptTouchEvent(true)
    }

    private fun start() {
        val v = tile ?: return
        moved = true
        active = true
        tiles = (0 until strip.childCount).map(strip::getChildAt).filter(movable)
        from = tiles.indexOf(v)
        to = from
        downScroll = scroll()?.scrollX ?: 0
        v.translationZ = 8 * dp
        strip.postOnAnimation(edge)
    }

    private fun scroll() = strip.parent as? HorizontalScrollView

    private fun follow() {
        val v = tile ?: return
        if (from < 0) return
        val dx = (rawX - downX + (scroll()?.scrollX ?: 0) - downScroll)
            .coerceIn((tiles.first().left - v.left).toFloat(), (tiles.last().right - v.right).toFloat())
        v.translationX = dx
        val left = v.left + dx
        val right = v.right + dx
        val now = from + tiles.indices.count { it > from && right > tiles[it].middle() } -
            tiles.indices.count { it < from && left < tiles[it].middle() }
        if (now != to) {
            to = now
            val room = pitch().toFloat()
            tiles.forEachIndexed { i, t ->
                if (i != from) glide(t, if (i in (from + 1)..to) -room else if (i in to until from) room else 0f)
            }
        }
        strip.invalidate()
    }

    private fun View.middle() = left + width / 2f

    /** From one tile to the next one, with the gap between them. */
    private fun pitch() = if (tiles.size < 2) 0 else tiles[1].left - tiles[0].left

    private fun glide(t: View, x: Float, end: (() -> Unit)? = null) {
        t.animate().translationX(x).setStartDelay(0).setDuration(GLIDE_MS).setUpdateListener { strip.invalidate() }
            .withEndAction { end?.invoke() }.start()
    }

    private val edge = object : Runnable {
        override fun run() {
            if (tile == null || !moved) return
            scroll()?.let { s ->
                val at = IntArray(2).also(s::getLocationOnScreen)[0]
                val step = when {
                    rawX < at + EDGE_DP * dp -> -STEP_DP
                    rawX > at + s.width - EDGE_DP * dp -> STEP_DP
                    else -> 0f
                }
                if (step != 0f) {
                    s.scrollBy((step * dp).toInt(), 0)
                    follow()
                }
            }
            strip.postOnAnimation(this)
        }
    }

    private fun drop(v: View, cancelled: Boolean) {
        moved = false
        if (cancelled || from < 0) to = from
        val target = tiles.getOrNull(to) ?: v
        val x = if (to > from) target.right - v.right else target.left - v.left
        if (to == from) tiles.forEach { if (it !== v) glide(it, 0f) }
        glide(v, x.toFloat()) {
            val places = strip.indexOfChild(target)
            tiles.forEach {
                it.animate().cancel()
                it.translationX = 0f
                it.translationZ = 0f
                it.scaleX = 1f
                it.scaleY = 1f
            }
            tiles = emptyList()
            active = false
            // the strip may have been rebuilt without this tile meanwhile
            if (target !== v && places >= 0 && v.parent === strip) {
                strip.removeView(v)
                strip.addView(v, places)
                onDrop(v, target)
            }
            onEnd()
        }
    }

    private companion object {
        const val GLIDE_MS = 160L
        const val EDGE_DP = 28f
        const val STEP_DP = 5f
    }
}
