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
import android.widget.ScrollView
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
    private val accentFill = activity.getColor(R.color.accent_fill)
    private val accentText = activity.getColor(R.color.accent_text)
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
            val r = 24 * dp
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
        // a long list (many groups, a short screen) scrolls inside the sheet
        card.addView(ScrollView(activity).apply {
            overScrollMode = View.OVER_SCROLL_NEVER
            isVerticalScrollBarEnabled = false
            addView(content)
        })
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
        if (subtitle != null) texts.addView(label(subtitle, 14f, fg2))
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
        // the text ends 12dp before the switch, so a long line wraps instead of running into it
        if (on != null) row.addView(SwitchMark(activity, on, accent, fg2, dp),
            LinearLayout.LayoutParams((38 * dp).toInt(), (22 * dp).toInt()).apply { marginStart = (12 * dp).toInt() })
        content.addView(row)
        return this
    }

    /** An account to pick: its circle, name and a grey line; a check mark on the open one. The rows come in one after another. */
    fun account(name: String, color: String, note: String, current: Boolean, action: () -> Unit): Sheet {
        val row = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = (64 * dp).toInt()
            setPadding((20 * dp).toInt(), (8 * dp).toInt(), (20 * dp).toInt(), (8 * dp).toInt())
            background = ripple(null)
            isClickable = true
            contentDescription = listOf(name, note, if (current) "открыт сейчас" else "").filter { it.isNotEmpty() }.joinToString(", ")
            setOnClickListener { dismiss(action) }
        }
        row.addView(TextView(activity).apply {
            text = Rules.initials(name)
            setTextColor(0xffffffff.toInt())
            typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
            textSize = 14f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(color.toColorInt()) }
        }, LinearLayout.LayoutParams((40 * dp).toInt(), (40 * dp).toInt()).apply { marginEnd = (14 * dp).toInt() })
        val texts = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(label(name, 16f, fg, bold = true).apply { maxLines = 1 })
        if (note.isNotEmpty()) texts.addView(label(note, 14f, fg2).apply { maxLines = 1 })
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (current) row.addView(ImageView(activity).apply { setImageDrawable(IconDrawable("check", accent, dp)) },
            LinearLayout.LayoutParams((24 * dp).toInt(), (24 * dp).toInt()).apply { marginStart = (12 * dp).toInt() })
        content.addView(row)
        row.alpha = 0f
        row.translationY = 12 * dp
        row.animate().alpha(1f).translationY(0f).setStartDelay(60L + 40L * rows++.coerceAtMost(8)).setDuration(250).setInterpolator(EASE_SLIDE).start()
        return this
    }

    private var rows = 0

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
            val fill = when (kind) { "primary" -> accentFill; "danger" -> "#D32F2F".toColorInt(); else -> 0 }
            val tv = label(text, 16f, if (fill != 0) 0xffffffff.toInt() else accentText, bold = true).apply {
                gravity = Gravity.CENTER
                minHeight = (48 * dp).toInt()
                background = ripple(GradientDrawable().apply {
                    cornerRadius = 12 * dp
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
        private val path: Path = PathParser.createPathFromPathData(FAMILY[name] ?: ICONS[name] ?: ICONS.getValue("info"))
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            // the family shapes (FAMILY) are filled, the rest of the set is line
            style = if (name in FAMILY) Paint.Style.FILL else Paint.Style.STROKE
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
        val EASE_STANDARD = PathInterpolator(0.22f, 1f, 0.36f, 1f)

        /** The Hivo family shapes (hivomax/ui/family-icons.js, Material Symbols, Apache-2.0), filled 24×24: the same
         *  «Входящие», «Рассылка», «Автоответы», «Автоповтор», «Добавить», «Настройки» as on the desktop rail. */
        val FAMILY = mapOf(
            "fam.lock" to "M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z",
            "fam.inbox" to "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z",
            "fam.chats" to "M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z",
            "fam.broadcast" to "M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24 1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4zm11.5 3c0-1.33-.58-2.53-1.5-3.35v6.69c.92-.81 1.5-2.01 1.5-3.34z",
            "fam.autoreply" to "M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3zM7.5 11.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5S9.83 13 9 13s-1.5-.67-1.5-1.5zM16 17H8v-2h8v2zm-1-4c-.83 0-1.5-.67-1.5-1.5S14.17 10 15 10s1.5.67 1.5 1.5S15.83 13 15 13z",
            "fam.repeat" to "M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z",
            "fam.folder" to "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z",
            "fam.plus" to "M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z",
            "fam.settings" to "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z",
        )

        /** The Hivo icon set, 24×24 line paths (hivomax/ui/icons.js). */
        val ICONS = mapOf(
            "eye" to "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
            "eyeOff" to "M4 4l16 16M9.9 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.6M6.2 7.6A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9M10 10a3 3 0 0 0 4 4",
            "check" to "M5 12.5l4.5 4.5L19 7",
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
