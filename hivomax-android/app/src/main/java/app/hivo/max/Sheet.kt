package app.hivo.max

import android.app.Activity
import androidx.core.content.res.ResourcesCompat
import android.app.Dialog
import android.content.Context
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.text.InputFilter
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.animation.PathInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.PathParser
import androidx.core.graphics.toColorInt
import androidx.core.graphics.withTranslation

/**
 * The Hivo bottom sheet: the account menu and every question the app asks (rename, remove, microphone), in
 * the colours of Max and the Hivo icon set, sliding up from the strip instead of a stock Android dialog.
 */
class Sheet(private val activity: Activity) {
    private val dp = activity.resources.displayMetrics.density
    private val fg = activity.getColor(R.color.fg)
    private val fg2 = activity.getColor(R.color.fg2)
    private val accent = activity.getColor(R.color.accent)
    private val sep = activity.getColor(R.color.sep)
    private val surface = activity.getColor(R.color.surface)
    private val danger = "#E53935".toColorInt()
    private val dialog = Dialog(activity, R.style.Theme_HivoMax_Sheet)
    private val card = LinearLayout(activity)
    private val content = LinearLayout(activity)
    private var closing = false
    private var onDismiss: (() -> Unit)? = null

    init {
        card.orientation = LinearLayout.VERTICAL
        card.background = GradientDrawable().apply {
            setColor(activity.getColor(R.color.bg))
            val r = 22 * dp
            cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
        }
        card.setPadding(0, (8 * dp).toInt(), 0, (12 * dp).toInt())
        card.isClickable = true
        // grab handle
        card.addView(View(activity).apply {
            background = GradientDrawable().apply { setColor(sep); cornerRadius = 2 * dp }
        }, LinearLayout.LayoutParams((36 * dp).toInt(), (4 * dp).toInt()).apply {
            gravity = Gravity.CENTER_HORIZONTAL
            bottomMargin = (8 * dp).toInt()
        })
        content.orientation = LinearLayout.VERTICAL
        card.addView(content)
        val root = FrameLayout(activity)
        root.setOnClickListener { dismiss() }
        root.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply {
            // tablets / landscape: a card, not a full-width strip
            val max = (520 * dp).toInt()
            val w = activity.resources.displayMetrics.widthPixels
            if (w > max) width = max
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        })
        root.setOnApplyWindowInsetsListener { _, insets ->
            @Suppress("DEPRECATION")
            card.setPadding(0, (8 * dp).toInt(), 0, (12 * dp).toInt() + insets.systemWindowInsetBottom)
            insets
        }
        dialog.setContentView(root)
        dialog.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            setBackgroundDrawableResource(android.R.color.transparent)
            addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            setDimAmount(0.4f)
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        dialog.setOnCancelListener { onDismiss?.invoke(); onDismiss = null }
    }

    /** Avatar, name and a grey line under it. */
    fun header(name: String, color: String?, subtitle: String?, avatarOf: String = name): Sheet {
        val row = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((20 * dp).toInt(), (4 * dp).toInt(), (20 * dp).toInt(), (12 * dp).toInt())
        }
        if (color != null) {
            row.addView(TextView(activity).apply {
                text = Rules.initials(avatarOf)
                setTextColor(0xffffffff.toInt())
                typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
                textSize = 15f
                gravity = Gravity.CENTER
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color.toColorInt()) }
            }, LinearLayout.LayoutParams((44 * dp).toInt(), (44 * dp).toInt()).apply { marginEnd = (14 * dp).toInt() })
        }
        val texts = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(label(name, 17f, fg, bold = true))
        if (subtitle != null) texts.addView(label(subtitle, 13.5f, fg2))
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        content.addView(row)
        return this
    }

    fun message(text: String): Sheet {
        content.addView(label(text, 15f, fg2).apply {
            setLineSpacing(0f, 1.2f)
            setPadding((20 * dp).toInt(), 0, (20 * dp).toInt(), (14 * dp).toInt())
        })
        return this
    }

    /** One menu line: Hivo icon, text, an optional «on» mark; tapping it closes the sheet first. */
    fun item(icon: String, text: String, isDanger: Boolean = false, on: Boolean? = null, action: () -> Unit): Sheet {
        val color = if (isDanger) danger else fg
        val row = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = (52 * dp).toInt()
            setPadding((20 * dp).toInt(), 0, (20 * dp).toInt(), 0)
            background = ripple(null)
            isClickable = true
            contentDescription = if (on == null) text else "$text, ${if (on) "включено" else "выключено"}"
            setOnClickListener { dismiss(action) }
        }
        row.addView(ImageView(activity).apply { setImageDrawable(IconDrawable(icon, if (isDanger) danger else fg2, dp)) },
            LinearLayout.LayoutParams((24 * dp).toInt(), (24 * dp).toInt()).apply { marginEnd = (18 * dp).toInt() })
        row.addView(label(text, 16f, color), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (on != null) row.addView(SwitchMark(activity, on, accent, fg2, dp), LinearLayout.LayoutParams((38 * dp).toInt(), (22 * dp).toInt()))
        content.addView(row)
        return this
    }

    fun divider(): Sheet {
        content.addView(View(activity).apply { setBackgroundColor(sep) },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp.toInt().coerceAtLeast(1)).apply {
                topMargin = (4 * dp).toInt(); bottomMargin = (4 * dp).toInt()
            })
        return this
    }

    /** A text field (rename); [done] gets its text. */
    fun field(value: String, max: Int, done: (String) -> Unit): Sheet {
        val input = EditText(activity).apply {
            setText(value)
            setSelection(value.length)
            isSingleLine = true
            filters = arrayOf(InputFilter.LengthFilter(max))
            setTextColor(fg)
            textSize = 17f
            imeOptions = EditorInfo.IME_ACTION_DONE
            background = GradientDrawable().apply {
                setColor(surface); cornerRadius = 12 * dp; setStroke((1.5f * dp).toInt(), accent)
            }
            setPadding((14 * dp).toInt(), (12 * dp).toInt(), (14 * dp).toInt(), (12 * dp).toInt())
            setOnEditorActionListener { _, id, _ ->
                if (id == EditorInfo.IME_ACTION_DONE) { dismiss { done(text.toString()) }; true } else false
            }
        }
        content.addView(input, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            setMargins((20 * dp).toInt(), 0, (20 * dp).toInt(), (14 * dp).toInt())
        })
        fieldView = input
        fieldDone = done
        return this
    }

    private var fieldView: EditText? = null
    private var fieldDone: ((String) -> Unit)? = null

    /** A row of buttons, the first one filled. Kinds: "primary", "danger", "ghost". */
    fun buttons(vararg b: Triple<String, String, () -> Unit>): Sheet {
        val row = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((20 * dp).toInt(), (2 * dp).toInt(), (20 * dp).toInt(), 0)
        }
        for ((text, kind, action) in b) {
            val fill = when (kind) { "primary" -> accent; "danger" -> danger; else -> 0 }
            val tv = label(text, 15.5f, if (fill != 0) 0xffffffff.toInt() else accent, bold = true).apply {
                gravity = Gravity.CENTER
                minHeight = (48 * dp).toInt()
                background = ripple(GradientDrawable().apply {
                    cornerRadius = 14 * dp
                    setColor(if (fill != 0) fill else (accent and 0x00ffffff) or 0x1f000000)
                })
                isClickable = true
                setOnClickListener {
                    val f = fieldView
                    val d = fieldDone
                    if (kind == "primary" && f != null && d != null) dismiss { d(f.text.toString()) } else dismiss(action)
                }
            }
            row.addView(tv, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = (8 * dp).toInt()
            })
        }
        content.addView(row)
        return this
    }

    /** Runs when the sheet goes away without a choice (tap outside, back). */
    fun onDismiss(f: () -> Unit): Sheet {
        onDismiss = f
        return this
    }

    fun show() {
        dialog.show()
        card.translationY = 400 * dp
        card.alpha = 0.6f
        card.animate().translationY(0f).alpha(1f).setDuration(260).setInterpolator(EASE_SLIDE).start()
        fieldView?.let { f ->
            f.requestFocus()
            f.selectAll()
            f.postDelayed({
                activity.getSystemService(InputMethodManager::class.java).showSoftInput(f, InputMethodManager.SHOW_IMPLICIT)
            }, 200)
        }
    }

    fun dismiss(after: (() -> Unit)? = null) {
        if (closing) return
        closing = true
        if (after == null) onDismiss?.invoke()
        onDismiss = null
        card.animate().translationY(card.height.toFloat() + 24 * dp).alpha(0.6f).setDuration(180).setInterpolator(EASE_STANDARD)
            .withEndAction {
                if (dialog.isShowing && !activity.isDestroyed) dialog.dismiss()
                after?.invoke()
            }.start()
    }

    private fun label(text: String, size: Float, color: Int, bold: Boolean = false) = TextView(activity).apply {
        this.text = text
        textSize = size
        setTextColor(color)
        ellipsize = TextUtils.TruncateAt.END
        if (bold) typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
    }

    private fun ripple(content: Drawable?) =
        RippleDrawable(ColorStateList.valueOf((fg and 0x00ffffff) or 0x1a000000), content, content ?: GradientDrawable().apply { setColor(0xff000000.toInt()) })

    /** A Hivo line icon (hivomax/ui/icons.js) as a drawable. */
    class IconDrawable(name: String, color: Int, private val dp: Float) : Drawable() {
        private val path: Path = PathParser.createPathFromPathData(ICONS[name] ?: ICONS.getValue("info"))
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            this.color = color
        }

        override fun draw(canvas: Canvas) {
            val b = bounds
            val s = b.width() / 24f
            canvas.withTranslation(b.left.toFloat(), b.top.toFloat()) {
                scale(s, s)
                drawPath(path, paint)
            }
        }

        override fun getIntrinsicWidth() = (24 * dp).toInt()
        override fun getIntrinsicHeight() = (24 * dp).toInt()
        override fun setAlpha(alpha: Int) { paint.alpha = alpha }
        override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter }
        @Deprecated("Deprecated in Java")
        override fun getOpacity() = PixelFormat.TRANSLUCENT
    }

    /** The Web A switch, drawn small for a menu line. */
    private class SwitchMark(context: Context, private val on: Boolean, private val accent: Int, private val off: Int, private val dp: Float) : View(context) {
        private val p = Paint(Paint.ANTI_ALIAS_FLAG)
        override fun onDraw(canvas: Canvas) {
            val cy = height / 2f
            p.color = if (on) accent else off
            p.alpha = if (on) 255 else 120
            canvas.drawRoundRect(2 * dp, cy - 7 * dp, width - 2 * dp, cy + 7 * dp, 7 * dp, 7 * dp, p)
            p.alpha = 255
            val x = if (on) width - 11 * dp else 11 * dp
            p.color = 0xffffffff.toInt()
            canvas.drawCircle(x, cy, 9 * dp, p)
            p.style = Paint.Style.STROKE
            p.strokeWidth = 2 * dp
            p.color = if (on) accent else off
            canvas.drawCircle(x, cy, 9 * dp, p)
            p.style = Paint.Style.FILL
        }
    }

    companion object {
        val EASE_SLIDE = PathInterpolator(0.25f, 1f, 0.5f, 1f)
        val EASE_STANDARD = PathInterpolator(0.2f, 0f, 0f, 1f)

        /** The Hivo icon set, 24×24 line paths (hivomax/ui/icons.js). */
        val ICONS = mapOf(
            "edit" to "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
            "reload" to "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
            "bolt" to "M13 2L4 14h7l-1 8 9-12h-7z",
            "moon" to "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
            "phone" to "M5 4h3.5l1.5 4.5-2 1.5a11 11 0 0 0 6 6l1.5-2 4.5 1.5V19a1.5 1.5 0 0 1-1.6 1.5A16.5 16.5 0 0 1 3.5 5.6 1.5 1.5 0 0 1 5 4z",
            "trash" to "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6",
            "info" to "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v6M12 7.5v.5",
            "mic" to "M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3",
        )
    }
}
