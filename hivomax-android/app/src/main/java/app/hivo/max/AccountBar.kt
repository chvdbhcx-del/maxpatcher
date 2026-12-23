package app.hivo.max

import android.annotation.SuppressLint
import androidx.core.content.res.ResourcesCompat
import android.content.Context
import android.animation.ValueAnimator
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.OvershootInterpolator
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import androidx.core.graphics.PathParser
import androidx.core.graphics.toColorInt
import androidx.core.graphics.withScale
import androidx.core.graphics.withTranslation

/**
 * The Hivo account strip, at the top of the screen on a phone as on the iPhone sites (the desktop has it on the left;
 * «Функции» and «Настройки» are in the floating [Dock] at the bottom): a tile per
 * account with its colour and initials, unread badge, a pill under the open one, a moon on sleeping accounts
 * and a bolt on «Не усыплять»; then «+», «Модули» (four filled squares with a dot: green when автоответы, автоповтор or a
 * broadcast work, grey when they are paused; it opens a menu of the modules) and the settings gear (with a dot when an
 * update is ready).
 * Tap opens, long press opens the account menu, a tile held and moved goes to another place ([StripDrag]).
 */
@SuppressLint("ViewConstructor")
class AccountBar(context: Context, private val listener: Listener, private val withTools: Boolean = false) : LinearLayout(context) {
    /** What one account tile shows. */
    data class TileState(
        val id: String,
        val name: String,
        val color: String,
        val unread: Int,
        val selected: Boolean,
        val asleep: Boolean,
        val keep: Boolean,
    )

    interface Listener {
        fun onOpen(id: String)
        fun onMenu(id: String, anchor: View)
        /** A tile dropped at the place of [target]. */
        fun onMove(id: String, target: String) {}
        fun onAdd()
        fun onSettings()
        /** «Группы»: which accounts the strip shows. */
        fun onGroups() {}
        /** «Модули»: the menu of автоответы, автоповтор, рассылка. */
        fun onModules() {}
    }

    private val dp = resources.displayMetrics.density
    private val scroll = HorizontalScrollView(context)
    private val strip = PillStrip(context)
    private val add = Tile(context, Tile.Kind.ADD)
    private val groups = Tile(context, Tile.Kind.GROUPS)
    private val ai = Tile(context, Tile.Kind.TOOLS)
    private val gear = Tile(context, Tile.Kind.SETTINGS)
    private val sep = Paint(Paint.ANTI_ALIAS_FLAG)
    private val drag = StripDrag(
        strip,
        movable = { true },
        onMenu = { v -> (v as Tile).accountId?.let { listener.onMenu(it, v) } },
        onDrop = { v, target ->
            val id = (v as Tile).accountId
            val at = (target as Tile).accountId
            if (id != null && at != null) listener.onMove(id, at)
        },
        onEnd = {
            late?.invoke()
            late = null
        },
    )
    /** What to show once the tile being dragged is let go. */
    private var late: (() -> Unit)? = null

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setWillNotDraw(false)
        setBackgroundColor(context.getColor(R.color.surface))
        sep.color = context.getColor(R.color.sep)
        scroll.isHorizontalScrollBarEnabled = false
        scroll.isFillViewport = false
        scroll.overScrollMode = OVER_SCROLL_NEVER
        groups.setOnClickListener { listener.onGroups() }
        groups.visibility = GONE
        addView(groups, LayoutParams((44 * dp).toInt(), ViewGroup.LayoutParams.MATCH_PARENT))
        strip.orientation = HORIZONTAL
        strip.setPadding((4 * dp).toInt(), 0, 0, 0)
        scroll.addView(strip, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT)
        addView(scroll, LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        add.contentDescription = "Добавить аккаунт"
        add.setOnClickListener { listener.onAdd() }
        ai.setOnClickListener { listener.onModules() }
        gear.contentDescription = "Настройки Hivo Max"
        gear.setOnClickListener { listener.onSettings() }
        addView(add, LayoutParams((48 * dp).toInt(), ViewGroup.LayoutParams.MATCH_PARENT))
        // «Модули» and the gear moved to the Dock; kept here only for a strip without one (tests, old callers)
        if (withTools) {
            addView(ai, LayoutParams((48 * dp).toInt(), ViewGroup.LayoutParams.MATCH_PARENT))
            addView(gear, LayoutParams((48 * dp).toInt(), ViewGroup.LayoutParams.MATCH_PARENT))
        }
        setPadding(0, 0, (4 * dp).toInt(), 0)
    }

