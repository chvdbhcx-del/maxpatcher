package app.hivo.max

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import androidx.core.content.edit
import androidx.core.view.isVisible
import androidx.core.net.toUri

/** The one screen: the open account's Max page above the account strip; settings slide over the page. */
class MainActivity : Activity(), AccountBar.Listener {
    private lateinit var hub: Hub
    private lateinit var root: FrameLayout
    private lateinit var column: LinearLayout
    private lateinit var content: FrameLayout
    private lateinit var bar: AccountBar
    private lateinit var dock: Dock
    private lateinit var fade: View
    private lateinit var dockWin: DockWindow
    private var fmenu: FeatureMenu? = null
    private var lockScreen: LockScreen? = null
    private var keyboardUp = false
    /** A chat, or a window of the page's own, needs the bottom of the page. */
    private var pageBusy = false
    /** One screen of the page (a chat, «Новый контакт») is open instead of its list: no strip of accounts over it. */
    private var pageInner = false
    private var stripAway = false
    /** The page shows its sign-in, with a button at the very bottom. */
    private var signIn = false
    private lateinit var aiBar: AiBar
    private lateinit var hint: TextView
    private var panel: SettingsPanel? = null
    private var fullscreen: View? = null
    private var fullscreenCb: WebChromeClient.CustomViewCallback? = null
    private var fileCb: ValueCallback<Array<Uri>>? = null
    private val permissionCbs = HashMap<Int, () -> Unit>()
    private var nextCode = 100
    private var hintFor: Pair<String, String>? = null
    private val onChange = { render() }
    private var uiNight = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        hub = (application as HivoApp).hub
        uiNight = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val dp = resources.displayMetrics.density

