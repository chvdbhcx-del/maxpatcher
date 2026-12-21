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

    /** Opens over [dock], its tail on the «Функции» button. */
    fun show(dock: Dock, items: List<Item>, onClosed: () -> Unit) {
        val c = card(activity, items) { dismiss(it.open) }
        card = c
        val root = FrameLayout(activity)
        root.setOnClickListener { dismiss(null) }
        val loc = IntArray(2)
        dock.getLocationOnScreen(loc)
        val w = minOf((300 * dp).toInt(), activity.resources.displayMetrics.widthPixels - (24 * dp).toInt())
        val bx = loc[0] + dock.centerOf("features")
        val left = (bx - w / 2f).toInt().coerceIn((12 * dp).toInt(), activity.resources.displayMetrics.widthPixels - w - (12 * dp).toInt())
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
        // the card's bottom sits 10dp over the capsule, whatever the window's own insets
        root.post {
            val rl = IntArray(2)
            root.getLocationOnScreen(rl)
            val bottomOnScreen = loc[1] - (10 * dp).toInt()
            (c.layoutParams as FrameLayout.LayoutParams).bottomMargin = (rl[1] + root.height) - bottomOnScreen
            c.requestLayout()
            c.pivotX = (bx - left).coerceIn(0f, w.toFloat())
            c.pivotY = c.height.toFloat().takeIf { it > 0 } ?: (220 * dp)
            c.scaleX = 0.6f; c.scaleY = 0.6f; c.alpha = 0f; c.translationY = 14 * dp
            c.animate().scaleX(1f).scaleY(1f).alpha(1f).translationY(0f).setDuration(340).setInterpolator(Glass.EASE_BOUNCE).start()
            stagger(c)
        }
    }

    fun dismiss(after: (() -> Unit)?) {
        val c = card
        if (closing || c == null) return
        closing = true
        c.animate().cancel()
        c.animate().scaleX(0.85f).scaleY(0.85f).alpha(0f).translationY(8 * dp).setDuration(160).setInterpolator(Sheet.EASE_STANDARD)
            .withEndAction {
                if (dialog.isShowing) try { dialog.dismiss() } catch (_: Exception) {}
                after?.invoke()
            }.start()
    }

    companion object {
        /** The rows come in one after another, as fmItem on the sites. */
        fun stagger(c: LinearLayout) {
            val dp = c.resources.displayMetrics.density
            for (i in 0 until c.childCount) {
                val v = c.getChildAt(i)
                v.alpha = 0f
                v.translationY = 10 * dp
                v.animate().alpha(1f).translationY(0f).setStartDelay(60L + 35L * i).setDuration(260).setInterpolator(Sheet.EASE_SLIDE).start()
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
            val font = ResourcesCompat.getFont(context, R.font.nunito_semibold)
            val c = LinearLayout(context)
            c.orientation = LinearLayout.VERTICAL
            c.background = Glass(context, 26 * dp, if (night) 0.94f else 0.93f)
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
                    text = it.title; textSize = 16.5f; setTextColor(fg); typeface = font; maxLines = 1; ellipsize = TextUtils.TruncateAt.END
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
                    background = GradientDrawable().apply { cornerRadius = 11 * dp; setColor(accent) }
                }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, (22 * dp).toInt()).apply { marginStart = (10 * dp).toInt() })
                c.addView(row)
            }
            return c
        }
    }
}
