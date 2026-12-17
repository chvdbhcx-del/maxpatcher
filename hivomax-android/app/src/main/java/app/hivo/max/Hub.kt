package app.hivo.max

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.Toast
import androidx.core.graphics.toColorInt
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * The app's state, alive as long as the process: accounts and their pages, sleep, notifications, updates.
 * Everything here runs on the main thread. The activity only shows it ([MainActivity]).
 */
class Hub(val app: HivoApp) {
    private val realStore = Store.open(app)
    var store = realStore
        private set
    /** Demo mode: made-up accounts with a local demo page (see [Store.demo]). */
    val demo get() = store !== realStore
    val assets: WebViewAssetLoader = WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(app))
        .build()
    val pages = LinkedHashMap<String, Page>()
    val media = Media(this)
    val downloads = Downloads(this)
    /** «ИИ-ответы» (AiEngine): its accounts stay awake, its reports in page titles are not titles. */
    val ai = AiEngine(this)
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val listeners = mutableListOf<() -> Unit>()

    /** WebView profiles (one per account) need a recent Android System WebView. */
    val multiProfile = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    var activity: MainActivity? = null
        private set
    var visible = false
        private set
    var panelOpen = false
    /** The open panel is the «ИИ-ответы» module (from its button in the strip), not the settings. */
    var panelAi = false

    // updates
    var update: Updater.Update? = null
        private set
    var updateState = ""
        private set
    var updateBusy = false
        private set
    private var lastCheck = 0L

    private val guardTemplate by lazy { app.assets.open("guard.js").bufferedReader().use { it.readText() } }

    /** Smooth transitions for what Max shows without one (shared with desktop: hivomax/ui/motion.js); top frame only. */
    private val motionScript by lazy {
        runCatching { app.assets.open("ui/motion.js").bufferedReader().use { it.readText() } }.getOrDefault("")
    }

    init {
        createChannels()
        purgeDeletedProfiles()
        main.postDelayed(::tick, TICK_MS)
        main.postDelayed({ checkUpdates(false) }, 20_000)
    }

    // ---- activity ------------------------------------------------------------------------------------------

    fun attach(a: MainActivity) {
        activity = a
        pages.values.forEach { it.attach(a) }
    }

    fun detach(a: MainActivity) {
        if (activity !== a) return
        activity = null
        pages.values.forEach { it.attach(app) }
    }

    fun setVisible(v: Boolean) {
        visible = v
        if (v) {
            store.active?.let { cancelNotification(it) }
            if (SystemClock.elapsedRealtime() - lastCheck > 3600_000L) checkUpdates(false)
        }
        reconcile()
    }

    fun onChange(l: () -> Unit) = listeners.add(l)
    fun offChange(l: () -> Unit) = listeners.remove(l)
    fun changed() = listeners.toList().forEach { it() }

    // ---- accounts ------------------------------------------------------------------------------------------

    fun page(a: Account) = pages.getOrPut(a.id) { Page(this, a).also { p -> activity?.let(p::attach) } }

    fun select(id: String) {
        val a = store.account(id) ?: return
        store.active = id
        a.lastUsed = System.currentTimeMillis()
        panelOpen = false
        cancelNotification(id)
        reconcile()
        save()
        changed()
    }

    fun add(): Account? {
        if (demo) {
            toast("В демо-режиме аккаунты не добавляются")
            return null
        }
        if (!multiProfile && store.accounts.isNotEmpty()) {
            toast("Для нескольких аккаунтов обновите «Android System WebView» в Google Play")
            return null
        }
        val a = store.add(null)
        select(a.id)
        return a
    }

    fun remove(id: String) {
        val a = store.account(id) ?: return
        pages.remove(id)?.destroy()
        store.accounts.remove(a)
        cancelNotification(id)
        if (store.active == id) store.active = store.accounts.maxByOrNull { it.lastUsed }?.id
        store.pendingDelete.add(id)
        save()
        // the profile can be deleted only once no WebView uses it any more
        main.postDelayed(::purgeDeletedProfiles, 1500)
        reconcile()
        changed()
    }

    @SuppressLint("RequiresFeature") // checked: multiProfile
    private fun purgeDeletedProfiles() {
        if (!multiProfile || store.pendingDelete.isEmpty()) return
        val store = ProfileStore.getInstance()
        val done = this.store.pendingDelete.filter { id ->
            if (pages.containsKey(id)) return@filter false
            try {
                store.deleteProfile("acc_$id")
                true
            } catch (_: IllegalArgumentException) {
                true // no such profile
            } catch (_: IllegalStateException) {
                false // still in use: next start
            }
        }
        if (done.isNotEmpty()) {
            this.store.pendingDelete.removeAll(done.toSet())
            save()
        }
    }

    fun update(id: String, patch: JSONObject) {
        val a = store.account(id) ?: return
        if (patch.has("name")) patch.optString("name").trim().take(40).takeIf { it.isNotEmpty() }?.let { a.name = it }
        if (patch.has("color")) patch.optString("color").takeIf(Store::validColor)?.let { a.color = it.uppercase() }
        if (patch.has("keep_awake")) a.keepAwake = patch.optBoolean("keep_awake")
        var mediaChanged = false
        if (patch.has("mic")) { a.mic = Access.of(patch.optString("mic"), a.mic); mediaChanged = true }
        if (patch.has("camera")) { a.camera = Access.of(patch.optString("camera"), a.camera); mediaChanged = true }
        if (mediaChanged) pages[id]?.pushMedia()
        save()
        reconcile()
        changed()
    }

    fun move(id: String, to: Int) {
        store.move(id, to)
        save()
        changed()
    }

    fun reload(id: String) = pages[id]?.reload()

    fun sleepNow(id: String) {
        if (id == store.active && visible) return
        pages[id]?.destroy()
        changed()
    }

    fun applySettings(patch: JSONObject) {
        val s = store.settings
        val files = s.files
        val zoom = s.textZoom
        val background = s.background
        s.patch(patch)
        save()
        if (s.files != files) pages.values.forEach { it.installGuard(); it.reload() }
        if (s.textZoom != zoom) pages.values.forEach { p -> p.web?.settings?.textZoom = s.textZoom }
        if (s.background != background) KeepAliveService.sync(app, this)
        reconcile()
        changed()
    }

    fun setDemo(on: Boolean) {
        if (on == demo) return
        pages.values.forEach { it.destroy() }
        pages.clear()
        store = if (on) Store.demo(realStore.settings) else realStore
        reconcile()
        changed()
    }

    /** The account strip's tiles. */
    fun tiles() = store.accounts.map { a ->
        val p = pages[a.id]
        AccountBar.TileState(
            id = a.id, name = a.name, color = a.color, unread = a.unread,
            selected = a.id == store.active && !panelOpen,
            asleep = p == null || p.asleep,
            keep = (a.keepAwake || ai.wantsAwake(a.id)) && store.settings.sleep,
        )
    }

    fun save() = try {
        realStore.save()
    } catch (_: Exception) {
    }

    fun guardScript(a: Account) = guardTemplate
        .replace("__FILES_OFF__", if (store.settings.files == FilesMode.OFF) "true" else "false")
        .replace("__MEDIA__", mediaJson(a)) + "\n;" + motionScript

    /** What the guard script reports to Max for navigator.permissions: «granted», «denied» or «prompt». */
    fun mediaJson(a: Account): String {
        fun state(x: Access, perm: String) = when (x) {
            Access.BLOCK -> "denied"
            Access.ALLOW -> if (hasPermission(perm)) "granted" else "prompt"
            Access.ASK -> "prompt"
        }
        return JSONObject()
            .put("mic", state(a.mic, android.Manifest.permission.RECORD_AUDIO))
            .put("camera", state(a.camera, android.Manifest.permission.CAMERA))
            .toString()
    }

    fun hasPermission(p: String) = app.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    // ---- sleep ---------------------------------------------------------------------------------------------

    /** Accounts that stay loaded: the open one, «Не усыплять», the last N used and recent ones; the rest sleep. */
    private fun awakeSet(now: Long): Set<String> {
        val s = store.settings
        val active = store.active
        if (!s.sleep) return store.accounts.map { it.id }.toSet()
        val set = mutableSetOf<String>()
        active?.let(set::add)
        store.accounts.filter { it.keepAwake }.forEach { set.add(it.id) }
        store.accounts.filter { it.id != active }.sortedByDescending { it.lastUsed }
            .take(s.keepRecent).forEach { set.add(it.id) }
        store.accounts.filter { now - it.lastUsed < s.sleepAfterMin * 60_000L }.forEach { set.add(it.id) }
        // the bot answers only in a loaded page
        store.accounts.filter { ai.wantsAwake(it.id) }.forEach { set.add(it.id) }
        return set
    }

    /** Loads and unloads pages to match the sleep rules and shows the active one. */
    fun reconcile() {
        val now = System.currentTimeMillis()
        val awake = awakeSet(now)
        val t = SystemClock.elapsedRealtime()
        // a call in progress: nothing goes to sleep under it
        val inCall = (app.getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode == AudioManager.MODE_IN_COMMUNICATION
        for (a in store.accounts) {
            val p = pages[a.id]
            val want = a.id in awake || (p != null && p.checkingUntil > t)
            if (want && (p == null || p.asleep)) page(a).load()
            if (!want && p != null && !p.asleep && !inCall) {
                p.destroy()
            }
        }
        pages.keys.filter { id -> store.account(id) == null }.forEach { pages.remove(it)?.destroy() }
        activity?.showPages()
    }

    private fun tick() {
        main.postDelayed(::tick, TICK_MS)
        val s = store.settings
        val t = SystemClock.elapsedRealtime()
        // finished checks go back to sleep
        if (pages.values.any { it.checkingUntil in 1..t }) {
            pages.values.forEach { if (it.checkingUntil in 1..t) it.checkingUntil = 0 }
        }
        if (s.sleep) {
            val due = pages.values.none { it.checkingUntil > t } &&
                store.accounts.any { a -> pages[a.id]?.asleep != false && t - (pages[a.id]?.checkedAt ?: 0) > s.checkEveryMin * 60_000L }
            if (due) checkSleeping(1)
        }
        reconcile()
        changed()
    }

    /** Wakes [n] sleeping accounts (the longest unchecked first) for a short time to refresh their counters. */
    fun checkSleeping(n: Int) {
        val t = SystemClock.elapsedRealtime()
        store.accounts.map { page(it) }.filter { it.asleep }.sortedBy { it.checkedAt }.take(n).forEach {
            it.checkingUntil = t + CHECK_MS
            it.checkedAt = t
        }
        reconcile()
        changed()
    }

    fun onPageGone(p: Page) {
        p.destroy()
        if (p.account.id == store.active && visible) {
            main.postDelayed({ reconcile() }, 500)
        }
        changed()
    }

    // ---- unread and notifications ------------------------------------------------------------------------

    fun onTitle(p: Page, title: String?) {
        if (title.isNullOrBlank() || title.startsWith("about:") || title.startsWith("http")) return
        // a report of the «ИИ-ответы» page script, not Max's title
        if (title.startsWith(AiEngine.TITLE_MARK)) return
        val a = p.account
        val n = Rules.parseUnread(title)
        val prev = a.unread
        if (n == prev) return
        a.unread = n
        p.checkedAt = SystemClock.elapsedRealtime()
        val seen = visible && !panelOpen && store.active == a.id
        if (n > prev && !seen && store.settings.notifications && !demo) notify(a, n)
        if (n == 0) cancelNotification(a.id)
        save()
        changed()
    }

    private fun createChannels() {
        val nm = app.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CH_MESSAGES, "Новые сообщения", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Непрочитанные сообщения в аккаунтах Max"
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_SERVICE, "Работа в фоне", NotificationManager.IMPORTANCE_MIN).apply {
                description = "Hivo Max остаётся на связи, пока экран приложения закрыт"
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CH_FILES, "Загрузки", NotificationManager.IMPORTANCE_LOW),
        )
    }

    fun openIntent(id: String?): PendingIntent {
        val i = Intent(app, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (id != null) i.putExtra(MainActivity.EXTRA_ACCOUNT, id)
        return PendingIntent.getActivity(app, id?.hashCode() ?: 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun notify(a: Account, n: Int) {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(android.Manifest.permission.POST_NOTIFICATIONS)) return
        val nm = app.getSystemService(NotificationManager::class.java)
        val note = Notification.Builder(app, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(a.color.toColorInt())
            .setContentTitle(a.name)
            .setContentText(unreadText(n))
            .setNumber(n)
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setContentIntent(openIntent(a.id))
            .build()
        nm.notify(notificationId(a.id), note)
    }

    fun cancelNotification(id: String) {
        app.getSystemService(NotificationManager::class.java).cancel(notificationId(id))
    }

    private fun notificationId(id: String) = 1000 + (id.hashCode() and 0xffff)

    // ---- files, links, media -----------------------------------------------------------------------------

    fun pickFiles(p: Page, cb: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams): Boolean {
        if (store.settings.files == FilesMode.OFF) {
            toast("Файлы отключены в настройках Hivo Max")
            cb.onReceiveValue(null)
            return true
        }
        val a = activity
        if (a == null || p.account.id != store.active) {
            cb.onReceiveValue(null)
            return true
        }
        return a.pickFiles(cb, params)
    }

    fun openExternal(uri: Uri) {
        val i = when (uri.scheme) {
            "tel" -> Intent(Intent.ACTION_DIAL, uri)
            "mailto" -> Intent(Intent.ACTION_SENDTO, uri)
            else -> Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
        }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            (activity ?: app).startActivity(i)
        } catch (_: Exception) {
            toast("Нечем открыть ссылку")
        }
    }

    fun mediaProblem(a: Account, device: String, error: String) {
        if (a.id != store.active) return
        val what = if (device == "camera") "камере" else "микрофону"
        val choice = if (device == "camera") a.camera else a.mic
        val perm = if (device == "camera") android.Manifest.permission.CAMERA else android.Manifest.permission.RECORD_AUDIO
        val text = when {
            choice == Access.BLOCK -> "Доступ к $what запрещён для «${a.name}» в настройках Hivo Max"
            !hasPermission(perm) -> "Android не даёт Hivo Max доступ к $what"
            error == "NotReadableError" -> "${if (device == "camera") "Камера занята" else "Микрофон занят"} другим приложением"
            else -> "Нет доступа к $what"
        }
        activity?.showMediaHint(a, device, text)
    }

    fun mediaOk(a: Account, device: String) {
        activity?.hideMediaHint(a, device)
    }

    fun showFullscreen(v: View, cb: WebChromeClient.CustomViewCallback) {
        val a = activity
        if (a == null) cb.onCustomViewHidden() else a.showFullscreen(v, cb)
    }

    fun hideFullscreen() {
        activity?.hideFullscreen()
    }

    fun toast(text: String) {
        main.post { Toast.makeText(app, text, Toast.LENGTH_LONG).show() }
    }

    // ---- updates -------------------------------------------------------------------------------------------

    val version: String get() = app.packageManager.getPackageInfo(app.packageName, 0).versionName ?: "0.0.0"

    fun checkUpdates(manual: Boolean) {
        if (updateBusy) return
        updateBusy = true
        updateState = "Проверяем…"
        lastCheck = SystemClock.elapsedRealtime()
        changed()
        val v = version
        io.execute {
            val result = runCatching { Updater.check(v, BuildConfig.HIVOMAX_BUILD) }
            main.post {
                updateBusy = false
                result.onSuccess { u ->
                    update = u
                    updateState = if (u != null) "Доступна версия ${u.version} (сборка ${u.build})" else "У вас последняя версия"
                }.onFailure {
                    updateState = "Не удалось проверить: ${it.message ?: "нет сети"}"
                    if (manual) toast(updateState)
                }
                changed()
            }
        }
        main.removeCallbacks(periodicCheck)
        main.postDelayed(periodicCheck, 3600_000L)
    }

    private val periodicCheck = Runnable { checkUpdates(false) }

    fun installUpdate() {
        val u = update ?: return
        if (updateBusy) return
        if (!app.packageManager.canRequestPackageInstalls()) {
            toast("Разрешите Hivo Max устанавливать приложения, затем нажмите «Установить» ещё раз")
            activity?.openInstallPermission()
            return
        }
        updateBusy = true
        updateState = "Скачиваем ${u.version}…"
        changed()
        io.execute {
            val result = runCatching {
                val apk = Updater.download(u, File(app.cacheDir, "update")) { pct ->
                    main.post { updateState = "Скачиваем ${u.version}… $pct%"; changed() }
                }
                Installer.install(app, apk)
            }
            main.post {
                result.onSuccess { updateState = "Устанавливаем…" }.onFailure {
                    updateBusy = false
                    updateState = "Обновление не установлено: ${it.message ?: "ошибка"}"
                    toast(updateState)
                }
                changed()
            }
        }
    }

    fun confirmInstall(confirm: Intent) {
        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            (activity ?: app).startActivity(confirm)
        } catch (_: Exception) {
            installDone("Android не показал окно установки")
        }
    }

    fun installDone(error: String?) {
        updateBusy = false
        updateState = if (error == null) "Обновление установлено" else "Обновление не установлено: $error"
        if (error != null) toast(updateState)
        changed()
    }

    // ---- state for the settings page ---------------------------------------------------------------------

    fun stateJson(): JSONObject {
        val t = SystemClock.elapsedRealtime()
        val accounts = JSONArray()
        for (a in store.accounts) {
            val p = pages[a.id]
            accounts.put(
                a.toJson()
                    .put("asleep", p == null || p.asleep)
                    .put("checking", p != null && p.checkingUntil > t)
                    .put("checked_ago_min", p?.checkedAt?.takeIf { it > 0 }?.let { (t - it) / 60_000 } ?: JSONObject.NULL),
            )
        }
        val perms = JSONObject()
            .put("mic", hasPermission(android.Manifest.permission.RECORD_AUDIO))
            .put("camera", hasPermission(android.Manifest.permission.CAMERA))
            .put("notifications", Build.VERSION.SDK_INT < 33 || hasPermission(android.Manifest.permission.POST_NOTIFICATIONS))
            .put("notifications_on", app.getSystemService(NotificationManager::class.java).areNotificationsEnabled())
            .put("installs", app.packageManager.canRequestPackageInstalls())
        return JSONObject()
            .put("accounts", accounts)
            .put("active", store.active ?: JSONObject.NULL)
            .put("settings", store.settings.toJson())
            .put("version", version)
            .put("build", BuildConfig.HIVOMAX_BUILD)
            .put("multi_profile", multiProfile)
            .put("demo", demo)
            .put("android", perms)
            .put(
                "update",
                update?.let { JSONObject().put("version", it.version).put("build", it.build) } ?: JSONObject.NULL,
            )
            .put("update_state", updateState)
            .put("update_busy", updateBusy)
    }

    companion object {
        const val CH_MESSAGES = "messages"
        const val CH_SERVICE = "service"
        const val CH_FILES = "files"
        private const val TICK_MS = 30_000L
        private const val CHECK_MS = 75_000L

        fun unreadText(n: Int): String {
            val m10 = n % 10
            val m100 = n % 100
            val word = when {
                m10 == 1 && m100 != 11 -> "непрочитанное сообщение"
                m10 in 2..4 && m100 !in 12..14 -> "непрочитанных сообщения"
                else -> "непрочитанных сообщений"
            }
            return "$n $word"
        }
    }
}
