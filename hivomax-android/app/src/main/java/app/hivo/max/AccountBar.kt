package app.hivo.max

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import androidx.core.graphics.toColorInt

/**
 * The Hivo account strip, at the bottom of the screen on a phone (the desktop has it on the left): a tile per
 * account with its colour and initials, unread badge, a pill under the open one, a moon on sleeping accounts
 * and a bolt on «Не усыплять»; then «+» and the settings gear (with a dot when an update is ready).
 * Tap opens, long press opens the account menu.
 */
@SuppressLint("ViewConstructor")
class AccountBar(context: Context, private val hub: Hub, private val listener: Listener) : LinearLayout(context) {
    interface Listener {
        fun onOpen(id: String)
        fun onMenu(id: String, anchor: View)
        fun onAdd()
        fun onSettings()
    }

    private val dp = resources.displayMetrics.density
    private val scroll = HorizontalScrollView(context)
    private val strip = LinearLayout(context)
    private val add = Tile(context, Tile.Kind.ADD)
    private val gear = Tile(context, Tile.Kind.SETTINGS)
    private val sep = Paint(Paint.ANTI_ALIAS_FLAG)

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setWillNotDraw(false)
        setBackgroundColor(context.getColor(R.color.surface))
        sep.color = context.getColor(R.color.sep)
        scroll.isHorizontalScrollBarEnabled = false
        scroll.isFillViewport = false
        scroll.overScrollMode = OVER_SCROLL_NEVER
        strip.orientation = HORIZONTAL
        strip.setPadding((4 * dp).toInt(), 0, 0, 0)
        scroll.addView(strip, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT)
        addView(scroll, LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        add.contentDescription = "Добавить аккаунт"
        add.setOnClickListener { listener.onAdd() }
        gear.contentDescription = "Настройки Hivo Max"
        gear.setOnClickListener { listener.onSettings() }
        addView(add, LayoutParams(tileW(), ViewGroup.LayoutParams.MATCH_PARENT))
        addView(gear, LayoutParams(tileW(), ViewGroup.LayoutParams.MATCH_PARENT))
        setPadding(0, 0, (4 * dp).toInt(), 0)
    }

