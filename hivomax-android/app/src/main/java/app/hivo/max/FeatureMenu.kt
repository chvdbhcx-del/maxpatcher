package app.hivo.max

import android.app.Activity
import android.app.Dialog
import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import androidx.core.graphics.ColorUtils

/**
 * «Функции»: a glass menu that floats up out of its button in the [Dock], as on the iPhone sites (#fmenu): a line per
 * module with its icon (no tile), its state in grey and a count where there is one. Tapping outside or the button
 * again closes it.
 */
class FeatureMenu(private val activity: Activity) {
    /** One line: family icon key, title, grey state, count (0: none), what a tap opens. */
    data class Item(val icon: String, val title: String, val sub: String, val count: Int, val open: () -> Unit)

    private val dp = activity.resources.displayMetrics.density
    private val dialog = Dialog(activity, R.style.Theme_HivoMax_Sheet)
    private var card: LinearLayout? = null
    private var closing = false

    val isShowing get() = dialog.isShowing

    /**
     * Opens over [dock], its tail on the «Функции» button. Frosted glass as on the sites: what lies under the menu is
     * taken from the screen (PixelCopy, WebView included), blurred and tinted ([frosted]); the system window blur is
     * not drawn on many phones. If the copy fails, the plain dense glass.
     */
    fun show(dock: Dock, items: List<Item>, onClosed: () -> Unit) {
        val c = card(activity, items) { dismiss(it.open) }
        card = c
        val loc = IntArray(2)
        dock.getLocationOnScreen(loc)
        val sw = activity.resources.displayMetrics.widthPixels
        val w = minOf((300 * dp).toInt(), sw - (24 * dp).toInt())
        val bx = loc[0] + dock.centerOf("features")
        val left = (bx - w / 2f).toInt().coerceIn((12 * dp).toInt(), sw - w - (12 * dp).toInt())
        c.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED))
        val bottom = loc[1] - (10 * dp).toInt()
        val top = bottom - c.measuredHeight
        val win = IntArray(2)
        activity.window.decorView.getLocationOnScreen(win)
        val rect = android.graphics.Rect(left - win[0], top - win[1], left - win[0] + w, bottom - win[1])
        val open = { bg: android.graphics.Bitmap? ->
            if (bg != null) c.background = frosted(activity, bg)
            open(c, left, w, bx, loc[1], onClosed)
        }
        if (rect.width() <= 0 || rect.height() <= 0 || rect.top < 0) { open(null); return }
        try {
            val shot = android.graphics.Bitmap.createBitmap(rect.width(), rect.height(), android.graphics.Bitmap.Config.ARGB_8888)
            android.view.PixelCopy.request(activity.window, rect, shot, { r ->
                if (!activity.isFinishing) open(if (r == android.view.PixelCopy.SUCCESS) shot else null)
            }, android.os.Handler(android.os.Looper.getMainLooper()))
        } catch (_: Exception) {
            open(null)
        }
    }

    private fun open(c: LinearLayout, left: Int, w: Int, bx: Float, dockTop: Int, onClosed: () -> Unit) {
        val root = FrameLayout(activity)
        root.setOnClickListener { dismiss(null) }
        root.addView(c, FrameLayout.LayoutParams(w, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.START).apply {
            leftMargin = left
            bottomMargin = 0
        })
        dialog.setContentView(root)
        dialog.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setBackgroundDrawableResource(android.R.color.transparent)
            clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        }
        dialog.setOnDismissListener { onClosed() }
        dialog.show()
        c.alpha = 0f
        // the card's bottom sits 10dp over the capsule, whatever the window's own insets
        root.post {
            val rl = IntArray(2)
            root.getLocationOnScreen(rl)
            val bottomOnScreen = dockTop - (10 * dp).toInt()
            (c.layoutParams as FrameLayout.LayoutParams).bottomMargin = (rl[1] + root.height) - bottomOnScreen
            c.requestLayout()
            c.pivotX = (bx - left).coerceIn(0f, w.toFloat())
            c.pivotY = c.measuredHeight.toFloat().takeIf { it > 0 } ?: (220 * dp)
            c.scaleX = 0.9f; c.scaleY = 0.9f; c.alpha = 0f; c.translationY = 14 * dp
            c.animate().scaleX(1f).scaleY(1f).alpha(1f).translationY(0f).setDuration(200).setInterpolator(Glass.EASE_PILL).start()
            stagger(c)
        }
    }

    fun dismiss(after: (() -> Unit)?) {
        val c = card
        if (closing || c == null) return
        closing = true
        c.animate().cancel()
        c.animate().scaleX(0.85f).scaleY(0.85f).alpha(0f).translationY(8 * dp).setDuration(150).setInterpolator(Sheet.EASE_STANDARD)
            .withEndAction {
                if (dialog.isShowing) try { dialog.dismiss() } catch (_: Exception) {}
                after?.invoke()
            }.start()
    }

    companion object {
        /** The share of the page colour over the blur: the same glass in every Hivo app (Hivogram, Space, WA, Max). */
        const val TINT = 0.62f // 0x9E
        const val GLASS_SCALE = 10
        const val GLASS_BLUR = 4
        const val GLASS_SATURATION = 1.8f

        /**
         * Frosted glass from a picture of what lies under it: shrunk 10 times, three passes of a box blur of 4, more colour
         * (saturate 1.8), rounded 24dp; then the tint of the page colour, the sheen and the rim ([Glass] at 62%).
         */
        fun frosted(context: Context, under: android.graphics.Bitmap, radiusDp: Float = 24f): android.graphics.drawable.Drawable {
            val dp = context.resources.displayMetrics.density
            val sw = maxOf(1, under.width / GLASS_SCALE)
            val sh = maxOf(1, under.height / GLASS_SCALE)
            val small = android.graphics.Bitmap.createScaledBitmap(under, sw, sh, true).copy(android.graphics.Bitmap.Config.ARGB_8888, true)
            val px = IntArray(sw * sh)
            small.getPixels(px, 0, sw, 0, 0, sw, sh)
            repeat(3) { boxBlur(px, sw, sh, GLASS_BLUR) }
            small.setPixels(px, 0, sw, 0, 0, sw, sh)
            val radius = radiusDp * dp
            val glass = Glass(context, radius, TINT)
            return object : android.graphics.drawable.Drawable() {
                private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG or android.graphics.Paint.FILTER_BITMAP_FLAG).apply {
                    colorFilter = android.graphics.ColorMatrixColorFilter(android.graphics.ColorMatrix().apply { setSaturation(GLASS_SATURATION) })
                }
                private val m = android.graphics.Matrix()
                private val r = android.graphics.RectF()
                override fun onBoundsChange(bounds: android.graphics.Rect) {
                    r.set(bounds)
                    paint.shader = android.graphics.BitmapShader(small, android.graphics.Shader.TileMode.CLAMP, android.graphics.Shader.TileMode.CLAMP).apply {
                        m.setScale(bounds.width() / sw.toFloat(), bounds.height() / sh.toFloat())
                        m.postTranslate(bounds.left.toFloat(), bounds.top.toFloat())
                        setLocalMatrix(m)
                    }
                    glass.bounds = bounds
                }
                override fun draw(canvas: android.graphics.Canvas) {
                    canvas.drawRoundRect(r, radius, radius, paint)
                    glass.draw(canvas)
                }
                override fun setAlpha(alpha: Int) {}
                override fun setColorFilter(colorFilter: android.graphics.ColorFilter?) {}
                @Deprecated("Deprecated in Java")
                override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
            }
        }

        /** One horizontal and one vertical pass of a box blur of radius [rad], in place. */
        fun boxBlur(px: IntArray, w: Int, h: Int, rad: Int) {
            val tmp = IntArray(px.size)
            fun pass(src: IntArray, dst: IntArray, len: Int, lines: Int, at: (Int, Int) -> Int) {
                for (l in 0 until lines) {
                    for (i in 0 until len) {
                        var a = 0; var rr = 0; var g = 0; var b = 0; var n = 0
                        for (k in -rad..rad) {
                            val j = (i + k).coerceIn(0, len - 1)
                            val c = src[at(l, j)]
                            a += c ushr 24; rr += (c shr 16) and 0xff; g += (c shr 8) and 0xff; b += c and 0xff; n++
                        }
                        dst[at(l, i)] = ((a / n) shl 24) or ((rr / n) shl 16) or ((g / n) shl 8) or (b / n)
                    }
                }
            }
            pass(px, tmp, w, h) { l, i -> l * w + i }
            pass(tmp, px, h, w) { l, i -> i * w + l }
        }

        /** The rows come in one after another, as fmItem on the sites. */
        fun stagger(c: LinearLayout) {
            val dp = c.resources.displayMetrics.density
            for (i in 0 until c.childCount) {
                val v = c.getChildAt(i)
                v.alpha = 0f
                v.translationY = 10 * dp
                v.animate().alpha(1f).translationY(0f).setStartDelay(20L + 25L * i).setDuration(200).setInterpolator(Sheet.EASE_SLIDE).start()
            }
        }

        /** The glass card itself (also drawn by the render test). */
        fun card(context: Context, items: List<Item>, onTap: (Item) -> Unit): LinearLayout {
            val dp = context.resources.displayMetrics.density
            val night = (context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) ==
                android.content.res.Configuration.UI_MODE_NIGHT_YES
            val fg = context.getColor(R.color.fg)
            val fg2 = context.getColor(R.color.fg2)
            val accent = context.getColor(R.color.accent)
            val accentFill = context.getColor(R.color.accent_fill)
            val font = ResourcesCompat.getFont(context, R.font.nunito_semibold)
            val c = LinearLayout(context)
            c.orientation = LinearLayout.VERTICAL
            c.background = Glass(context, 24 * dp, if (night) 0.94f else 0.93f)
            c.elevation = 0f
            c.setPadding((6 * dp).toInt(), (6 * dp).toInt(), (6 * dp).toInt(), (6 * dp).toInt())
            c.isClickable = true
            for (it in items) {
                val row = LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    minimumHeight = (62 * dp).toInt()
                    setPadding((14 * dp).toInt(), (8 * dp).toInt(), (14 * dp).toInt(), (8 * dp).toInt())
                    isClickable = true
                    background = android.graphics.drawable.RippleDrawable(
                        android.content.res.ColorStateList.valueOf(ColorUtils.setAlphaComponent(fg, 0x1F)), null,
                        GradientDrawable().apply { cornerRadius = 20 * dp; setColor(0xFF000000.toInt()) },
                    )
                    contentDescription = "${it.title}, ${it.sub}"
                    setOnClickListener { _ -> onTap(it) }
                }
                row.addView(ImageView(context).apply { setImageDrawable(Sheet.IconDrawable(it.icon, accent, dp)) },
                    LinearLayout.LayoutParams((26 * dp).toInt(), (26 * dp).toInt()).apply { marginEnd = (16 * dp).toInt() })
                val texts = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }
                texts.addView(TextView(context).apply {
                    text = it.title; textSize = 16f; setTextColor(fg); typeface = font; maxLines = 1; ellipsize = TextUtils.TruncateAt.END
                })
                texts.addView(TextView(context).apply {
                    text = it.sub; textSize = 13f; setTextColor(fg2); typeface = font; maxLines = 1; ellipsize = TextUtils.TruncateAt.END
                })
                row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                if (it.count > 0) row.addView(TextView(context).apply {
                    text = if (it.count > 99) "99+" else it.count.toString()
                    textSize = 12f
                    setTextColor(0xFFFFFFFF.toInt())
                    typeface = font
                    gravity = Gravity.CENTER
                    includeFontPadding = false
                    minWidth = (22 * dp).toInt()
                    setPadding((7 * dp).toInt(), 0, (7 * dp).toInt(), 0)
                    background = GradientDrawable().apply { cornerRadius = 11 * dp; setColor(accentFill) }
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, (22 * dp).toInt()).apply { marginStart = (10 * dp).toInt() })
                c.addView(row)
            }
            return c
        }
    }
}
