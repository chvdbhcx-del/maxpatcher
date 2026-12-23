package app.hivo.max

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.view.MotionEvent
import android.view.View
import android.view.animation.PathInterpolator
import androidx.core.content.res.ResourcesCompat
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.PathParser
import androidx.core.graphics.withTranslation
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import androidx.customview.widget.ExploreByTouchHelper

/**
 * Hivo glass, as on the iPhone sites (hivomax-ios shell.css, «liquid glass» of the Hivogram host): a translucent fill
 * of the strip colour, a light sheen on the upper half and a thin bright rim. [fill] is the share of the colour
 * (the rest shows what lies behind); with a blur behind the window it can be lower.
 */
class Glass(context: Context, private val radius: Float, private val fill: Float) : Drawable() {
    private val dp = context.resources.displayMetrics.density
    private val night = (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    private val base = context.getColor(R.color.surface)
    private val p = Paint(Paint.ANTI_ALIAS_FLAG)
    private val sheen = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val r = RectF()

    override fun onBoundsChange(bounds: android.graphics.Rect) {
        r.set(bounds)
        val top = if (night) 0x1FFFFFFF else 0x73FFFFFF
        sheen.shader = LinearGradient(0f, r.top, 0f, r.top + r.height() * 0.55f, top, 0x00FFFFFF, Shader.TileMode.CLAMP)
    }

    override fun draw(canvas: Canvas) {
        val rad = minOf(radius, r.height() / 2)
        p.color = ColorUtils.setAlphaComponent(base, (255 * fill).toInt())
        canvas.drawRoundRect(r, rad, rad, p)
        canvas.drawRoundRect(r, rad, rad, sheen)
        rim.strokeWidth = maxOf(1f, dp * 0.75f)
        rim.color = if (night) 0x24FFFFFF else 0x99FFFFFF.toInt()
        val h = rim.strokeWidth / 2
        canvas.drawRoundRect(r.left + h, r.top + h, r.right - h, r.bottom - h, rad - h, rad - h, rim)
        // a hairline of shade under the rim, so a light capsule still shows on a white page
        rim.color = if (night) 0x33000000 else 0x14000000
        canvas.drawRoundRect(r.left - h, r.top - h, r.right + h, r.bottom + h, rad + h, rad + h, rim)
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT

    companion object {
        /** The sliding pill and the menu: the family curve (motion.css --hv-ease-standard), as on the sites. */
        val EASE_PILL = PathInterpolator(0.22f, 1f, 0.36f, 1f)
    }
}

/**
 * The floating capsule at the bottom of the phone screen, as on the iPhone sites: «Чаты», «Функции» (opens the menu
 * of the modules, [FeatureMenu]) and «Настройки». The open one sits on a pill that slides from button to button.
 * It floats over the page, rides away when the keyboard is up or a chat is open ([hide]).
 */
@SuppressLint("ViewConstructor")
class Dock(context: Context, private val onTap: (String, Dock) -> Unit) : View(context) {
    private val dp = resources.displayMetrics.density
    private val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    private val glass = Glass(context, 32 * dp, if (night) 0.94f else 0.93f)
    private val fg2 = context.getColor(R.color.fg2)
    private val accent = context.getColor(R.color.accent_text)
    private val accentFill = context.getColor(R.color.accent_fill)
    private val pillColor = ColorUtils.setAlphaComponent(context.getColor(R.color.pill), if (night) 230 else 215)
    private val p = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shade = Paint(Paint.ANTI_ALIAS_FLAG)
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
        textAlign = Paint.Align.CENTER
    }
    private val rect = RectF()
    private val clip = Path()

    /** Frosted glass from what lies under the capsule ([FeatureMenu.frosted]); null: the plain dense glass. */
    var backdrop: Drawable? = null
        set(v) { field = v; v?.setBounds(0, 0, width, height); invalidate() }

    val keys = listOf("chats", "features", "settings")
    private val labels = listOf("Чаты", "Функции", "Настройки")
    private val icons = listOf(CHATS, GRID, GEAR)

    var selected = "chats"
        private set
    private var badge = 0
    private var dot = false
    private var pillX = -1f
    private var pillAnim: ValueAnimator? = null
    private var pressed = -1
    private var press = 0f
    private var shownHidden = false

    /** The capsule is one drawing; for TalkBack and a keyboard it is three buttons with their state. */
    private val access = object : ExploreByTouchHelper(this) {
        override fun getVirtualViewAt(x: Float, y: Float) = if (width > 0 && y >= 0 && y <= height) slot(x) else INVALID_ID

        override fun getVisibleVirtualViews(ids: MutableList<Int>) {
            ids.addAll(keys.indices)
        }

        override fun onPopulateNodeForVirtualView(id: Int, node: AccessibilityNodeInfoCompat) {
            node.className = "android.widget.Button"
            node.contentDescription = describe(id)
            node.isSelected = keys[id] == selected
            node.isClickable = true
            node.addAction(AccessibilityNodeInfoCompat.AccessibilityActionCompat.ACTION_CLICK)
            val w = maxOf(width, keys.size)
            @Suppress("DEPRECATION")
            node.setBoundsInParent(android.graphics.Rect(w * id / keys.size, 0, w * (id + 1) / keys.size, maxOf(height, 1)))
        }

        override fun onPerformActionForVirtualView(id: Int, action: Int, args: android.os.Bundle?): Boolean {
            if (action != AccessibilityNodeInfoCompat.ACTION_CLICK) return false
            onTap(keys[id], this@Dock)
            return true
        }
    }

    /** What TalkBack says for a button: its name, the count or the update, whether it is open. */
    fun describe(i: Int): String = listOfNotNull(
        labels[i],
        "ждут повтора: $badge".takeIf { keys[i] == "features" && badge > 0 },
        "есть обновление".takeIf { keys[i] == "settings" && dot },
        "открыто".takeIf { keys[i] == selected },
    ).joinToString(", ")

    override fun dispatchHoverEvent(e: MotionEvent) = access.dispatchHoverEvent(e) || super.dispatchHoverEvent(e)

    override fun dispatchKeyEvent(e: android.view.KeyEvent) = access.dispatchKeyEvent(e) || super.dispatchKeyEvent(e)

    override fun onFocusChanged(gained: Boolean, direction: Int, from: android.graphics.Rect?) {
        super.onFocusChanged(gained, direction, from)
        access.onFocusChanged(gained, direction, from)
    }

    init {
        isClickable = true
        isFocusable = true
        setWillNotDraw(false)
        ViewCompat.setAccessibilityDelegate(this, access)
        // the shadow is ours (onDraw): the system one would show through the glass
        setLayerType(LAYER_TYPE_NONE, null)
    }

    /** Index of the button under [x]. */
    private fun slot(x: Float) = ((x / width) * keys.size).toInt().coerceIn(0, keys.size - 1)
    private fun slotX(i: Int) = width * (i + 0.5f) / keys.size

    fun centerOf(key: String): Float = slotX(keys.indexOf(key).coerceAtLeast(0))

    fun render(selected: String, featuresBadge: Int, settingsDot: Boolean) {
        val moved = selected != this.selected
        this.selected = selected
        badge = featuresBadge
        dot = settingsDot
        access.invalidateRoot()
        if (width == 0) {
            pillX = -1f
            invalidate()
            return
        }
        val to = centerOf(selected)
        if (pillX < 0 || !isAttachedToWindow) {
            pillX = to
            invalidate()
        } else if (moved || pillX != to) slideTo(to)
        else invalidate()
    }

    private fun slideTo(to: Float) {
        pillAnim?.cancel()
        val from = pillX
        pillAnim = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 300
            interpolator = Glass.EASE_PILL
            addUpdateListener { pillX = from + (to - from) * (it.animatedValue as Float); invalidate() }
            start()
        }
    }

