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
    /**
     * The last starts crashed again and again (CrashGuard): only the open account is awake, the background checks
     * wait and «Автоответы», «Автоповтор» and «Рассылка» are paused for this run.
     */
    val safeMode = app.safeMode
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
    /** «Автоответы» (AiEngine): its accounts stay awake, its reports in page titles are not titles. */
    val ai = AiEngine(this)
    /** «Автоповтор» (RepeatEngine): its accounts stay awake too. */
    val repeat = RepeatEngine(this)
    /** «Прокси»: one for the whole app (an Android WebView cannot have one per account). */
    val proxy = Proxy(app).also { p -> p.apply { Handler(Looper.getMainLooper()).post { reconcile() } } }
    /** «Рассылка по базе» (BroadcastEngine): holds the account it sends from awake. */
    val broadcast = BroadcastEngine(this)
    /** «Входящие»: the chats that need an answer in all loaded accounts. */
    val inbox = Inbox(this)
    /** Which module drives an account's page right now (one job at a time: «ai», «repeat», «broadcast»). */
    private val pageJobs = HashMap<String, String>()

    /** Takes the account's page for one job; false = another module has it. Any thread. */
    fun pageClaim(id: String, who: String): Boolean = synchronized(pageJobs) {
        val w = pageJobs[id]
        if (w == null) {
            pageJobs[id] = who
            true
        } else {
            w == who
        }
    }

    fun pageRelease(id: String) = synchronized(pageJobs) { pageJobs.remove(id) }

    /** A job other than [who] drives the page now. Any thread. */
    fun pageBusyFor(id: String, who: String) = synchronized(pageJobs) { pageJobs[id]?.let { it != who } ?: false }

    /** A module needs the account's page loaded. */
    fun moduleWantsAwake(id: String) = !safeMode && (ai.wantsAwake(id) || repeat.wantsAwake(id) || broadcast.wantsAwake(id))

    /** The strip's «Модули» mark: "on" when one works, "paused" when the AI is paused and nothing else works. */
    fun modulesMark(): String {
        val a = ai.mark()
        val (rpOn, _) = repeat.summary()
        return when {
            a == "on" || rpOn || broadcast.live -> "on"
            a == "paused" -> "paused"
            else -> "off"
        }
    }
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val listeners = mutableListOf<() -> Unit>()

    /** WebView profiles (one per account) need a recent Android System WebView. */
    val multiProfile = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    var activity: MainActivity? = null
        private set
    var visible = false
        private set
    @Volatile var touchedAt = 0L
    var panelOpen = false
    /** The open panel is a module page («ai», «rp»), not the settings (""). */
    var panelModule = ""

    // updates
    var update: Updater.Update? = null
        private set
    var updateState = ""
        private set
    var updateBusy = false
        private set
    private var lastCheck = 0L

    /** «Блокировка»: the password over the app. */
    val lock = Lock(app)

    private val guardTemplate by lazy { app.assets.open("guard.js").bufferedReader().use { it.readText() } }

    /** Smooth transitions for what Max shows without one (shared with desktop: hivomax/ui/motion.js); top frame only. */
    private val motionScript by lazy {
        runCatching { app.assets.open("ui/motion.js").bufferedReader().use { it.readText() } }.getOrDefault("")
    }

    init {
        createChannels()
        purgeDeletedProfiles()
        main.postDelayed(::tick, TICK_MS)
        main.postDelayed(::watchdog, WATCH_MS)
        main.postDelayed({ checkUpdates(false) }, 20_000)
        if (safeMode) toast("Hivo Max несколько раз закрывался с ошибкой. Пока открыт только текущий аккаунт, автоответы, автоповтор и рассылка на паузе до следующего запуска")
        if (realStore.loadFailed) toast("Не удалось прочитать список аккаунтов: файл не тронут, изменения в этот раз не сохраняются")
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
        crashHeld -= id
        store.active = id
        store.groups.reveal(id)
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
        // a new account joins the group on the strip: it would not be seen there otherwise
        store.groups.put(a.id, store.groups.current)
        select(a.id)
        keepAliveSync()
        return a
    }

    /** The first account starts «работать в фоне», the last one gone stops it, the notice shows how many there are. */
    private fun keepAliveSync() {
        if (visible && !demo) KeepAliveService.sync(app, this)
    }

    fun remove(id: String) {
        val a = store.account(id) ?: return
        pages.remove(id)?.destroy()
        store.accounts.remove(a)
        store.groups.put(id, "")
        cancelNotification(id)
        crashes.remove(id)
        crashHeld.remove(id)
        if (!demo) forgetAccount(id)
        if (store.active == id) store.active = store.accounts.maxByOrNull { it.lastUsed }?.id
        store.pendingDelete.add(id)
        save()
        // the profile can be deleted only once no WebView uses it any more
        main.postDelayed(::purgeDeletedProfiles, 1500)
        reconcile()
        keepAliveSync()
        changed()
    }

    /** What the app kept about a removed account: labels / notes, reminders shown, the modules' settings and logs. */
    private fun forgetAccount(id: String) {
        if (meta.remove(id) != null) saveMeta()
        if (told.keys.removeAll { it.startsWith("$id|") }) saveTold()
        ai.forget(id)
        repeat.forget(id)
        broadcast.forget(id)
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
        if (patch.has("personal_only")) {
            a.personalOnly = patch.optBoolean("personal_only")
            pages[id]?.installGuard()
            pages[id]?.web?.evaluateJavascript("window.__hvPersonalSet && window.__hvPersonalSet(${a.personalOnly})", null)
        }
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

    /** Saves the app's proxy and reloads the loaded accounts through it; an error text for a bad one. */
    fun setProxy(text: String, force: Boolean = false): String? {
        proxy.set(text, force)?.let { return it }
        main.post {
            proxy.apply {
                main.post {
                    pages.values.filter { !it.asleep }.forEach { it.reload() }
                    changed()
                }
            }
        }
        return null
    }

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
    /** «Группы аккаунтов»: the list as the settings page has it now. */
    fun setGroups(list: JSONArray) {
        store.groups.set(list, store.accounts.map { it.id }.toSet())
        save()
        changed()
    }

    /** The strip and the common lists show only this group ("" = every account). */
    fun showGroup(id: String) {
        store.groups.current = id
        save()
        changed()
    }

    fun putInGroup(account: String, group: String) {
        store.groups.put(account, group)
        save()
        changed()
    }

    fun tiles() = store.accounts.filter { store.groups.shows(it.id) }.map { a ->
        val p = pages[a.id]
        AccountBar.TileState(
            id = a.id, name = a.name, color = a.color, unread = a.unread,
            selected = a.id == store.active && !panelOpen,
            asleep = p == null || p.asleep,
            keep = (a.keepAwake || moduleWantsAwake(a.id)) && store.settings.sleep,
        )
    }

    fun save() = try {
        realStore.save()
        Saves.ok("accounts.json")
    } catch (_: Exception) {
        Saves.failed("accounts.json")
    }

    fun guardScript(a: Account) = guardTemplate
        .replace("__FILES_OFF__", if (store.settings.files == FilesMode.OFF) "true" else "false")
        .replace("__MEDIA__", mediaJson(a)) + "\n;" + motionScript + "\n;" + fontScript + "\n;" + maxdomScript + "\n;" + phoneScript + "\n;" + photosScript + "\n;" +
        templatesScript.replace("__TPL__", templates.toString()) + "\n;" + labelsScript.replace("__SORT__", sort.toString()).replace("__META__", metaForPage(a.id)?.toString() ?: "null") +
        "\n;" + personalScript.replace("__PERSONAL__", if (a.personalOnly) "true" else "false")

    /** Max page helpers that the scripts below use (hivomax/src/maxdom.js, shared); top frame only. */
    private val maxdomScript by lazy { asset("inject/maxdom.js") }
    /** A number typed as «7 9XX…» in Max's phone fields and search (hivomax/src/phone.js, shared); top frame only. */
    private val phoneScript by lazy { asset("inject/phone.js") }
    /** Photos as jpg / png files and «Выгрузить фото» (hivomax/src/photos.js, shared); top frame only. */
    private val photosScript by lazy { asset("inject/photos.js") }
    /** «/» templates in the message field (hivomax/src/templates.js, shared); top frame only. */
    private val templatesScript by lazy { asset("inject/templates.js") }
    /** Метки, статусы и заметки (hivomax/src/labels.js, shared): kept in the page's own storage; top frame only. */
    private val labelsScript by lazy { asset("inject/labels.js") }
    /** «Только личные сообщения» (hivomax/src/personal.js, shared): the title counts private chats; top frame only. */
    private val personalScript by lazy { asset("inject/personal.js") }

    /** Nunito for our own elements in the page (hivomax/src/font.js, shared), made from the bytes: no request; top frame only. */
    private val fontScript by lazy {
        val b64 = runCatching {
            app.assets.open("ui/fonts/Nunito.woff2").use { android.util.Base64.encodeToString(it.readBytes(), android.util.Base64.NO_WRAP) }
        }.getOrDefault("")
        if (b64.isEmpty()) "" else asset("inject/font.js").replace("__FONT__", b64)
    }

    private fun asset(name: String) = runCatching { app.assets.open(name).bufferedReader().use { it.readText() } }.getOrDefault("")

    // ---------- «Шаблоны» (the settings card hivomax/ui/templates.js) ----------

    private val templatesFile = android.util.AtomicFile(java.io.File(app.filesDir, "templates.json"))
    /** [{title, text}], the same as the Windows app's store.templates. */
    var templates: JSONArray = runCatching { JSONArray(String(templatesFile.readFully())) }.getOrDefault(JSONArray())
        private set

    fun setTemplates(list: JSONArray): JSONArray {
        val clean = JSONArray()
        for (i in 0 until list.length()) {
            if (clean.length() >= TEMPLATES_MAX) break
            val t = list.optJSONObject(i) ?: continue
            val text = t.optString("text").trim().take(TEMPLATE_TEXT_MAX)
            if (text.isEmpty()) continue
            clean.put(JSONObject().put("title", t.optString("title").trim().take(80)).put("text", text))
        }
        templates = clean
        val out = templatesFile.startWrite()
        try {
            out.write(clean.toString(1).toByteArray())
            templatesFile.finishWrite(out)
        } catch (_: Exception) {
            templatesFile.failWrite(out)
        }
        // every page now, and every page loaded later (the document-start script carries the list)
        val js = "window.__hvTplSet && window.__hvTplSet($clean);"
        for (p in pages.values) {
            p.installGuard()
            p.web?.evaluateJavascript(js, null)
        }
        return clean
    }

    // ---------- метки и заметки: the app's copy (for the backup file and a fresh profile) ----------

    private val metaFile = android.util.AtomicFile(java.io.File(app.filesDir, "meta.json"))
    /** Account → {chats, labels} as labels.js keeps it in the page (the same as the Windows app's store.meta). */
    val meta = HashMap<String, JSONObject>().also { m ->
        runCatching { JSONObject(String(metaFile.readFully())) }.getOrNull()?.let { o -> o.keys().forEach { k -> o.optJSONObject(k)?.let { m[k] = it } } }
    }

    private val toldFile = android.util.AtomicFile(java.io.File(app.filesDir, "remind-told.json"))
    /** Напоминания по чату already shown (Remind): "<account>|<chat key>|<at>" → when */
    private val told = HashMap<String, Long>().also { m ->
        runCatching { JSONObject(String(toldFile.readFully())) }.getOrNull()?.let { o -> o.keys().forEach { k -> m[k] = o.optLong(k) } }
    }

    /** A due reminder of any account becomes a notification, once. */
    private fun remindTick() {
        val now = System.currentTimeMillis()
        val due = Remind.due(meta.filterKeys { store.account(it) != null }, told, now)
        if (due.isEmpty()) return
        for (d in due) {
            told[d.key] = now
            val a = store.account(d.account) ?: continue
            if (!demo) notifyReminder(a, d)
        }
        Remind.prune(told, now)
        saveTold()
    }

    private fun saveTold() {
        val out = toldFile.startWrite()
        try {
            out.write(JSONObject(told as Map<*, *>).toString().toByteArray())
            toldFile.finishWrite(out)
            Saves.ok("told.json")
        } catch (_: Exception) {
            toldFile.failWrite(out)
            Saves.failed("told.json")
        }
    }

    private fun notifyReminder(a: Account, d: Remind.Due) {
        if (Build.VERSION.SDK_INT >= 33 && !hasPermission(android.Manifest.permission.POST_NOTIFICATIONS)) return
        val nm = app.getSystemService(NotificationManager::class.java)
        val chat = d.chat.ifEmpty { "Чат" }
        val public = Notification.Builder(app, CH_REMINDERS).setSmallIcon(R.drawable.ic_stat).setColor(a.color.toColorInt())
            .setContentTitle("Hivo Max").setContentText("Напоминание").setAutoCancel(true).setContentIntent(openIntent(a.id)).build()
        val id = 3000 + (d.key.hashCode() and 0xffff)
        // locked: neither the chat's name nor the note, on any screen
        if (lock.locked) return nm.notify(id, public)
        val note = Notification.Builder(app, CH_REMINDERS)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(a.color.toColorInt())
            .setContentTitle("Напоминание · $chat")
            .setContentText(if (d.text.isEmpty()) a.name else "${d.text} · ${a.name}")
            .setStyle(Notification.BigTextStyle().bigText(if (d.text.isEmpty()) a.name else "${d.text}\n${a.name}"))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(openIntent(a.id))
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(public)
            .build()
        nm.notify(id, note)
    }

    private fun saveMeta() {
        val o = JSONObject()
        meta.forEach { (k, v) -> o.put(k, v) }
        val out = metaFile.startWrite()
        try {
            out.write(o.toString().toByteArray())
            metaFile.finishWrite(out)
            Saves.ok("meta.json")
        } catch (_: Exception) {
            metaFile.failWrite(out)
            Saves.failed("meta.json")
        }
    }

    /** The user's own statuses (labels.js statusEdit) and when they were changed: the newest list of all accounts. */
    private fun newestStatuses(): Pair<JSONArray, Long>? =
        meta.values.mapNotNull { m -> m.optJSONArray("statuses")?.let { it to m.optLong("statusesAt") } }.maxByOrNull { it.second }

    /** The user's own statuses for «Входящие», null = those of a new install (ui/inbox.js knows them). */
    fun ownStatuses(): JSONArray? = newestStatuses()?.first

    /** What a page gets at its start: its own copy, with the newest statuses of all accounts. */
    private fun metaForPage(id: String): JSONObject? {
        val own = meta[id]
        val (list, at) = newestStatuses() ?: return own
        val m = JSONObject((own ?: JSONObject().put("chats", JSONObject()).put("labels", JSONArray())).toString())
        return m.put("statuses", list).put("statusesAt", at)
    }

    /** A page told the account's own number (hivomax/src/phone.js): shown in the list of the settings. */
    private fun onNumber(p: Page, digits: String) {
        val a = store.account(p.account.id) ?: return
        if (demo || !Account.isPhone(digits) || a.phone == digits) return
        a.phone = digits
        save()
        changed()
    }

    /** A page told the name the account has in Max (hivomax/src/phone.js): shown next to the user's own caption. */
    private fun onProfileName(p: Page, text: String) {
        val a = store.account(p.account.id) ?: return
        val name = Account.profileName(text)
        if (demo || name.isEmpty() || a.maxName == name) return
        a.maxName = name
        save()
        changed()
    }

    /** A page reported its labels and notes (title «\u2063HVM:<json>»): kept, nothing shown. */
    private fun onMetaTitle(p: Page, json: String) {
        val v = runCatching { JSONObject(json) }.getOrNull() ?: return
        if (v.optJSONObject("chats") == null || store.account(p.account.id) == null) return
        if (meta[p.account.id]?.toString() == v.toString()) return
        val before = newestStatuses()?.second ?: 0L
        meta[p.account.id] = v
        // the statuses were changed here: they are one set for all accounts
        val newest = newestStatuses()?.takeIf { it.second > before }
        if (newest != null) meta.values.forEach { it.put("statuses", newest.first).put("statusesAt", newest.second) }
        saveMeta()
        p.installGuard()
        if (newest == null) return
        for ((id, other) in pages) {
            if (id == p.account.id) continue
            other.installGuard()
            other.web?.evaluateJavascript("window.__hvStatusesSet && window.__hvStatusesSet(${newest.first}, ${newest.second})", null)
        }
    }

    // ---------- «Резервная копия» (the same file as the Windows app's backup_export / backup_restore) ----------

    fun backupJson(): JSONObject {
        val accounts = JSONArray()
        for (a in store.accounts) {
            accounts.put(
                JSONObject().put("id", a.id).put("name", a.name).put("color", a.color)
                    .put("keep_awake", a.keepAwake).put("personal_only", a.personalOnly),
            )
        }
        val m = JSONObject()
        meta.forEach { (k, v) -> if (store.account(k) != null) m.put(k, v) }
        // the settings of a phone differ from a computer's: Windows keeps its own, this phone reads android_settings
        return JSONObject().put("app", "Hivo Max").put("version", 1).put("saved_at", System.currentTimeMillis() / 1000)
            .put("accounts", accounts).put("settings", JSONObject.NULL).put("android_settings", store.settings.toJson())
            .put("templates", templates).put("sort", sort).put("meta", m).put("groups", store.groups.toJson())
    }

    /** «Сохранить в файл»: into Загрузки/Hivo Max; where it went, or null. */
    fun backupExport(): String? {
        val c = java.util.Calendar.getInstance()
        val name = "HivoMax-копия-%04d-%02d-%02d.json".format(c.get(java.util.Calendar.YEAR), c.get(java.util.Calendar.MONTH) + 1, c.get(java.util.Calendar.DAY_OF_MONTH))
        return downloads.saveBytes(name, "application/json", backupJson().toString(1).toByteArray())
    }

    /**
     * «Восстановить из файла». An account of the file that is here (same id) gets its name, colour and options; one
     * that is not here is added (Max asks to link it again). Accounts here that are not in the file stay.
     */
    fun backupRestore(text: String): String {
        if (text.length > 20 * 1024 * 1024) throw IllegalArgumentException("Файл слишком большой для резервной копии.")
        val b = runCatching { JSONObject(text) }.getOrNull()
        if (b == null || b.optString("app") != "Hivo Max" || b.optInt("version") != 1) throw IllegalArgumentException("Это не файл резервной копии Hivo Max.")
        if (demo) throw IllegalStateException("В демо-режиме восстановление недоступно.")
        var added = 0
        var updated = 0
        val ids = HashMap<String, String>() // the file's id → the id here (a computer's ids are longer)
        val arr = b.optJSONArray("accounts") ?: JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val fid = o.optString("id")
            val name = o.optString("name").trim().take(40)
            val color = o.optString("color").takeIf(Store::validColor)?.uppercase()
            val mine = store.account(fid)
            if (mine != null) {
                if (name.isNotEmpty()) mine.name = name
                color?.let { mine.color = it }
                mine.keepAwake = o.optBoolean("keep_awake")
                mine.personalOnly = o.optBoolean("personal_only")
                ids[fid] = mine.id
                updated++
            } else {
                if (!multiProfile && store.accounts.isNotEmpty()) break
                if (store.accounts.size >= MAX_ACCOUNTS) continue // no room for a new one; the rest still get their data
                val a = Account(
                    id = if (Store.validId(fid)) fid else Store.newId(),
                    name = name.ifEmpty { "Аккаунт ${store.accounts.size + 1}" },
                    color = color ?: Store.COLORS[store.accounts.size % Store.COLORS.size],
                    keepAwake = o.optBoolean("keep_awake"),
                    personalOnly = o.optBoolean("personal_only"),
                )
                store.accounts.add(a)
                ids[fid] = a.id
                added++
            }
        }
        (b.optJSONObject("android_settings") ?: b.optJSONObject("settings"))?.let { store.settings.patch(it) }
        b.optJSONObject("groups")?.optJSONArray("list")?.takeIf { it.length() > 0 }?.let { store.groups.set(it, store.accounts.map { a -> a.id }.toSet(), ids) }
        b.optJSONArray("templates")?.takeIf { it.length() > 0 }?.let { setTemplates(it) }
        b.optJSONObject("sort")?.let { setSort(it) }
        b.optJSONObject("meta")?.let { m ->
            m.keys().forEach { k ->
                val v = m.optJSONObject(k) ?: return@forEach
                val id = ids[k] ?: k.takeIf { store.account(it) != null } ?: return@forEach
                if (v.optJSONObject("chats") == null) return@forEach
                meta[id] = v
                pages[id]?.web?.evaluateJavascript("window.__hvMetaRestore && window.__hvMetaRestore($v)", null)
            }
            saveMeta()
        }
        save()
        pages.values.forEach { it.installGuard() }
        reconcile()
        changed()
        return "Восстановлено. Новых аккаунтов: $added, обновлено: $updated. В новые аккаунты нужно войти заново (связать по номеру телефона или QR-коду)."
    }

    // ---------- «Сортировка чатов» (the settings card hivomax/ui/sort.js; labels.js draws the list) ----------

    private val sortFile = android.util.AtomicFile(java.io.File(app.filesDir, "sort.json"))
    /** {enabled, rules:[{id, on}]}, the same as the Windows app's store.sort. */
    var sort: JSONObject = normalizeSort(runCatching { JSONObject(String(sortFile.readFully())) }.getOrDefault(JSONObject()))
        private set

    fun setSort(c: JSONObject): JSONObject {
        sort = normalizeSort(c)
        val out = sortFile.startWrite()
        try {
            out.write(sort.toString().toByteArray())
            sortFile.finishWrite(out)
        } catch (_: Exception) {
            sortFile.failWrite(out)
        }
        val js = "window.__hvSortSet && window.__hvSortSet($sort);"
        for (p in pages.values) {
            p.installGuard()
            p.web?.evaluateJavascript(js, null)
        }
        return sort
    }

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
        // a safe start after crashes: only the open account
        if (safeMode && !demo) return setOfNotNull(active)
        if (!s.sleep) return store.accounts.map { it.id }.filter { it !in crashHeld }.toSet()
        val set = mutableSetOf<String>()
        active?.let(set::add)
        store.accounts.filter { it.keepAwake }.forEach { set.add(it.id) }
        store.accounts.filter { it.id != active }.sortedByDescending { it.lastUsed }
            .take(s.keepRecent).forEach { set.add(it.id) }
        store.accounts.filter { now - it.lastUsed < s.sleepAfterMin * 60_000L }.forEach { set.add(it.id) }
        // the bot and the repeats work only in a loaded page
        store.accounts.filter { moduleWantsAwake(it.id) }.forEach { set.add(it.id) }
        // a page that keeps crashing waits until the user opens it
        set.removeAll { it in crashHeld }
        return set
    }

    /** Loads and unloads pages to match the sleep rules and shows the active one. */
    fun reconcile() {
        // with a proxy set, no page goes online before the proxy is in place (no leak of the phone's own address)
        if (proxy.spec != null && proxy.supported && !proxy.applied) return
        val now = System.currentTimeMillis()
        val awake = awakeSet(now)
        val t = SystemClock.elapsedRealtime()
        // a call in progress: nothing goes to sleep under it
        val inCall = (app.getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode == AudioManager.MODE_IN_COMMUNICATION
        // pages load one at a time, about every 1.5 s, the open account first: many WebViews starting together
        // freeze the phone or get the app killed
        val toLoad = mutableListOf<Account>()
        for (a in store.accounts) {
            val p = pages[a.id]
            val want = a.id in awake || (p != null && p.checkingUntil > t)
            if (want && (p == null || p.asleep)) toLoad += a
            if (!want && p != null && !p.asleep && !inCall) {
                p.destroy()
            }
        }
        toLoad.sortBy { if (it.id == store.active) 0 else 1 }
        val first = toLoad.firstOrNull()
        if (first != null && (first.id == store.active || t - lastLoadAt >= LOAD_GAP_MS)) {
            page(first).load()
            lastLoadAt = t
            toLoad.removeAt(0)
        }
        if (toLoad.isNotEmpty() && !loadPosted) {
            loadPosted = true
            main.postDelayed({
                loadPosted = false
                reconcile()
                changed()
            }, LOAD_GAP_MS)
        }
        pages.keys.filter { id -> store.account(id) == null }.forEach { pages.remove(it)?.destroy() }
        activity?.showPages()
    }

    /** When the last page started loading (elapsedRealtime), and whether the next reconcile is already posted. */
    private var lastLoadAt = 0L
    private var loadPosted = false

    private fun tick() {
        main.postDelayed(::tick, TICK_MS)
        remindTick()
        val s = store.settings
        val t = SystemClock.elapsedRealtime()
        // finished checks go back to sleep
        if (pages.values.any { it.checkingUntil in 1..t }) {
            pages.values.forEach { if (it.checkingUntil in 1..t) it.checkingUntil = 0 }
        }
        // offline: a woken page could not load, and a safe start after crashes checks nothing
        if (s.sleep && !safeMode && netUp()) {
            val due = pages.values.none { it.checkingUntil > t } &&
                store.accounts.any { a -> pages[a.id]?.asleep != false && t - (pages[a.id]?.checkedAt ?: 0) > s.checkEveryMin * 60_000L }
            if (due) checkSleeping(1)
        }
        reconcile()
        changed()
    }

    /** Wakes [n] sleeping accounts (the longest unchecked first) for a short time to refresh their counters. */
    fun checkSleeping(n: Int) {
        if (safeMode || !netUp()) return
        val t = SystemClock.elapsedRealtime()
        store.accounts.map { page(it) }.filter { it.asleep }.sortedBy { it.checkedAt }.take(n).forEach {
            it.checkingUntil = t + CHECK_MS
            it.checkedAt = t
        }
        reconcile()
        changed()
    }

    /**
     * Android is short of memory: loaded accounts that may sleep (not the open one, not «Не усыплять», not one a
     * module works in, no call) go to sleep, least recently used first; [all] = all of them, else about half.
     */
    fun trimMemory(all: Boolean) {
        val inCall = (app.getSystemService(Context.AUDIO_SERVICE) as AudioManager).mode == AudioManager.MODE_IN_COMMUNICATION
        if (inCall || !store.settings.sleep) return
        val may = store.accounts.filter { a ->
            val p = pages[a.id]
            p != null && !p.asleep && !(a.id == store.active && visible) && !a.keepAwake && !moduleWantsAwake(a.id)
        }.sortedBy { it.lastUsed }
        val n = if (all) may.size else (may.size + 1) / 2
        if (n == 0) return
        may.take(n).forEach { pages[it.id]?.destroy() }
        changed()
    }

    /** Account → when its page crashed lately; more than 3 in 3 minutes and it sleeps until opened by hand. */
    private val crashes = HashMap<String, MutableList<Long>>()
    private val crashHeld = HashSet<String>()

    fun onPageGone(p: Page) {
        p.destroy()
        val id = p.account.id
        if (noteFailure(id) > 3) {
            crashHeld += id
            crashes[id]?.clear()
            toast("«${p.account.name}» падает снова и снова: аккаунт усыплён. Нажмите на него в полосе, чтобы загрузить снова.")
        } else {
            // the renderer crashed or was killed for memory: the page comes back by itself
            main.postDelayed({ reconcile() }, 500)
        }
        changed()
    }

    /** A failure of the account's page now (a crash, a stuck page); how many within [CRASH_WINDOW_MS]. */
    private fun noteFailure(id: String): Int {
        val t = SystemClock.elapsedRealtime()
        val list = crashes.getOrPut(id) { mutableListOf() }
        list += t
        list.removeAll { t - it > CRASH_WINDOW_MS }
        return list.size
    }

    private fun recentFailures(id: String): Int {
        val t = SystemClock.elapsedRealtime()
        return crashes[id]?.count { t - it <= CRASH_WINDOW_MS } ?: 0
    }

    /** Whether the phone has a network at all: without one nothing is checked and no page is reloaded. */
    fun netUp(): Boolean {
        val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager ?: return true
        val caps = try {
            cm.getNetworkCapabilities(cm.activeNetwork)
        } catch (_: Exception) {
            return true
        } ?: return false
        return caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private var lastWatch = 0L

    /**
     * The page watchdog, every 10 s: asks the loaded pages for a sign of life and loads again the ones that stay blank,
     * white or frozen (longer waits after each failure); failing again and again (more than 3 in 3 minutes, as for
     * crashes) puts the account to sleep until it is opened. Not while offline or while a module drives the page.
     */
    private fun watchdog() {
        main.postDelayed(::watchdog, WATCH_MS)
        val t = SystemClock.elapsedRealtime()
        // the phone slept or the app was frozen: nobody could answer, count afresh
        val stood = lastWatch > 0 && t - lastWatch > WATCH_MS * 4
        lastWatch = t
        if (demo) return
        val live = pages.values.filter { !it.asleep }
        if (stood) {
            live.forEach { it.loadedAt = t; it.beatAt = 0; it.pingedAt = 0 }
            return
        }
        val offline = !netUp()
        for (p in live) {
            val id = p.account.id
            if (id in crashHeld || synchronized(pageJobs) { pageJobs.containsKey(id) }) continue
            val open = visible && !panelOpen && store.active == id
            val url = p.web?.url
            val blank = url.isNullOrEmpty() || url == "about:blank"
            when (Rules.watchVerdict(t, maxOf(p.loadedAt, p.beatAt), p.pingedAt, open, blank, recentFailures(id))) {
                Rules.Watch.FINE -> {}
                Rules.Watch.PING -> p.ping { ok -> if (ok) p.beatAt = SystemClock.elapsedRealtime() }
                Rules.Watch.RELOAD -> if (!offline) {
                    if (noteFailure(id) > 3) {
                        crashHeld += id
                        crashes[id]?.clear()
                        p.destroy()
                        toast("«${p.account.name}» не загружается снова и снова: аккаунт усыплён. Нажмите на него в полосе, чтобы загрузить снова.")
                        changed()
                    } else {
                        p.reload()
                    }
                }
            }
        }
    }

    // ---- unread and notifications ------------------------------------------------------------------------

    /** What labels.js says through the page's title or, when it is long, as a message. True = it was a report. */
    fun onReport(p: Page, text: String): Boolean {
        when {
            text.startsWith("\u2063HVM:") -> onMetaTitle(p, text.substring(5))
            text.startsWith("\u2063HVN:") -> onNumber(p, text.substring(5))
            text.startsWith("\u2063HVU:") -> onProfileName(p, text.substring(5))
            text.startsWith(AiHelp.TITLE_TAG) -> ai.help(p.account.id, text.substring(AiHelp.TITLE_TAG.length))
            else -> return false
        }
        return true
    }

    fun onTitle(p: Page, title: String?) {
        if (title.isNullOrBlank() || title.startsWith("about:") || title.startsWith("http")) return
        if (onReport(p, title)) return
        // a report of a module's page script (or Ctrl+K of the desktop), not Max's title
        if (title.startsWith(AiEngine.TITLE_MARK)) return
        val a = p.account
        val n = Rules.parseUnread(title)
        val prev = a.unread
        if (n == prev) return
        a.unread = n
        p.checkedAt = SystemClock.elapsedRealtime()
        val seen = visible && !panelOpen && store.active == a.id
        if (n > prev && !seen && store.settings.notifications && !Groups.silent(store.groups.of(a.id), store.settings, clockMin()) && !demo) notify(a, n)
        if (n == 0) cancelNotification(a.id)
        save()
        changed()
    }

    /** Minutes since midnight on the phone's clock. */
    private fun clockMin(): Long = java.time.LocalTime.now().let { it.hour * 60L + it.minute }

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
            NotificationChannel(CH_REMINDERS, "Напоминания", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Напоминания по чатам, поставленные кнопкой «+ Напомнить»"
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
            // on the lock screen: no account name, only that something came
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setPublicVersion(
                Notification.Builder(app, CH_MESSAGES).setSmallIcon(R.drawable.ic_stat).setColor(a.color.toColorInt())
                    .setContentTitle("Hivo Max").setContentText("Новые сообщения").build(),
            )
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
            .put("groups", store.groups.toJson())
            .put("lock", JSONObject().put("on", lock.on).put("auto", lock.auto))
            .put("version", version)
            .put("build", BuildConfig.HIVOMAX_BUILD)
            .put("multi_profile", multiProfile)
            .put("demo", demo)
            .put("save_problem", Saves.problem)
            .put("android", perms)
            .put(
                "update",
                update?.let { JSONObject().put("version", it.version).put("build", it.build) } ?: JSONObject.NULL,
            )
            .put("update_state", updateState)
            .put("update_busy", updateBusy)
    }

    companion object {
        /** pinned: Max's pinned first; unread; status: Срочно → Открыт → В работе → Ждёт клиента; labels; done to the end. */
        val SORT_RULES = listOf("pinned" to true, "unread" to true, "status" to true, "labels" to false, "done" to true)

        /** Known rules only, each once, in the user's order; a rule they never saw goes at the end with its default. */
        fun normalizeSort(c: JSONObject): JSONObject {
            val known = SORT_RULES.toMap()
            val rules = JSONArray()
            val seen = HashSet<String>()
            val arr = c.optJSONArray("rules")
            for (i in 0 until (arr?.length() ?: 0)) {
                val r = arr!!.optJSONObject(i) ?: continue
                val id = r.optString("id")
                if (id in known && seen.add(id)) rules.put(JSONObject().put("id", id).put("on", r.optBoolean("on")))
            }
            for ((id, on) in SORT_RULES) if (seen.add(id)) rules.put(JSONObject().put("id", id).put("on", on))
            return JSONObject().put("enabled", c.optBoolean("enabled", true)).put("rules", rules)
        }

        const val MAX_ACCOUNTS = 30
        const val TEMPLATES_MAX = 200
        const val TEMPLATE_TEXT_MAX = 4000
        const val CH_MESSAGES = "messages"
        const val CH_SERVICE = "service"
        const val CH_FILES = "files"
        const val CH_REMINDERS = "reminders"
        private const val TICK_MS = 30_000L
        private const val CHECK_MS = 75_000L
        private const val CRASH_WINDOW_MS = 3 * 60_000L
        private const val WATCH_MS = 10_000L
        private const val LOAD_GAP_MS = 1_500L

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