        root = FrameLayout(this)
        root.setBackgroundColor(getColor(R.color.bg))
        column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        content = FrameLayout(this)
        bar = AccountBar(this, this)
        aiBar = AiBar(this) { b -> hub.ai.barAction(b) }
        aiBar.visibility = View.GONE
        // as on the iPhone sites: the accounts on top, the page under them, a floating glass capsule over its bottom
        column.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (60 * dp).toInt()))
        column.addView(aiBar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (44 * dp).toInt()))
        column.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        // the page fades out towards the system bar under the capsule instead of a hard edge
        fade = View(this).apply { background = fadeDrawable(this@MainActivity); isClickable = false }
        root.addView(fade, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (FADE_H * dp).toInt(), Gravity.BOTTOM))
        dock = Dock(this) { key, d -> onDock(key, d) }
        // in a window of its own: what lies under it is copied from this one and frosted (DockWindow)
        dockWin = DockWindow(this, dock)
        root.post { dockWin.show() }

        hint = TextView(this).apply {
            setBackgroundResource(R.drawable.hint_bg)
            setTextColor(getColor(android.R.color.white))
            textSize = 14f
            setPadding((16 * dp).toInt(), (12 * dp).toInt(), (16 * dp).toInt(), (12 * dp).toInt())
            visibility = View.GONE
            setOnClickListener { onHintClick() }
        }
        content.addView(hint, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP).apply {
            setMargins((12 * dp).toInt(), (8 * dp).toInt(), (12 * dp).toInt(), 0)
        })
        hint.elevation = 8 * dp

        setContentView(root)
        applyInsets()
        systemBarsLook()

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { back() }
        }

        hub.attach(this)
        hub.onChange(onChange)
        intent?.let(::handleIntent)
        hub.reconcile()
        render()
        // first start: the welcome screen (in the settings page), as on the desktop, not an account made without asking
        if (hub.store.accounts.isEmpty()) openSettings()
        askNotificationsOnce()
    }

    override fun onDestroy() {
        hub.offChange(onChange)
        dockWin.dismiss()
        fmenu?.dismiss(null)
        lockScreen?.dismiss()
        panel?.destroy()
        hub.panelOpen = false
        // the pages live on in the hub (and keep receiving messages); only this screen goes away
        hub.pages.values.forEach { p -> p.web?.let { (it.parent as? ViewGroup)?.removeView(it) } }
        hub.detach(this)
        super.onDestroy()
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        hub.touchedAt = android.os.SystemClock.elapsedRealtime()
    }

    override fun onStart() {
        super.onStart()
        hub.lock.screen(true)
        syncLock()
        KeepAliveService.sync(this, hub)
    }

    override fun onStop() {
        hub.lock.screen(false)
        hub.setVisible(false)
        super.onStop()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(i: Intent) {
        i.getStringExtra(EXTRA_ACCOUNT)?.let { id ->
            if (hub.store.account(id) != null) {
                closeSettings()
                hub.select(id)
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // day/night switch: the strip is drawn with theme colours, rebuild this screen (the pages stay loaded)
        val night = newConfig.uiMode and Configuration.UI_MODE_NIGHT_MASK
        if (night != uiNight) recreate()
    }

    private fun applyInsets() {
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                val keyboard = ime.bottom > bars.bottom
                v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
                keyboardUp = keyboard
                gap(bars.bottom, ime.bottom)
                syncDock()
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
                @Suppress("DEPRECATION")
                keyboardUp = insets.systemWindowInsetBottom > insets.stableInsetBottom
                @Suppress("DEPRECATION")
                gap(insets.stableInsetBottom, insets.systemWindowInsetBottom)
                syncDock()
            }
            if (Build.VERSION.SDK_INT >= 30) WindowInsets.CONSUMED else @Suppress("DEPRECATION") insets.consumeSystemWindowInsets()
        }
        // Android 15+ draws edge to edge anyway; earlier versions are asked to
        @Suppress("DEPRECATION")
        if (Build.VERSION.SDK_INT in 30..34) window.setDecorFitsSystemWindows(false)
    }

    private fun systemBarsLook() {
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        if (Build.VERSION.SDK_INT >= 30) {
            val light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (night) 0 else light, light)
        }
    }

    // ---- «Блокировка» --------------------------------------------------------------------------------------

    /** Shows or takes away the password screen. While it is there nothing of the app is drawn under it, and new
     *  messages count as not seen. */
    private fun syncLock() {
        val locked = hub.lock.locked
        hub.setVisible(!locked)
        root.visibility = if (locked) View.INVISIBLE else View.VISIBLE
        syncDock()
        if (!locked) {
            lockScreen?.dismiss()
            lockScreen = null
        } else if (lockScreen == null) {
            fmenu?.dismiss(null)
            val screen = LockScreen(this, hub.lock::open) {
                lockScreen = null
                syncLock()
            }
            lockScreen = screen
            // after the capsule's window (onCreate posts it), so that this one is on top
            root.post { if (lockScreen === screen && !isDestroyed) screen.show() }
        }
        lockChanged()
    }

    fun lockNow() {
        hub.lock.lockNow()
        syncLock()
    }

    /** With a password set, the list of recent apps does not show what was on the screen. */
    fun lockChanged() {
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(!hub.lock.on)
    }

    // ---- pages -------------------------------------------------------------------------------------------

    /** The account whose page was shown last: the next one slides in from its side. */
    private var lastShownPage: String? = null

    /** Puts every loaded page into this screen; only the open one is visible. */
    fun showPages() {
        val active = hub.store.active
        for (p in hub.pages.values) {
            val w = p.web ?: continue
            if (w.parent !== content) {
                (w.parent as? ViewGroup)?.removeView(w)
                content.addView(w, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
            // the open account's page stays under the settings panel, so closing the panel reveals it
            val show = p.account.id == active
            val was = w.isVisible
            // a page «Автоответы» works in keeps its size (laid out, not drawn): the page script measures Max's layout
            val hidden = if (hub.moduleWantsAwake(p.account.id)) View.INVISIBLE else View.GONE
            w.visibility = if (show) View.VISIBLE else hidden
            if (show && !was) {
                // switching accounts: the page slides in from the side of its account on the strip (the family
                // `slide` preset: 48 dp, 300 ms) and fades in
                val ids = hub.store.accounts.map { it.id }
                val from = ids.indexOf(lastShownPage)
                val to = ids.indexOf(p.account.id)
                val dir = if (from < 0 || to < 0 || from == to) 0 else if (to > from) 1 else -1
                w.animate().cancel()
                w.alpha = 0f
                w.translationX = dir * 48 * resources.displayMetrics.density
                w.animate().alpha(1f).translationX(0f).setDuration(if (dir == 0) 200 else 300)
                    .setInterpolator(Sheet.EASE_SLIDE).start()
            }
            if (show) lastShownPage = p.account.id
            if (show && !hub.panelOpen && !w.hasFocus() && fullscreen == null) w.requestFocus()
        }
        hintFor?.let { (id, _) -> if (id != active) hideHint() }
    }

    private fun render() {
        if (isDestroyed) return
        bar.render(hub.tiles(), hub.panelOpen, hub.update != null, hub.modulesMark(), hub.panelOpen && hub.panelModule.isNotEmpty())
        val groups = hub.store.groups
        bar.renderGroups(groups.list.isNotEmpty(), groups.shown, hub.store.accounts.any { it.unread > 0 && !groups.shows(it.id) })
        val sel = when {
            fmenu?.isShowing == true || (hub.panelOpen && hub.panelModule.isNotEmpty()) -> "features"
            hub.panelOpen -> "settings"
            else -> "chats"
        }
        dock.render(sel, hub.repeat.summary().second, hub.update != null)
        syncDock()
        aiBar.render(if (hub.panelOpen || fullscreen != null) null else hub.ai.bar(hub.store.active))
        showPages()
        panel?.push()
    }

    // ---- account strip -----------------------------------------------------------------------------------

    override fun onOpen(id: String) {
        if (id == hub.store.active && !hub.panelOpen && hub.pages[id]?.asleep == false) {
            // a second tap on the open account scrolls Max to the top of its chat list
            hub.pages[id]?.web?.evaluateJavascript("window.scrollTo({top:0,behavior:'smooth'})", null)
            return
        }
        closeSettings()
        hub.select(id)
    }

    override fun onAdd() {
        closeSettings()
        hub.add()
    }

    /** «Группы»: which accounts the strip, «Входящие» and «Все чаты» show. */
    override fun onGroups() {
        val g = hub.store.groups
        val sheet = Sheet(this).header("Группы", null, "Остаются только аккаунты выбранной группы, остальные продолжают работать")
            .item(if (g.shown == null) "check" else "fam.folder", "Все аккаунты") { hub.showGroup("") }
        for (x in g.list) sheet.item(if (x.id == g.current) "check" else "fam.folder", x.name) { hub.showGroup(x.id) }
        sheet.divider().item("fam.settings", "Настроить группы") { openSettings("groupsCard") }.show()
    }

    /** «Группа» of one account. */
    private fun pickGroup(a: Account) {
        val own = hub.store.groups.of(a.id)
        val sheet = Sheet(this).header(a.name, a.color, "В какой группе этот аккаунт")
            .item(if (own == null) "check" else "fam.folder", "Без группы") { hub.putInGroup(a.id, "") }
        for (x in hub.store.groups.list) sheet.item(if (x === own) "check" else "fam.folder", x.name) { hub.putInGroup(a.id, x.id) }
        sheet.divider().item("fam.settings", "Настроить группы") { openSettings("groupsCard") }.show()
    }

    override fun onSettings() {
        // from the «Автоответы» page the gear goes to the settings
        if (hub.panelOpen && hub.panelModule.isEmpty()) closeSettings() else openSettings()
    }

    /** «Модули»: what each one does now, tap opens its page. */
    override fun onModules() {
        val ai = when (hub.ai.mark()) {
            "on" -> "включены"
            "paused" -> "на паузе"
            else -> "выключены"
        }
        val (rpOn, rpWaiting) = hub.repeat.summary()
        val rp = when {
            !rpOn -> "выключен"
            rpWaiting > 0 -> "ждут повтора: $rpWaiting"
            else -> "включён"
        }
        Sheet(this).header("Модули", null, "Работают для выбранных аккаунтов, пока Hivo Max на связи")
            .item("fam.inbox", "Входящие · все аккаунты") { openSettings("in") }
            .item("fam.chats", "Все чаты · все аккаунты") { openSettings("all") }
            .item("fam.broadcast", "Рассылка · ${if (hub.broadcast.live) "идёт" else "не идёт"}") { openSettings("bc") }
            .item("fam.autoreply", "Автоответы · $ai") { openSettings("ai") }
            .item("fam.repeat", "Автоповтор · $rp") { openSettings("rp") }
            .show()
    }

    // ---- floating capsule -------------------------------------------------------------------------------

    /** Space under the capsule: the system bar's own height is already padding, then 6dp (14dp with no bar). */
    private fun gap(navBar: Int, keyboard: Int) {
        val dp = resources.displayMetrics.density
        val want = if (navBar > 0) (6 * dp).toInt() else (DOCK_GAP * dp).toInt()
        // a capsule that stays while typing sits on the keyboard, not over its keys
        dockWin.place(navBar, want, if (keyboardUp && !hub.store.settings.hideBarOnKeyboard) keyboard else 0)
    }

    /** The capsule rides away while the keyboard is up, or a chat or a window of the page is open (their own box and
     *  buttons are at the bottom). The sign-in stays above it, so that the settings (the proxy) are at hand there. */
    private fun syncDock() {
        if (!::dock.isInitialized) return
        val away = hub.lock.locked || fullscreen != null || (keyboardUp && hub.store.settings.hideBarOnKeyboard) || (pageBusy && !hub.panelOpen)
        dockWin.hide(away)
        syncStrip(pageInner && !hub.panelOpen)
        liftPage(signIn && !away)
        fade.animate().cancel()
        fade.animate().alpha(if (away) 0f else 1f).setDuration(if (away) 180 else 320).start()
    }

    /**
     * The strip of accounts folds up over an open chat and comes back with the list. The page under it is resized once
     * (at the start when the strip leaves, at the end when it returns) and only moved in between, so nothing jerks.
     */
    private fun syncStrip(away: Boolean) {
        if (away == stripAway) return
        stripAway = away
        val h = bar.layoutParams.height
        column.animate().cancel()
        bar.animate().cancel()
        if (bar.visibility != View.VISIBLE) {
            bar.visibility = View.VISIBLE
            column.translationY = -h.toFloat()
        }
        columnRoom(h)
        column.animate().translationY(if (away) -h.toFloat() else 0f).setDuration(if (away) 240 else 300)
            .setInterpolator(if (away) Sheet.EASE_STANDARD else Sheet.EASE_SLIDE)
            .withEndAction {
                // the same picture without the shift: the strip takes no room, the page has its real height
                bar.visibility = if (away) View.GONE else View.VISIBLE
                columnRoom(0)
                column.translationY = 0f
            }.start()
        bar.animate().alpha(if (away) 0f else 1f).setDuration(if (away) 200 else 300).start()
    }

    /** The column goes on by [px] below the screen: what comes up when it is moved by the height of the strip. */
    private fun columnRoom(px: Int) {
        val lp = column.layoutParams as FrameLayout.LayoutParams
        if (lp.bottomMargin == -px) return
        lp.bottomMargin = -px
        column.layoutParams = lp
    }

    /** The open page ends above the capsule ([up]) or goes on under it. */
    private fun liftPage(up: Boolean) {
        for ((id, p) in hub.pages) {
            val w = p.web ?: continue
            val lp = w.layoutParams as? FrameLayout.LayoutParams ?: continue
            val want = if (up && id == hub.store.active) (DOCK_SPACE * resources.displayMetrics.density).toInt() else 0
            if (lp.bottomMargin != want) { lp.bottomMargin = want; w.requestLayout() }
        }
    }

    /** What does the page show at its bottom now? The capsule gives the place to a chat or a window ([PAGE_STATE_JS]). */
    private fun checkPage() {
        if (isDestroyed) return
        val w = hub.store.active?.let { hub.pages[it]?.web }
        if (w != null && !hub.panelOpen && w.isVisible) {
            w.evaluateJavascript(PAGE_STATE_JS) { v ->
                if (!isDestroyed) pageState(v == "\"busy\"" || v == "\"inner\"", v == "\"signin\"", v == "\"inner\"")
            }
        } else if (!hub.panelOpen) pageState(busy = false, signIn = false, inner = false)
        else pageState(busy = false, signIn = signIn, inner = false)
    }

    private fun pageState(busy: Boolean, signIn: Boolean, inner: Boolean) {
        if (busy == pageBusy && signIn == this.signIn && inner == pageInner) return
        pageBusy = busy
        pageInner = inner
        this.signIn = signIn
        syncDock()
    }

    private val pageWatch = object : Runnable {
        override fun run() {
            if (isDestroyed) return
            checkPage()
            root.postDelayed(this, 1000)
        }
    }

    private val pageCheck = Runnable { checkPage() }

    /** A tap may open or close a chat or a window: looked at right after it, not at the next tick of [pageWatch]. */
    override fun dispatchTouchEvent(ev: android.view.MotionEvent): Boolean {
        val used = super.dispatchTouchEvent(ev)
        if (ev.actionMasked == android.view.MotionEvent.ACTION_UP) checkPageSoon()
        return used
    }

    private fun checkPageSoon() {
        root.removeCallbacks(pageCheck)
        for (ms in PAGE_CHECKS_MS) root.postDelayed(pageCheck, ms)
    }

    override fun onResume() {
        super.onResume()
        if (Build.VERSION.SDK_INT < 33) window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        root.removeCallbacks(pageWatch)
        root.post(pageWatch)
        dockWin.live(true)
    }

    override fun onPause() {
        // before Android 13 only a secure window stays out of the recent apps' pictures; on the screen it is an
        // ordinary one again, so the user's own screenshots work
        if (Build.VERSION.SDK_INT < 33 && hub.lock.on) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        root.removeCallbacks(pageWatch)
        root.removeCallbacks(pageCheck)
        dockWin.live(false)
        super.onPause()
    }

    private fun onDock(key: String, d: Dock) {
        when (key) {
            "chats" -> {
                fmenu?.dismiss(null)
                if (hub.panelOpen && hub.store.accounts.isNotEmpty()) closeSettings()
                // from Max's own settings («Профиль в Max») back to the chats
                hub.store.active?.let { id -> hub.pages[id]?.web?.evaluateJavascript("window.__hvDom&&__hvDom.tab('chats')", null) }
                hub.store.active?.let { id -> hub.pages[id]?.web?.evaluateJavascript("window.scrollTo({top:0,behavior:'smooth'})", null) }
            }
            "settings" -> { fmenu?.dismiss(null); onSettings() }
            "features" -> {
                val open = fmenu
                if (open != null && open.isShowing) { open.dismiss(null); return }
                val m = FeatureMenu(this)
                fmenu = m
                m.show(d, featureItems()) { if (fmenu === m) fmenu = null; render() }
                render()
            }
        }
    }

    /** The menu of «Функции», as on the sites: Входящие, Все чаты, Рассылка, Автоответы, Автоповтор. */
    private fun featureItems(): List<FeatureMenu.Item> {
        val unread = hub.store.accounts.filter { hub.store.groups.shows(it.id) }.sumOf { it.unread }
        val ai = when (hub.ai.mark()) {
            "on" -> "включено"
            "paused" -> "на паузе"
            else -> "выключено"
        }
        val (rpOn, rpWaiting) = hub.repeat.summary()
        return listOf(
            FeatureMenu.Item("fam.inbox", "Входящие", if (unread > 0) "новых: $unread" else "новых нет", unread) { openSettings("in") },
            FeatureMenu.Item("fam.chats", "Все чаты", "все аккаунты в одном списке", 0) { openSettings("all") },
            FeatureMenu.Item("fam.broadcast", "Рассылка", if (hub.broadcast.live) "идёт" else "одно сообщение многим", 0) { openSettings("bc") },
            FeatureMenu.Item("fam.autoreply", "Автоответы", ai, 0) { openSettings("ai") },
            FeatureMenu.Item("fam.repeat", "Автоповтор", when {
                !rpOn -> "выключено"
                rpWaiting > 0 -> "ждут повтора: $rpWaiting"
                else -> "включено"
            }, rpWaiting) { openSettings("rp") },
        ) + if (hub.lock.on) listOf(FeatureMenu.Item("fam.lock", "Заблокировать", "вход по паролю", 0) { lockNow() }) else emptyList()
    }

    /** «Профиль в Max»: with several accounts the sheet asks whose, the only one opens at once. */
    fun pickMaxProfile() {
        val list = hub.store.accounts
        list.singleOrNull()?.let { return openMaxSettings(it.id) }
        if (list.isEmpty()) return
        val sheet = Sheet(this).header("Профиль в Max", null, "Чей профиль открыть")
        for (a in list) {
            val note = if (a.maxName.isNotEmpty()) "В Max: ${a.maxName}" else if (a.phone.isNotEmpty()) "+${a.phone}" else ""
            sheet.account(a.name, a.color, note, a.id == hub.store.active) { openMaxSettings(a.id) }
        }
        sheet.show()
    }

    /** Max's own settings of one account: the capsule lies over the bar that opens them. A sleeping page loads first. */
    private fun openMaxSettings(id: String) {
        if (isDestroyed || hub.store.account(id) == null) return
        closeSettings()
        if (hub.store.active != id) hub.select(id)
        val say = { text: String -> android.widget.Toast.makeText(this, text, android.widget.Toast.LENGTH_LONG).show() }
        var last = ""
        var same = 0
        var left = PROFILE_TRIES
        fun again() {
            // the user went elsewhere meanwhile: nothing is opened behind their back
            if (isDestroyed || hub.panelOpen || hub.store.active != id) return
            if (left-- <= 0) return say("Max не успел загрузиться. Попробуйте ещё раз")
            val next = Runnable { again() }
            val web = hub.pages[id]?.web
            if (web == null) {
                window.decorView.postDelayed(next, PROFILE_STEP_MS)
                return
            }
            web.evaluateJavascript(PROFILE_JS) { v ->
                same = if (v == last) same + 1 else 1
                last = v.orEmpty()
                when {
                    isDestroyed || v == "\"ok\"" -> Unit
                    // a page still being drawn can look like either for a moment
                    v == "\"out\"" && same >= 3 -> say("Сначала войдите в Max в этом аккаунте")
                    v == "\"chat\"" && same >= 3 -> say("Выйдите из открытого чата и попробуйте ещё раз")
                    else -> window.decorView.postDelayed(next, PROFILE_STEP_MS)
                }
            }
        }
        again()
    }

    override fun onMove(id: String, target: String) = hub.move(id, hub.store.accounts.indexOfFirst { it.id == target })

    override fun onMenu(id: String, anchor: View) {
        val a = hub.store.account(id) ?: return
        val p = hub.pages[id]
        val status = when {
            id == hub.store.active -> "Открыт"
            p == null || p.asleep -> "Спит"
            else -> "Загружен"
        } + (if (a.unread > 0) " · ${Hub.unreadText(a.unread)}" else "") + if (a.maxName.isEmpty()) "" else "\nВ Max: ${a.maxName}"
        val sheet = Sheet(this).header(a.name, a.color, status)
            .item("edit", "Переименовать") { rename(a) }
            .item("reload", "Перезагрузить") { hub.reload(id) }
        if (hub.store.settings.sleep) {
            sheet.item("bolt", "Не усыплять", on = a.keepAwake) {
                hub.update(id, org.json.JSONObject().put("keep_awake", !a.keepAwake))
            }
            if (id != hub.store.active && p != null && !p.asleep) sheet.item("moon", "Усыпить сейчас") { hub.sleepNow(id) }
        }
        sheet.item("inbox", "Только личные сообщения", on = a.personalOnly) {
            hub.update(id, org.json.JSONObject().put("personal_only", !a.personalOnly))
        }
        sheet.item("fam.folder", hub.store.groups.of(id)?.let { "Группа · ${it.name}" } ?: "Группа") { pickGroup(a) }
        sheet.item("phone", "Звонки и микрофон") { openSettings("calls") }
            .divider()
            .item("trash", "Удалить аккаунт", isDanger = true) { confirmRemove(a) }
            .show()
    }

    private fun rename(a: Account) {
        Sheet(this).header("Имя аккаунта", null, "Подпись видна только вам. Собеседники видят имя из профиля Max" + if (a.maxName.isEmpty()) "" else ": ${a.maxName}")
            .field(a.name, 40) { name -> hub.update(a.id, org.json.JSONObject().put("name", name)) }
            .buttons(Triple("Сохранить", "primary") {}, Triple("Отмена", "ghost") {})
            .show()
    }

    fun confirmRemove(a: Account) {
        Sheet(this).header("Удалить «${a.name}»?", a.color, null, avatarOf = a.name)
            .message("Вход в Max на этом телефоне для него будет удалён (куки и данные профиля). Сам аккаунт Max не удаляется.")
            .buttons(Triple("Удалить", "danger") { hub.remove(a.id) }, Triple("Отмена", "ghost") {})
            .show()
    }

    // ---- settings ----------------------------------------------------------------------------------------

    fun openSettings(section: String? = null) {
        val p = panel ?: SettingsPanel(this, hub).also { panel = it }
        if (p.view.parent == null) {
            content.addView(p.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        val wasOpen = hub.panelOpen
        hub.panelOpen = true
        hub.panelModule = if (section in MODULES) section!! else ""
        p.view.animate().cancel()
        p.view.visibility = View.VISIBLE
        p.view.bringToFront()
        if (!wasOpen) {
            // slides up over the page, like a Max panel
            p.view.alpha = 0f
            p.view.translationY = 32 * resources.displayMetrics.density
            p.view.animate().alpha(1f).translationY(0f).setDuration(240).setInterpolator(Sheet.EASE_SLIDE).start()
        }
        hint.bringToFront()
        p.opened(section)
        hub.changed()
    }

    /** The settings page's renderer died: drop it, a new one is made on the next open. */
    fun settingsGone() {
        closeSettings()
        panel?.destroy()
        panel = null
    }

    fun closeSettings() {
        if (!hub.panelOpen) return
        hub.panelOpen = false
        panel?.view?.let { v ->
            v.animate().cancel()
            v.bringToFront()
            v.animate().alpha(0f).translationY(24 * resources.displayMetrics.density).setDuration(170)
                .setInterpolator(Sheet.EASE_STANDARD)
                .withEndAction { if (!hub.panelOpen) v.visibility = View.GONE }.start()
        }
        hub.changed()
    }

    // ---- back --------------------------------------------------------------------------------------------

    private fun back() {
        when {
            fullscreen != null -> fullscreenCb?.onCustomViewHidden()
            hub.panelOpen && hub.store.accounts.isEmpty() -> moveTaskToBack(true) // the welcome: nothing under it
            hub.panelOpen -> closeSettings()
            else -> {
                val w = hub.store.active?.let { hub.pages[it]?.web }
                if (w == null) {
                    moveTaskToBack(true)
                    return
                }
                // a page script that knows how to close what is open there goes first (none in Max yet)
                w.evaluateJavascript("window.__hvBack ? window.__hvBack() : false") { v ->
                    if (isDestroyed) return@evaluateJavascript
                    checkPageSoon()
                    if (v == "true") return@evaluateJavascript
                    if (w.canGoBack()) w.goBack() else moveTaskToBack(true)
                }
            }
        }
    }

    // Android 12 and older; Android 13+ use the callback registered in onCreate
    @SuppressLint("GestureBackNavigation")
    @Deprecated("Android 12 and older; newer versions use the back callback")
    override fun onBackPressed() {
        back()
    }

    // ---- files -------------------------------------------------------------------------------------------

    fun pickFiles(cb: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        fileCb?.onReceiveValue(null)
        fileCb = cb
        // the system picker: the app gets read access to the chosen files only, never to storage
        val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }
            .filter { Regex("^[a-z0-9.+-]+/[a-z0-9.+*-]+$").matches(it) }
            // a CSV from a table comes under several names on Android
            .flatMap {
                when (it) {
                    "text/csv" -> listOf(it, "text/comma-separated-values", "application/vnd.ms-excel")
                    // a .json file often has no type of its own on a phone
                    "application/json" -> listOf(it, "application/octet-stream", "text/plain")
                    else -> listOf(it)
                }
            }
            .distinct()
        when (types.size) {
            0 -> i.type = "*/*"
            1 -> i.type = types[0]
            else -> {
                i.type = "*/*"
                i.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            }
        }
        if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        return try {
            @Suppress("DEPRECATION")
            startActivityForResult(i, REQ_FILES)
            true
        } catch (_: Exception) {
            fileCb = null
            false
        }
    }

    @Deprecated("Activity result API of android.app.Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        when (requestCode) {
            REQ_FILES -> {
                val cb = fileCb ?: return
                fileCb = null
                val uris = if (resultCode == RESULT_OK && data != null) {
                    val clip = data.clipData
                    if (clip != null) Array(clip.itemCount) { clip.getItemAt(it).uri } else data.data?.let { arrayOf(it) }
                } else {
                    null
                }
                cb.onReceiveValue(uris)
            }
            REQ_INSTALLS -> hub.changed()
        }
    }

    // ---- permissions -------------------------------------------------------------------------------------

    fun requestAndroidPermissions(perms: List<String>, done: () -> Unit) {
        val code = nextCode++
        permissionCbs[code] = done
        requestPermissions(perms.toTypedArray(), code)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permissionCbs.remove(requestCode)?.invoke()
        hub.changed()
    }

    private fun askNotificationsOnce() {
        if (Build.VERSION.SDK_INT < 33 || !hub.store.settings.notifications) return
        val prefs = getSharedPreferences("once", MODE_PRIVATE)
        if (prefs.getBoolean("asked_notifications", false)) return
        prefs.edit { putBoolean("asked_notifications", true) }
        if (!hub.hasPermission(android.Manifest.permission.POST_NOTIFICATIONS)) {
            requestAndroidPermissions(listOf(android.Manifest.permission.POST_NOTIFICATIONS)) {}
        }
    }

    fun openAppSettings() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:$packageName".toUri()))
    }

    fun openNotificationSettings() {
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    fun openInstallPermission() {
        @Suppress("DEPRECATION")
        startActivityForResult(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, "package:$packageName".toUri()), REQ_INSTALLS)
    }

    /** The Hivo Max prompt for «Спрашивать»: allow once, refuse, or allow always for this account. */
    fun askMedia(a: Account, video: List<Boolean>, answer: (yes: Boolean, always: Boolean) -> Unit) {
        val what = when {
            video.all { it } -> "камере"
            video.none { it } -> "микрофону"
            else -> "микрофону и камере"
        }
        Sheet(this).header(a.name, a.color, "Max просит доступ к $what")
            .message("Для звонка или голосового сообщения. Изменить выбор можно в настройках → «Звонки и микрофон».")
            .buttons(
                Triple("Разрешить", "primary") { answer(true, false) },
                Triple("Разрешать всегда", "ghost") { answer(true, true) },
                Triple("Запретить", "ghost") { answer(false, false) },
            )
            .onDismiss { answer(false, false) }
            .show()
    }

    // ---- hints, fullscreen -------------------------------------------------------------------------------

    fun showMediaHint(a: Account, device: String, text: String) {
        hintFor = a.id to device
        hint.text = getString(R.string.media_hint, text)
        if (hint.visibility != View.VISIBLE) {
            // rises in (family motion: rise)
            hint.alpha = 0f
            hint.translationY = 12 * resources.displayMetrics.density
        }
        hint.visibility = View.VISIBLE
        hint.bringToFront()
        hint.animate().cancel()
        hint.animate().alpha(1f).translationY(0f).setDuration(220).setInterpolator(Sheet.EASE_SLIDE).start()
    }

    fun hideMediaHint(a: Account, device: String) {
        if (hintFor == a.id to device) hideHint()
    }

    private fun hideHint() {
        hintFor = null
        hint.animate().cancel()
        hint.animate().alpha(0f).setDuration(150).setInterpolator(Sheet.EASE_STANDARD)
            .withEndAction { if (hintFor == null) hint.visibility = View.GONE }.start()
    }

    private fun onHintClick() {
        val (id, device) = hintFor ?: return
        hideHint()
        val a = hub.store.account(id) ?: return
        val perm = if (device == "camera") android.Manifest.permission.CAMERA else android.Manifest.permission.RECORD_AUDIO
        val choice = if (device == "camera") a.camera else a.mic
        if (choice != Access.BLOCK && !hub.hasPermission(perm)) {
            if (shouldShowRequestPermissionRationale(perm)) requestAndroidPermissions(listOf(perm)) {} else openAppSettings()
        } else {
            openSettings("calls")
        }
    }

    fun showFullscreen(v: View, cb: WebChromeClient.CustomViewCallback) {
        hideFullscreen()
        fullscreen = v
        fullscreenCb = cb
        v.setBackgroundColor(android.graphics.Color.BLACK)
        root.addView(v, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        if (Build.VERSION.SDK_INT >= 30) window.insetsController?.hide(WindowInsets.Type.systemBars())
        syncDock()
    }

    fun hideFullscreen() {
        val v = fullscreen ?: return
        fullscreen = null
        fullscreenCb = null
        root.removeView(v)
        if (Build.VERSION.SDK_INT >= 30) window.insetsController?.show(WindowInsets.Type.systemBars())
        syncDock()
    }

    companion object {
        const val EXTRA_ACCOUNT = "app.hivo.max.ACCOUNT"
        /** The panel sections that are module pages, not the settings. */
        val MODULES = setOf("ai", "rp", "in", "all", "bc")
        /** The capsule: 64dp high, 14dp over the bottom edge when there is no system bar under it. */
        const val DOCK_H = 64
        const val DOCK_GAP = 14
        /** The fade under the capsule: from clear to the page colour at the system bar. */
        const val FADE_H = DOCK_GAP + 30

        fun fadeDrawable(c: android.content.Context): android.graphics.drawable.Drawable {
            val bg = c.getColor(R.color.bg)
            val clear = bg and 0x00FFFFFF
            return android.graphics.drawable.GradientDrawable(android.graphics.drawable.GradientDrawable.Orientation.BOTTOM_TOP,
                intArrayOf(bg, (bg and 0x00FFFFFF) or 0xE6000000.toInt(), (bg and 0x00FFFFFF) or 0x66000000, clear))
        }
        /** Space the pages keep under their last line for the capsule (the settings page, the chat list). */
        const val DOCK_SPACE = DOCK_H + DOCK_GAP + 8
        /**
         * "inner": one screen of Max is open instead of its list (a chat, its information, «Новый контакт», a section of
         * the settings): Max hides its own bottom bar there too (`.app--mainActive`, no list beside it). "busy": a chat
         * beside the list, or a window of the page lies where the capsule is («Найти по номеру» with its button).
         * "signin": Max's sign-in. The box for the message is `contenteditable=""` in Max, not "true".
         */
        const val PAGE_STATE_JS = "(()=>{const h=innerHeight,a=document.querySelector('.app--mainActive'),l=a&&a.querySelector('aside');" +
            "if(a&&!(l&&l.getClientRects().length))return 'inner';" +
            "for(const e of document.querySelectorAll('[contenteditable]:not([contenteditable=\"false\"]),textarea')){" +
            "const r=e.getBoundingClientRect();if(r.width>0&&r.height>0&&r.top>h*0.45&&r.bottom>h-220)return innerWidth<700?'inner':'busy'}" +
            "for(const x of [0.2,0.5,0.8]){const e=document.elementFromPoint(innerWidth*x,h-38);" +
            "if(e&&e.closest('dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true],[data-animate-modal-popup]'))return 'busy'}" +
            "const f=document.querySelector('form.auth');return f&&f.getBoundingClientRect().height>0?'signin':''})()"

        /** Opens Max's own settings, or tells why not yet (hivomax-ios/public/_hv/a/shell.js asks the same). */
        const val PROFILE_JS = "(()=>{const d=window.__hvDom;if(!d||!document.body)return 'wait';if(d.tab('settings'))return 'ok';" +
            "return d.loggedOut()?'out':d.openKey()?'chat':'wait'})()"
        private const val PROFILE_STEP_MS = 400L
        private const val PROFILE_TRIES = 60

        private val PAGE_CHECKS_MS = longArrayOf(60, 180, 360, 650)
        private const val REQ_FILES = 1
        private const val REQ_INSTALLS = 2
    }
}
