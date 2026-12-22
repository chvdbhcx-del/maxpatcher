package app.hivo.max

import android.app.Activity
import android.app.Dialog
import android.content.res.Configuration
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.text.method.PasswordTransformationMethod
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import androidx.core.content.res.ResourcesCompat
import androidx.core.graphics.toColorInt

/**
 * «Блокировка»: the password screen over the whole app (hivomax/ui/lock.html on Windows). [check] is called off the
 * main thread and answers as Lock.open; [opened] runs when the password was right.
 */
class LockScreen(
    private val activity: Activity,
    private val check: (String) -> String?,
    private val opened: () -> Unit,
) {
    private val dp = activity.resources.displayMetrics.density
    private val fg = activity.getColor(R.color.fg)
    private val fg2 = activity.getColor(R.color.fg2)
    private val accent = activity.getColor(R.color.accent)
    private val main = Handler(Looper.getMainLooper())
    private var busy = false
    private var waitUntil = 0L

    private val dialog = object : Dialog(activity, R.style.Theme_HivoMax_Lock) {
        // up to Android 12; later ones call the callback set in init
        @android.annotation.SuppressLint("GestureBackNavigation")
        @Deprecated("Deprecated in Java")
        override fun onBackPressed() = goBack()
    }
    private val input = EditText(activity)
    private val note = text("", 14f, fg2)
    private val button = text("Разблокировать", 16f, 0xffffffff.toInt(), bold = true)

    init {
        val column = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(px(24), px(32), px(24), px(24))
        }
        column.addView(ImageView(activity).apply {
            setImageDrawable(activity.packageManager.getApplicationIcon(activity.applicationInfo))
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        }, LinearLayout.LayoutParams(px(72), px(72)))
        column.addView(text("Hivo Max заблокирован", 21f, fg, bold = true).apply {
            gravity = Gravity.CENTER
            if (Build.VERSION.SDK_INT >= 28) isAccessibilityHeading = true
        }, wide(16))
        column.addView(text("Введите пароль, чтобы продолжить", 15f, fg2).apply { gravity = Gravity.CENTER }, wide(4))

        input.apply {
            hint = "Пароль"
            setHintTextColor(fg2)
            setTextColor(fg)
            textSize = 17f
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            typeface = ResourcesCompat.getFont(activity, R.font.nunito) ?: Typeface.DEFAULT
            filters = arrayOf(InputFilter.LengthFilter(128))
            imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            setPadding(px(16), 0, px(52), 0)
            background = field(false)
            setOnEditorActionListener { _, _, _ -> submit(); true }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) = Unit
                override fun afterTextChanged(s: Editable?) {
                    if (!busy && waitUntil == 0L && !s.isNullOrEmpty()) say("", false)
                }
            })
        }
        val box = FrameLayout(activity)
        box.addView(input, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(52)))
        box.addView(ImageView(activity).apply {
            val draw = {
                val hidden = input.transformationMethod is PasswordTransformationMethod
                setImageDrawable(Sheet.IconDrawable(if (hidden) "eye" else "eyeOff", fg2, dp))
                contentDescription = if (hidden) "Показать пароль" else "Скрыть пароль"
            }
            setPadding(px(12), px(12), px(12), px(12))
            isClickable = true
            setOnClickListener {
                val at = input.selectionEnd
                input.transformationMethod =
                    if (input.transformationMethod is PasswordTransformationMethod) null else PasswordTransformationMethod.getInstance()
                input.setSelection(at.coerceIn(0, input.length()))
                draw()
            }
            draw()
        }, FrameLayout.LayoutParams(px(48), px(48), Gravity.END or Gravity.CENTER_VERTICAL).apply { marginEnd = px(2) })
        column.addView(box, wide(24))

        note.apply {
            gravity = Gravity.CENTER
            minHeight = px(24)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        column.addView(note, wide(8))
        button.apply {
            gravity = Gravity.CENTER
            background = GradientDrawable().apply { cornerRadius = 12 * dp; setColor(activity.getColor(R.color.accent_fill)) }
            isClickable = true
            isFocusable = true
            setOnClickListener { submit() }
        }
        column.addView(button, wide(8).apply { height = px(52) })

        // in the middle of the screen, scrolling when the keyboard leaves little of it; not wider than a card
        val wrap = FrameLayout(activity)
        val width = minOf(activity.resources.displayMetrics.widthPixels, px(420))
        wrap.addView(column, FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
        val scroll = ScrollView(activity).apply {
            isFillViewport = true
            setBackgroundColor(activity.getColor(R.color.bg))
            addView(wrap, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            setOnApplyWindowInsetsListener { v, insets ->
                if (Build.VERSION.SDK_INT >= 30) {
                    val i = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout() or android.view.WindowInsets.Type.ime())
                    v.setPadding(i.left, i.top, i.right, i.bottom)
                } else {
                    @Suppress("DEPRECATION")
                    v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                }
                insets
            }
        }
        dialog.setContentView(scroll)
        dialog.setCancelable(false)
        if (Build.VERSION.SDK_INT >= 33) {
            dialog.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY) { goBack() }
        }
        dialog.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            @Suppress("DEPRECATION")
            setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE)
        }
    }

    /** The lock has nothing behind it to go back to: the app goes out of sight. */
    private fun goBack() {
        activity.moveTaskToBack(true)
    }

    val isShowing get() = dialog.isShowing

    fun show() {
        dialog.show()
        val night = (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        if (Build.VERSION.SDK_INT >= 30) {
            val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            dialog.window?.insetsController?.setSystemBarsAppearance(if (night) 0 else light, light)
        }
        input.requestFocus()
    }

    fun dismiss() {
        main.removeCallbacksAndMessages(null)
        if (dialog.isShowing) dialog.dismiss()
    }

    private fun submit() {
        val password = input.text.toString()
        if (busy || waitUntil > 0 || password.isEmpty()) return
        busy = true
        button.alpha = 0.6f
        say("Проверяем…", false)
        Thread {
            val error = check(password)
            main.post { answer(error) }
        }.start()
    }

    private fun answer(error: String?) {
        busy = false
        button.alpha = 1f
        if (error == null) {
            dismiss()
            opened()
            return
        }
        input.text.clear()
        val shift = 8 * dp
        input.animate().cancel()
        input.translationX = -shift
        input.animate().translationX(0f).setDuration(360).setInterpolator(android.view.animation.BounceInterpolator()).start()
        val wait = error.removePrefix("wait:").toLongOrNull()
        if (wait == null) return say(error, true)
        waitUntil = android.os.SystemClock.elapsedRealtime() + wait * 1000
        countDown()
    }

    private fun countDown() {
        val left = (waitUntil - android.os.SystemClock.elapsedRealtime() + 999) / 1000
        if (left <= 0) {
            waitUntil = 0
            button.alpha = 1f
            say("", false)
            return
        }
        button.alpha = 0.5f
        say(Lock.words("wait:$left"), true)
        main.postDelayed(::countDown, 500)
    }

    private fun say(s: String, bad: Boolean) {
        if (note.text.toString() != s) note.text = s
        note.setTextColor(if (bad) BAD.toColorInt() else fg2)
        input.background = field(bad)
    }

    private fun field(bad: Boolean) = GradientDrawable().apply {
        cornerRadius = 12 * dp
        setColor(activity.getColor(R.color.surface))
        setStroke((1.5f * dp).toInt(), if (bad) BAD.toColorInt() else accent)
    }

    private fun text(s: String, size: Float, color: Int, bold: Boolean = false) = TextView(activity).apply {
        text = s
        textSize = size
        setTextColor(color)
        if (bold) typeface = ResourcesCompat.getFont(context, R.font.nunito_semibold)
    }

    private fun wide(top: Int) = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(top) }
    private fun px(v: Int) = (v * dp).toInt()

    private companion object {
        const val BAD = "#E53935"
    }
}