    private fun tileW() = (60 * dp).toInt()

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, 0f, width.toFloat(), dp.coerceAtLeast(1f), sep)
    }

    fun render() {
        val accounts = hub.store.accounts
        while (strip.childCount > accounts.size) strip.removeViewAt(strip.childCount - 1)
        while (strip.childCount < accounts.size) {
            val t = Tile(context, Tile.Kind.ACCOUNT)
            t.setOnClickListener { v -> (v as Tile).accountId?.let(listener::onOpen) }
            t.setOnLongClickListener { v ->
                v.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                (v as Tile).accountId?.let { listener.onMenu(it, v) }
                true
            }
            strip.addView(t, LayoutParams(tileW(), ViewGroup.LayoutParams.MATCH_PARENT))
        }
        var activeTile: View? = null
        accounts.forEachIndexed { i, a ->
            val t = strip.getChildAt(i) as Tile
            val p = hub.pages[a.id]
            t.accountId = a.id
            t.label = Rules.initials(a.name)
            t.color = a.color.toColorInt()
            t.unread = a.unread
            t.isSelected = a.id == hub.store.active && !hub.panelOpen
            t.asleep = p == null || p.asleep
            t.keep = a.keepAwake && hub.store.settings.sleep
            val state = buildString {
                append(a.name)
                if (a.unread > 0) append(", ").append(Hub.unreadText(a.unread))
                if (t.isSelected) append(", открыт")
                if (t.asleep) append(", спит")
            }
            t.contentDescription = state
            t.invalidate()
            if (t.isSelected) activeTile = t
        }
        gear.isSelected = hub.panelOpen
        gear.dot = hub.update != null
        gear.invalidate()
        activeTile?.let { t -> post { scroll.requestChildRectangleOnScreen(strip, Rect(t), false) } }
    }

    private fun Rect(v: View) = android.graphics.Rect(v.left, 0, v.right, v.height)

    /** One tile of the strip, drawn by hand so it matches the desktop rail. */
    class Tile(context: Context, val kind: Kind) : View(context) {
        enum class Kind { ACCOUNT, ADD, SETTINGS }

        var accountId: String? = null
        var label = ""
        var color = Color.GRAY
        var unread = 0
        var asleep = false
        var keep = false
        var dot = false

        private val dp = resources.displayMetrics.density
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            textAlign = Paint.Align.CENTER
        }
        private val fg = context.getColor(R.color.fg)
        private val fg2 = context.getColor(R.color.fg2)
        private val pill = context.getColor(R.color.pill)
        private val accent = context.getColor(R.color.accent)
        private val surface = context.getColor(R.color.surface)
        private val muted = context.getColor(R.color.badge_muted)
        private val rect = RectF()
        private val path = Path()

        init {
            isClickable = true
            isFocusable = true
            val tv = android.util.TypedValue()
            context.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, tv, true)
            background = context.getDrawable(tv.resourceId)
        }

        override fun onDraw(canvas: Canvas) {
            val cx = width / 2f
            val cy = height / 2f
            val r = 19 * dp
            if (isSelected) {
                p.color = pill
                p.style = Paint.Style.FILL
                rect.set(cx - 26 * dp, cy - 25 * dp, cx + 26 * dp, cy + 25 * dp)
                canvas.drawRoundRect(rect, 16 * dp, 16 * dp, p)
            }
            when (kind) {
                Kind.ACCOUNT -> {
                    p.style = Paint.Style.FILL
                    p.color = color
                    p.alpha = if (asleep) 150 else 255
                    canvas.drawCircle(cx, cy, r, p)
                    p.alpha = 255
                    if (isSelected) {
                        p.style = Paint.Style.STROKE
                        p.strokeWidth = 2 * dp
                        p.color = accent
                        canvas.drawCircle(cx, cy, r + 3 * dp, p)
                    }
                    text.color = Color.WHITE
                    text.textSize = (if (label.codePointCount(0, label.length) >= 3) 12 else 15) * dp
                    canvas.drawText(label, cx, cy - (text.descent() + text.ascent()) / 2, text)
                    if (unread > 0) badge(canvas, cx + 13 * dp, cy - 15 * dp, if (unread > 99) "99+" else unread.toString())
                    if (asleep) mark(canvas, cx + 14 * dp, cy + 14 * dp, moon = true)
                    else if (keep) mark(canvas, cx + 14 * dp, cy + 14 * dp, moon = false)
                }
                Kind.ADD -> {
                    p.style = Paint.Style.STROKE
                    p.strokeWidth = 2 * dp
                    p.strokeCap = Paint.Cap.ROUND
                    p.color = fg2
                    canvas.drawLine(cx - 8 * dp, cy, cx + 8 * dp, cy, p)
                    canvas.drawLine(cx, cy - 8 * dp, cx, cy + 8 * dp, p)
                }
                Kind.SETTINGS -> {
                    p.style = Paint.Style.STROKE
                    p.strokeWidth = 1.8f * dp
                    p.color = if (isSelected) accent else fg2
                    // gear: ring + 8 teeth
                    canvas.drawCircle(cx, cy, 3.2f * dp, p)
                    canvas.drawCircle(cx, cy, 7.2f * dp, p)
                    p.strokeCap = Paint.Cap.ROUND
                    p.strokeWidth = 2.6f * dp
                    for (k in 0 until 8) {
                        val ang = Math.toRadians(k * 45.0)
                        val c = Math.cos(ang).toFloat()
                        val s = Math.sin(ang).toFloat()
                        canvas.drawLine(cx + c * 8.6f * dp, cy + s * 8.6f * dp, cx + c * 10.4f * dp, cy + s * 10.4f * dp, p)
                    }
                    if (dot) {
                        p.style = Paint.Style.FILL
                        p.color = surface
                        canvas.drawCircle(cx + 10 * dp, cy - 10 * dp, 5.5f * dp, p)
                        p.color = accent
                        canvas.drawCircle(cx + 10 * dp, cy - 10 * dp, 4 * dp, p)
                    }
                }
            }
        }

        private fun badge(canvas: Canvas, x: Float, y: Float, s: String) {
            text.textSize = 10.5f * dp
            val w = maxOf(text.measureText(s) + 9 * dp, 17 * dp)
            rect.set(x - w / 2, y - 8.5f * dp, x + w / 2, y + 8.5f * dp)
            p.style = Paint.Style.FILL
            p.color = surface
            canvas.drawRoundRect(RectF(rect.left - 2 * dp, rect.top - 2 * dp, rect.right + 2 * dp, rect.bottom + 2 * dp), 11 * dp, 11 * dp, p)
            p.color = if (asleep) muted else accent
            canvas.drawRoundRect(rect, 8.5f * dp, 8.5f * dp, p)
            text.color = Color.WHITE
            canvas.drawText(s, x, y - (text.descent() + text.ascent()) / 2, text)
        }

        private fun mark(canvas: Canvas, x: Float, y: Float, moon: Boolean) {
            p.style = Paint.Style.FILL
            p.color = surface
            canvas.drawCircle(x, y, 7.5f * dp, p)
            p.color = if (moon) muted else accent
            if (moon) {
                path.reset()
                path.addCircle(x, y, 5 * dp, Path.Direction.CW)
                val cut = Path().apply { addCircle(x + 3 * dp, y - 2.5f * dp, 4.2f * dp, Path.Direction.CW) }
                path.op(cut, Path.Op.DIFFERENCE)
                canvas.drawPath(path, p)
            } else {
                path.reset()
                val s = dp * 0.5f
                path.moveTo(x + 1 * s, y - 10 * s)
                path.lineTo(x - 7 * s, y + 2 * s)
                path.lineTo(x - 1 * s, y + 2 * s)
                path.lineTo(x - 2 * s, y + 10 * s)
                path.lineTo(x + 7 * s, y - 2 * s)
                path.lineTo(x + 1 * s, y - 2 * s)
                path.close()
                canvas.drawPath(path, p)
            }
        }

        init {
            text.color = fg
        }
    }
}