    private fun tileW() = (56 * dp).toInt()

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        // a hairline under the strip, at the top of the screen
        canvas.drawRect(0f, height - dp.coerceAtLeast(1f), width.toFloat(), height.toFloat(), sep)
    }

    /** The «Группы» tile, once there are groups: the folder takes the colour of the one shown; [rest]: the accounts it leaves out have unread. */
    fun renderGroups(any: Boolean, shown: Group?, rest: Boolean) {
        groups.visibility = if (any) VISIBLE else GONE
        groups.isSelected = shown != null
        groups.color = shown?.color?.toColorInt() ?: Color.GRAY
        groups.dot = shown != null && rest
        groups.contentDescription = shown?.let { "Группа «${it.name}», показаны только её аккаунты" + if (rest) ", в остальных есть непрочитанные" else "" }
            ?: "Группы аккаунтов"
        groups.invalidate()
    }

    /** [aiMark]: the modules together "on", "paused" or "off"; [aiOpen]: a module page is open. */
    @SuppressLint("ClickableViewAccessibility") // the listener only watches, the tile handles its touches itself
    fun render(accounts: List<TileState>, settingsOpen: Boolean, updateReady: Boolean, aiMark: String = "off", aiOpen: Boolean = false) {
        if (drag.active) {
            late = { render(accounts, settingsOpen, updateReady, aiMark, aiOpen) }
            return
        }
        while (strip.childCount > accounts.size) strip.removeViewAt(strip.childCount - 1)
        while (strip.childCount < accounts.size) {
            val t = Tile(context, Tile.Kind.ACCOUNT)
            t.setOnClickListener { v -> (v as Tile).accountId?.let(listener::onOpen) }
            t.setOnTouchListener { v, e -> drag.touch(v, e); false }
            drag.attach(t)
            strip.addView(t, LayoutParams(tileW(), ViewGroup.LayoutParams.MATCH_PARENT))
        }
        var activeTile: View? = null
        accounts.forEachIndexed { i, a ->
            val t = strip.getChildAt(i) as Tile
            t.accountId = a.id
            t.label = Rules.initials(a.name)
            t.color = a.color.toColorInt()
            t.unread = a.unread
            t.isSelected = a.selected
            t.asleep = a.asleep
            t.keep = a.keep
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
        gear.isSelected = settingsOpen && !aiOpen
        ai.isSelected = aiOpen
        ai.aiMark = aiMark
        ai.contentDescription = "Модули: " + when (aiMark) {
            "on" -> "работают"
            "paused" -> "на паузе"
            else -> "выключены"
        }
        ai.invalidate()
        gear.dot = updateReady
        gear.invalidate()
        val target = activeTile
        strip.moveTo(target)
        target?.let { t -> post { scroll.requestChildRectangleOnScreen(strip, Rect(t), false) } }
    }

    /** The strip of account tiles; the white «pill» under the open account slides from tile to tile. */
    private class PillStrip(context: Context) : LinearLayout(context) {
        private val dp = resources.displayMetrics.density
        private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.pill) }
        private val shadow = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.sep) }
        private val rect = RectF()
        private var x = -1f
        private var shown = 0f
        private var anim: ValueAnimator? = null
        private var target: View? = null

        init {
            setWillNotDraw(false)
        }

        fun moveTo(v: View?) {
            target = v
            if (v == null) {
                animateTo(x, 0f)
                return
            }
            if (v.width == 0) {
                post { if (target === v) moveTo(v) }
                return
            }
            val cx = v.left + v.width / 2f
            if (!isAttachedToWindow) {
                x = cx
                shown = 1f
                invalidate()
                return
            }
            if (x < 0 || shown == 0f) {
                x = cx
                animateTo(cx, 1f)
            } else if (cx != x || shown != 1f) {
                animateTo(cx, 1f)
            }
        }

        /** Tiles changed places: the pill is under its account at once. */
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            super.onLayout(changed, l, t, r, b)
            val v = target ?: return
            if (anim?.isRunning != true && x >= 0 && v.width > 0) x = v.left + v.width / 2f
        }

        private fun animateTo(toX: Float, toShown: Float) {
            anim?.cancel()
            val fromX = x
            val fromShown = shown
            anim = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 260
                interpolator = Sheet.EASE_SLIDE
                addUpdateListener {
                    val f = it.animatedValue as Float
                    x = fromX + (toX - fromX) * f
                    shown = fromShown + (toShown - fromShown) * f
                    invalidate()
                }
                start()
            }
        }

        override fun dispatchDraw(canvas: Canvas) {
            if (shown > 0f && x >= 0) {
                val cy = height / 2f
                val h = 25 * dp * (0.85f + 0.15f * shown)
                val x = x + (target?.translationX ?: 0f)
                rect.set(x - h, cy - h, x + h, cy + h)
                shadow.alpha = (255 * shown).toInt()
                p.alpha = (255 * shown).toInt()
                canvas.drawRoundRect(rect.left - dp * 0.5f, rect.top - dp * 0.5f, rect.right + dp * 0.5f, rect.bottom + dp, 16.5f * dp, 16.5f * dp, shadow)
                canvas.drawRoundRect(rect, 16 * dp, 16 * dp, p)
            }
            super.dispatchDraw(canvas)
        }
    }

    private fun Rect(v: View) = android.graphics.Rect(v.left, 0, v.right, v.height)

    /** One tile of the strip, drawn by hand so it matches the desktop rail. */
    class Tile(context: Context, val kind: Kind) : View(context) {
        enum class Kind { ACCOUNT, ADD, GROUPS, TOOLS, SETTINGS }

        var accountId: String? = null
        var label = ""
        var color = Color.GRAY
        var unread = 0
            set(v) {
                // a new or bigger counter pops in, as the badges of Max / Web A do
                if (v > field && v > 0 && isAttachedToWindow) pop()
                field = v
            }
        var asleep = false
        var keep = false
        var dot = false
        var aiMark = "off"

        private val dp = resources.displayMetrics.density
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
            textAlign = Paint.Align.CENTER
        }
        private val fg = context.getColor(R.color.fg)
        private val fg2 = context.getColor(R.color.fg2)
        private val pill = context.getColor(R.color.pill)
        private val accent = context.getColor(R.color.accent)
        private val accentFill = context.getColor(R.color.accent_fill)
        // Hivo family: the current account is ringed in honey in every Hivo app
        private val honey = context.getColor(R.color.honey)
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

        private var badgeScale = 1f
        private var ring = 0f
        private var ringAnim: ValueAnimator? = null

        private fun pop() {
            ValueAnimator.ofFloat(0.4f, 1f).apply {
                duration = 320
                interpolator = OvershootInterpolator(2.2f)
                addUpdateListener { badgeScale = it.animatedValue as Float; invalidate() }
                start()
            }
        }

        override fun setSelected(selected: Boolean) {
            val was = isSelected
            super.setSelected(selected)
            if (kind != Kind.ACCOUNT) return
            if (!isAttachedToWindow) {
                ring = if (selected) 1f else 0f
                return
            }
            if (was == selected) return
            ringAnim?.cancel()
            ringAnim = ValueAnimator.ofFloat(ring, if (selected) 1f else 0f).apply {
                duration = 220
                interpolator = Sheet.EASE_STANDARD
                addUpdateListener { ring = it.animatedValue as Float; invalidate() }
                start()
            }
        }

        override fun setPressed(pressed: Boolean) {
            super.setPressed(pressed)
            // a tile gives way under the finger
            animate().scaleX(if (pressed) 0.9f else 1f).scaleY(if (pressed) 0.9f else 1f)
                .setDuration(if (pressed) 90 else 160).setInterpolator(Sheet.EASE_STANDARD).start()
        }

        override fun onDraw(canvas: Canvas) {
            val cx = width / 2f
            val cy = height / 2f
            val r = 19 * dp
            if (isSelected && (kind == Kind.SETTINGS || kind == Kind.TOOLS)) {
                p.color = pill
                p.style = Paint.Style.FILL
                rect.set(cx - 25 * dp, cy - 25 * dp, cx + 25 * dp, cy + 25 * dp)
                canvas.drawRoundRect(rect, 16 * dp, 16 * dp, p)
            }
            when (kind) {
                Kind.ACCOUNT -> {
                    p.style = Paint.Style.FILL
                    p.color = color
                    p.alpha = if (asleep) 150 else 255
                    canvas.drawCircle(cx, cy, r, p)
                    p.alpha = 255
                    if (ring > 0f) {
                        p.style = Paint.Style.STROKE
                        p.strokeWidth = 2 * dp
                        p.color = honey
                        p.alpha = (255 * ring).toInt()
                        canvas.drawCircle(cx, cy, r + (1 + 2 * ring) * dp, p)
                        p.alpha = 255
                    }
                    text.color = Color.WHITE
                    text.textSize = (if (label.codePointCount(0, label.length) >= 3) 12 else 15) * dp
                    canvas.drawText(label, cx, cy - (text.descent() + text.ascent()) / 2, text)
                    if (unread > 0) {
                        canvas.withScale(badgeScale, badgeScale, cx + 13 * dp, cy - 15 * dp) {
                            badge(this, cx + 13 * dp, cy - 15 * dp, if (unread > 99) "99+" else unread.toString())
                        }
                    }
                    if (asleep) mark(canvas, cx + 14 * dp, cy + 14 * dp, moon = true)
                    else if (keep) mark(canvas, cx + 14 * dp, cy + 14 * dp, moon = false)
                }
                Kind.ADD -> fill(canvas, cx, cy, PLUS, fg2)
                Kind.GROUPS -> {
                    fill(canvas, cx, cy, FOLDER, if (isSelected) color else fg2)
                    if (dot) {
                        p.style = Paint.Style.FILL
                        p.color = surface
                        canvas.drawCircle(cx + 11 * dp, cy - 9 * dp, 5.5f * dp, p)
                        p.color = accent
                        canvas.drawCircle(cx + 11 * dp, cy - 9 * dp, 4 * dp, p)
                    }
                }
                Kind.TOOLS -> {
                    // filled like «+» and the gear next to it (the family icons are filled)
                    fill(canvas, cx, cy, TOOLS, if (isSelected) accent else fg2)
                    if (aiMark != "off") {
                        p.style = Paint.Style.FILL
                        p.color = surface
                        canvas.drawCircle(cx + 10 * dp, cy - 7 * dp, 5.5f * dp, p)
                        p.color = if (aiMark == "on") ON else muted
                        canvas.drawCircle(cx + 10 * dp, cy - 7 * dp, 4 * dp, p)
                    }
                }
                Kind.SETTINGS -> {
                    fill(canvas, cx, cy, GEAR, if (isSelected) accent else fg2)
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

        /** A filled 24×24 Hivo family shape (Sheet.FAMILY), 24dp, centred on (x, y): «+» and the gear, as on the desktop rail. */
        private fun fill(canvas: Canvas, x: Float, y: Float, path: Path, color: Int) {
            p.style = Paint.Style.FILL
            p.color = color
            canvas.withTranslation(x - 12 * dp, y - 12 * dp) {
                scale(dp, dp)
                drawPath(path, p)
            }
        }

        private fun badge(canvas: Canvas, x: Float, y: Float, s: String) {
            text.textSize = 11f * dp
            val w = maxOf(text.measureText(s) + 9 * dp, 17 * dp)
            rect.set(x - w / 2, y - 8.5f * dp, x + w / 2, y + 8.5f * dp)
            p.style = Paint.Style.FILL
            p.color = surface
            canvas.drawRoundRect(RectF(rect.left - 2 * dp, rect.top - 2 * dp, rect.right + 2 * dp, rect.bottom + 2 * dp), 11 * dp, 11 * dp, p)
            p.color = if (asleep) muted else accentFill
            canvas.drawRoundRect(rect, 8.5f * dp, 8.5f * dp, p)
            text.color = Color.WHITE
            canvas.drawText(s, x, y - (text.descent() + text.ascent()) / 2, text)
        }

        private fun mark(canvas: Canvas, x: Float, y: Float, moon: Boolean) {
            p.style = Paint.Style.FILL
            p.color = surface
            canvas.drawCircle(x, y, 7.5f * dp, p)
            p.color = if (moon) muted else accentFill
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

        companion object {
            private val FOLDER = PathParser.createPathFromPathData(Sheet.FAMILY.getValue("fam.folder"))
            private val PLUS = PathParser.createPathFromPathData(Sheet.FAMILY.getValue("fam.plus"))
            private val ON = 0xFF22B07D.toInt()
            /** «Модули»: four rounded squares. */
            private val TOOLS = PathParser.createPathFromPathData(
                "M5 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" +
                    "M15 4h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" +
                    "M5 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z" +
                    "M15 14h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z",
            )
            private val GEAR = PathParser.createPathFromPathData(Sheet.FAMILY.getValue("fam.settings"))
        }
    }
}
