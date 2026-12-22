package app.hivo.max

import android.annotation.SuppressLint
import androidx.core.content.res.ResourcesCompat
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.PathParser
import androidx.core.graphics.withTranslation

/**
 * The slim «Автоответы» bar above the open account's page while Max shows a chat the bot works in: whether the
 * bot answers there or keeps quiet (and why), and «Пауза» / «Вернуть боту». The strip's surface colour, a
 * hairline under it, no outlines or coloured edges.
 */
@SuppressLint("ViewConstructor")
class AiBar(context: Context, private val onAction: (AiEngine.Bar) -> Unit) : LinearLayout(context) {
    private val dp = resources.displayMetrics.density
    private val fg = context.getColor(R.color.fg)
    private val fg2 = context.getColor(R.color.fg2)
    private val sep = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = context.getColor(R.color.sep) }
    private val title = TextView(context)
    private val sub = TextView(context)
    private val button = TextView(context)
    private var state: AiEngine.Bar? = null

    private val icon = object : View(context) {
        private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
            color = fg2
        }

        override fun onDraw(canvas: Canvas) {
            val s = width / 24f
            canvas.withTranslation(0f, (height - width) / 2f) {
                scale(s, s)
                drawPath(BOT, p)
            }
        }
    }

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setWillNotDraw(false)
        setBackgroundColor(context.getColor(R.color.surface))
        setPadding((14 * dp).toInt(), 0, (6 * dp).toInt(), 0)
        addView(icon, LayoutParams((20 * dp).toInt(), (20 * dp).toInt()).apply { marginEnd = (10 * dp).toInt() })
        val texts = LinearLayout(context).apply { orientation = VERTICAL }
        title.textSize = 14f
        title.setTextColor(fg)
        title.typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
        sub.textSize = 12f
        sub.setTextColor(fg2)
        for (t in listOf(title, sub)) {
            t.maxLines = 1
            t.ellipsize = TextUtils.TruncateAt.END
            texts.addView(t)
        }
        addView(texts, LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
        button.textSize = 14f
        button.setTextColor(context.getColor(R.color.accent_text))
        button.typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
        button.gravity = Gravity.CENTER
        button.setPadding((10 * dp).toInt(), 0, (10 * dp).toInt(), 0)
        button.minWidth = (48 * dp).toInt()
        val tv = android.util.TypedValue()
        context.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, tv, true)
        button.background = context.getDrawable(tv.resourceId)
        button.setOnClickListener { state?.let(onAction) }
        addView(button, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.MATCH_PARENT))
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        canvas.drawRect(0f, height - dp.coerceAtLeast(1f), width.toFloat(), height.toFloat(), sep)
    }

    /** Shows `b`, or hides the bar for null. */
    fun render(b: AiEngine.Bar?) {
        state = b
        // the bar fades in and out (family motion: fade); the system's «remove animations» makes it instant
        if (b == null) {
            if (visibility == VISIBLE) {
                animate().cancel()
                animate().alpha(0f).setDuration(150).setInterpolator(Sheet.EASE_STANDARD)
                    .withEndAction { if (state == null) visibility = GONE }.start()
            }
            return
        }
        if (visibility != VISIBLE || alpha < 1f) {
            if (visibility != VISIBLE) alpha = 0f
            visibility = VISIBLE
            animate().cancel()
            animate().alpha(1f).setDuration(200).setInterpolator(Sheet.EASE_STANDARD).start()
        }
        val dot = SpannableStringBuilder("● ").apply {
            setSpan(ForegroundColorSpan(if (b.quiet) 0xFF9AA0A6.toInt() else 0xFF22B07D.toInt()), 0, 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            append(b.title)
        }
        title.text = dot
        sub.text = b.sub
        button.text = b.action
        button.visibility = if (b.action.isEmpty()) GONE else VISIBLE
        button.contentDescription = "${b.action}: ${b.title}"
    }

    companion object {
        private val BOT = PathParser.createPathFromPathData(
            "M8 8h8a3.5 3.5 0 0 1 3.5 3.5v4A3.5 3.5 0 0 1 16 19H8a3.5 3.5 0 0 1-3.5-3.5v-4A3.5 3.5 0 0 1 8 8z" +
                "M12 4.5V8M9.5 12.5v1M14.5 12.5v1M2.5 13v2M21.5 13v2",
        )
    }
}
