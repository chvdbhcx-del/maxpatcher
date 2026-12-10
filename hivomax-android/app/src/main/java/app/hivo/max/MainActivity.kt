package app.hivo.max

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.Menu
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.window.OnBackInvokedDispatcher
import androidx.core.content.edit
import androidx.core.net.toUri

/** The one screen: the open account's Max page above the account strip; settings slide over the page. */
class MainActivity : Activity(), AccountBar.Listener {
    private lateinit var hub: Hub
    private lateinit var root: FrameLayout
    private lateinit var column: LinearLayout
    private lateinit var content: FrameLayout
    private lateinit var bar: AccountBar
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
        column.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        column.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (60 * dp).toInt()))
        root.addView(column, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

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
        if (hub.store.accounts.isEmpty()) hub.add()
        intent?.let(::handleIntent)
        hub.reconcile()
        render()
        askNotificationsOnce()
    }

    override fun onDestroy() {
        hub.offChange(onChange)
        panel?.destroy()
        hub.panelOpen = false
        // the pages live on in the hub (and keep receiving messages); only this screen goes away
        hub.pages.values.forEach { p -> p.web?.let { (it.parent as? ViewGroup)?.removeView(it) } }
        hub.detach(this)
        super.onDestroy()
    }

    override fun onStart() {
        super.onStart()
        hub.setVisible(true)
        KeepAliveService.sync(this, hub)
    }

    override fun onStop() {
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
                bar.visibility = if (keyboard && hub.store.settings.hideBarOnKeyboard) View.GONE else View.VISIBLE
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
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

    // ---- pages -------------------------------------------------------------------------------------------

    /** Puts every loaded page into this screen; only the open one is visible. */
    fun showPages() {
        val active = hub.store.active
        for (p in hub.pages.values) {
            val w = p.web ?: continue
            if (w.parent !== content) {
                (w.parent as? ViewGroup)?.removeView(w)
                content.addView(w, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
            val show = p.account.id == active && !hub.panelOpen
            w.visibility = if (show) View.VISIBLE else View.GONE
            if (show && !w.hasFocus() && fullscreen == null) w.requestFocus()
        }
        hintFor?.let { (id, _) -> if (id != active) hideHint() }
    }

    private fun render() {
        if (isDestroyed) return
        bar.render(hub.tiles(), hub.panelOpen, hub.update != null)
        showPages()
        panel?.push()
    }

    // ---- account strip -----------------------------------------------------------------------------------

    override fun onOpen(id: String) {
        if (id == hub.store.active && !hub.panelOpen) {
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

    override fun onSettings() {
        if (hub.panelOpen) closeSettings() else openSettings()
    }

    override fun onMenu(id: String, anchor: View) {
        val a = hub.store.account(id) ?: return
        val m = PopupMenu(this, anchor, Gravity.TOP)
        m.menu.add(Menu.NONE, 1, 1, "Переименовать")
        m.menu.add(Menu.NONE, 2, 2, "Перезагрузить")
        if (hub.store.settings.sleep) {
            m.menu.add(Menu.NONE, 3, 3, "Не усыплять").setCheckable(true).isChecked = a.keepAwake
            if (id != hub.store.active) m.menu.add(Menu.NONE, 4, 4, "Усыпить сейчас")
        }
        m.menu.add(Menu.NONE, 6, 6, "Звонки и микрофон…")
        m.menu.add(Menu.NONE, 5, 7, "Удалить аккаунт")
        m.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> rename(a)
                2 -> hub.reload(id)
                3 -> hub.update(id, org.json.JSONObject().put("keep_awake", !a.keepAwake))
                4 -> hub.sleepNow(id)
                5 -> confirmRemove(a)
                6 -> openSettings("calls")
            }
            true
        }
        m.show()
    }

    private fun rename(a: Account) {
        val input = EditText(this).apply {
            setText(a.name)
            setSelection(a.name.length)
            isSingleLine = true
            filters = arrayOf(android.text.InputFilter.LengthFilter(40))
        }
        val dp = resources.displayMetrics.density
        val box = FrameLayout(this).apply {
            setPadding((20 * dp).toInt(), (8 * dp).toInt(), (20 * dp).toInt(), 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle("Имя аккаунта")
            .setView(box)
            .setPositiveButton("Сохранить") { _, _ -> hub.update(a.id, org.json.JSONObject().put("name", input.text.toString())) }
            .setNegativeButton("Отмена", null)
            .show()
        input.requestFocus()
    }

    fun confirmRemove(a: Account) {
        AlertDialog.Builder(this)
            .setTitle("Удалить «${a.name}»?")
            .setMessage("Вход в Max на этом телефоне для него будет удалён (куки и данные профиля). Сам аккаунт Max не удаляется.")
            .setPositiveButton("Удалить") { _, _ -> hub.remove(a.id) }
            .setNegativeButton("Отмена", null)
            .show()
    }

    // ---- settings ----------------------------------------------------------------------------------------

    fun openSettings(section: String? = null) {
        val p = panel ?: SettingsPanel(this, hub).also { panel = it }
        if (p.view.parent == null) {
            content.addView(p.view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
        hub.panelOpen = true
        p.view.visibility = View.VISIBLE
        p.view.bringToFront()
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
        panel?.view?.visibility = View.GONE
        hub.changed()
    }

    // ---- back --------------------------------------------------------------------------------------------

    private fun back() {
        when {
            fullscreen != null -> fullscreenCb?.onCustomViewHidden()
            hub.panelOpen -> closeSettings()
            else -> {
                val w = hub.store.active?.let { hub.pages[it]?.web }
                if (w != null && w.canGoBack()) w.goBack() else moveTaskToBack(true)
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
            .filter { Regex("^[a-z0-9.+-]+/[a-z0-9.+*-]+$").matches(it) }.distinct()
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
        var answered = false
        AlertDialog.Builder(this)
            .setTitle(a.name)
            .setMessage("Max просит доступ к $what (звонок или голосовое сообщение).")
            .setPositiveButton("Разрешить") { _, _ -> answered = true; answer(true, false) }
            .setNegativeButton("Запретить") { _, _ -> answered = true; answer(false, false) }
            .setNeutralButton("Разрешать всегда") { _, _ -> answered = true; answer(true, true) }
            .setOnDismissListener { if (!answered) answer(false, false) }
            .show()
    }

    // ---- hints, fullscreen -------------------------------------------------------------------------------

    fun showMediaHint(a: Account, device: String, text: String) {
        hintFor = a.id to device
        hint.text = getString(R.string.media_hint, text)
        hint.visibility = View.VISIBLE
        hint.bringToFront()
    }

    fun hideMediaHint(a: Account, device: String) {
        if (hintFor == a.id to device) hideHint()
    }

    private fun hideHint() {
        hintFor = null
        hint.visibility = View.GONE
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
    }

    fun hideFullscreen() {
        val v = fullscreen ?: return
        fullscreen = null
        fullscreenCb = null
        root.removeView(v)
        if (Build.VERSION.SDK_INT >= 30) window.insetsController?.show(WindowInsets.Type.systemBars())
    }

    companion object {
        const val EXTRA_ACCOUNT = "app.hivo.max.ACCOUNT"
        private const val REQ_FILES = 1
        private const val REQ_INSTALLS = 2
    }
}