    /** Away under the bottom edge (keyboard, an open chat) or back; [gone] runs when it is out of sight. */
    fun hide(hidden: Boolean, gone: () -> Unit = {}) {
        if (hidden == shownHidden) return
        shownHidden = hidden
        val lp = layoutParams as? android.view.ViewGroup.MarginLayoutParams
        val away = height + (lp?.bottomMargin ?: 0) + 24 * dp
        animate().cancel()
        if (hidden) {
            animate().translationY(away).alpha(0f).setDuration(200).setInterpolator(Sheet.EASE_STANDARD)
                .withEndAction { visibility = INVISIBLE; gone() }.start()
        } else {
            visibility = VISIBLE
            animate().translationY(0f).alpha(1f).setDuration(300).setInterpolator(Sheet.EASE_SLIDE).start()
        }
    }

    val isHidden get() = shownHidden

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        glass.setBounds(0, 0, w, h)
        backdrop?.setBounds(0, 0, w, h)
        if (w > 0) pillX = centerOf(selected)
        clip.reset()
        clip.addRoundRect(0f, 0f, w.toFloat(), h.toFloat(), h / 2f, h / 2f, Path.Direction.CW)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> { pressed = slot(e.x); animatePress(1f) }
            MotionEvent.ACTION_UP -> {
                val i = pressed
                animatePress(0f)
                if (i >= 0 && slot(e.x) == i && e.y in -16 * dp..height + 16 * dp) {
                    performHapticFeedback(android.view.HapticFeedbackConstants.CLOCK_TICK)
                    onTap(keys[i], this)
                }
            }
            MotionEvent.ACTION_CANCEL -> animatePress(0f)
        }
        return true
    }

    private var pressAnim: ValueAnimator? = null
    private fun animatePress(to: Float) {
        pressAnim?.cancel()
        pressAnim = ValueAnimator.ofFloat(press, to).apply {
            duration = if (to > 0) 90 else 200
            interpolator = Sheet.EASE_STANDARD
            addUpdateListener { press = it.animatedValue as Float; invalidate() }
            start()
        }
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        // elevation, outside the capsule only
        canvas.save()
        canvas.clipOutPath(clip)
        shade.color = Color.TRANSPARENT
        shade.setShadowLayer(18 * dp, 0f, 6 * dp, if (night) 0x66000000 else 0x2E000000)
        p.color = if (night) 0x55000000 else 0x22000000
        shade.color = p.color
        canvas.drawRoundRect(0f, 0f, w, h, h / 2, h / 2, shade)
        canvas.restore()
        (backdrop ?: glass).draw(canvas)

        val slotW = w / keys.size
        if (pillX >= 0) {
            p.color = pillColor
            rect.set(pillX - slotW / 2 + 5 * dp, 5 * dp, pillX + slotW / 2 - 5 * dp, h - 5 * dp)
            canvas.drawRoundRect(rect, rect.height() / 2, rect.height() / 2, p)
        }
        for (i in keys.indices) {
            val cx = slotX(i)
            val on = keys[i] == selected
            val color = if (on) accent else fg2
            val s = if (i == pressed) 1f - 0.08f * press else 1f
            canvas.save()
            canvas.scale(s, s, cx, h / 2)
            p.color = color
            canvas.withTranslation(cx - 12 * dp, h / 2 - 20 * dp) {
                scale(dp, dp)
                drawPath(icons[i], p)
            }
            text.textSize = 12f * dp
            text.color = color
            canvas.drawText(labels[i], cx, h / 2 + 18 * dp, text)
            if (keys[i] == "features" && badge > 0) badge(canvas, cx + 19 * dp, h / 2 - 20 * dp, if (badge > 99) "99+" else badge.toString())
            if (keys[i] == "settings" && dot) {
                p.color = accent
                canvas.drawCircle(cx + 14 * dp, h / 2 - 21 * dp, 4 * dp, p)
            }
            canvas.restore()
        }
    }

    /** Count: accent pill, digits centred, no ring (as the sites). */
    private fun badge(canvas: Canvas, x: Float, y: Float, s: String) {
        text.textSize = 11f * dp
        val bw = maxOf(text.measureText(s) + 9 * dp, 17 * dp)
        rect.set(x - bw / 2, y - 8.5f * dp, x + bw / 2, y + 8.5f * dp)
        p.color = accentFill
        canvas.drawRoundRect(rect, 8.5f * dp, 8.5f * dp, p)
        text.color = Color.WHITE
        val fm = text.fontMetrics
        canvas.drawText(s, x, y - (fm.ascent + fm.descent) / 2, text)
    }

    companion object {
        val CHATS: Path = PathParser.createPathFromPathData(Sheet.FAMILY.getValue("fam.chats"))
        val GEAR: Path = PathParser.createPathFromPathData(Sheet.FAMILY.getValue("fam.settings"))
        /** «Функции»: four filled squares, as I.grid on the sites. */
        val GRID: Path = PathParser.createPathFromPathData("M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z")
    }
}
