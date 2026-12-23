package app.hivo.max

import android.app.Activity
import android.app.Dialog
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout

/**
 * The capsule in a window of its own over the screen, so that what lies under it can be copied from the app's
 * window (PixelCopy, the Max page included) without the capsule itself and blurred into frosted glass, as on
 * the sites and in Hivogram. Touches off the capsule go on to the page.
 *
 * A window that never takes the focus lies over the keyboard too (FLAG_NOT_FOCUSABLE), and even with nothing drawn
 * it takes the taps on the keys under it. So it must not stay on the screen without the capsule: [hide].
 */
class DockWindow(private val activity: Activity, val dock: Dock) {
    private val dp = activity.resources.displayMetrics.density
    private val shadow = (20 * dp).toInt()
    private var passing = false
    private val box = object : FrameLayout(activity) {
        override fun dispatchTouchEvent(e: MotionEvent): Boolean {
            if (e.actionMasked == MotionEvent.ACTION_DOWN) {
                val r = Rect()
                dock.getHitRect(r)
                passing = !(dock.isShown && dock.alpha > 0.5f && r.contains(e.x.toInt(), e.y.toInt()))
            }
            if (!passing) return super.dispatchTouchEvent(e)
            // off the capsule: on to the page under this window
            val me = IntArray(2)
            val it = IntArray(2)
            getLocationOnScreen(me)
            activity.window.decorView.getLocationOnScreen(it)
            val ev = MotionEvent.obtain(e)
            ev.offsetLocation((me[0] - it[0]).toFloat(), (me[1] - it[1]).toFloat())
            activity.window.decorView.dispatchTouchEvent(ev)
            ev.recycle()
            return true
        }
    }
    private val dialog = Dialog(activity, R.style.Theme_HivoMax_Sheet)
    private val main = Handler(Looper.getMainLooper())
    private var copying = false
    private var shot: Bitmap? = null
    private var gap = (MainActivity.DOCK_GAP * dp).toInt()
    private var navBar = 0
    private var keyboard = 0
    private var away = false
    /** The window is there, hidden or not (Dialog.isShowing says no for a hidden one). */
    private var made = false

    init {
        box.clipChildren = false
        box.addView(dock, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (MainActivity.DOCK_H * dp).toInt(), Gravity.BOTTOM).apply {
            setMargins((12 * dp).toInt(), shadow, (12 * dp).toInt(), gap)
        })
        dialog.setContentView(box)
        dialog.setCancelable(false)
        dialog.setCanceledOnTouchOutside(false)
        dialog.window?.apply {
            setBackgroundDrawableResource(android.R.color.transparent)
            clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
            addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
            setGravity(Gravity.BOTTOM)
            if (Build.VERSION.SDK_INT >= 30) attributes = attributes.apply { fitInsetsTypes = 0 }
            setWindowAnimations(0)
        }
        layout()
    }

    /**
     * Over the system bar ([navBar] px, Android 11+ draws behind it) with [gapPx] between; over the keyboard when the
     * capsule stays while typing ([keyboard] px from the bottom of the screen, 0 without it).
     */
    fun place(navBar: Int, gapPx: Int, keyboard: Int) {
        if (navBar == this.navBar && gapPx == gap && keyboard == this.keyboard) return
        this.navBar = navBar
        this.keyboard = keyboard
        gap = gapPx
        (dock.layoutParams as FrameLayout.LayoutParams).bottomMargin = gapPx
        dock.requestLayout()
        layout()
    }

    private fun layout() {
        dialog.window?.apply {
            setLayout(ViewGroup.LayoutParams.MATCH_PARENT, shadow + (MainActivity.DOCK_H * dp).toInt() + gap)
            val bottom = maxOf(navBar, keyboard)
            attributes = attributes.apply { y = if (Build.VERSION.SDK_INT >= 30) bottom else bottom - navBar }
        }
    }

    fun show() {
        if (!made && !activity.isFinishing && !activity.isDestroyed) try { dialog.show(); made = true } catch (_: Exception) {}
        if (made && away) dialog.hide()
    }

    /** The capsule rides away and its window goes with it (see the class), or both come back. */
    fun hide(away: Boolean) {
        if (away == this.away) return
        this.away = away
        // show() of a dialog that is already there only makes it visible: its place among the windows stays
        if (!away && made) dialog.show()
        dock.hide(away) { if (made) dialog.hide() }
        if (!away) refreshSoon()
    }

    fun dismiss() {
        main.removeCallbacks(refresh)
        if (made) try { dialog.dismiss() } catch (_: Exception) {}
        made = false
    }

    /**
     * Copies what lies under the capsule again after the screen was drawn, at most every 60 ms (as Space). Nothing
     * runs while the screen stands still.
     */
    private var live = false
    private var queued = false
    private val refresh = Runnable {
        queued = false
        copy()
    }
    private val drew = android.view.ViewTreeObserver.OnDrawListener { refreshSoon() }

    /** The glass is made anew in a moment (the screen was drawn, the capsule comes back). */
    fun refreshSoon() {
        if (!live || queued) return
        queued = true
        main.postDelayed(refresh, 60)
    }

    fun live(on: Boolean) {
        main.removeCallbacks(refresh)
        queued = false
        live = on
        val vto = activity.window.decorView.viewTreeObserver
        if (vto.isAlive) vto.removeOnDrawListener(drew)
        if (on) {
            if (vto.isAlive) vto.addOnDrawListener(drew)
            refreshSoon()
        }
    }

    private fun copy() {
        if (copying) { refreshSoon(); return }
        if (!dialog.isShowing || dock.isHidden || dock.width == 0) return
        val at = IntArray(2)
        val win = IntArray(2)
        dock.getLocationOnScreen(at)
        activity.window.decorView.getLocationOnScreen(win)
        val r = Rect(at[0] - win[0], at[1] - win[1], at[0] - win[0] + dock.width, at[1] - win[1] + dock.height)
        val dv = activity.window.decorView
        if (r.left < 0 || r.top < 0 || r.right > dv.width || r.bottom > dv.height) return
        val b = shot?.takeIf { it.width == r.width() && it.height == r.height() }
            ?: Bitmap.createBitmap(r.width(), r.height(), Bitmap.Config.ARGB_8888).also { shot = it }
        copying = true
        try {
            PixelCopy.request(activity.window, r, b, { res ->
                copying = false
                if (res == PixelCopy.SUCCESS && !activity.isDestroyed) dock.backdrop = FeatureMenu.frosted(activity, b, 32f)
            }, main)
        } catch (_: Exception) {
            copying = false
        }
    }
}
