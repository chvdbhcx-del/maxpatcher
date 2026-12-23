package app.hivo.max

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The settings page: a local page (assets/ui/settings.html, in the Hivo style of the desktop app) in its own
 * WebView. Only this page gets the app bridge; it can never navigate anywhere else.
 */
@SuppressLint("SetJavaScriptEnabled")
class SettingsPanel(private val activity: MainActivity, private val hub: Hub) {
    val view = WebView(activity)
    private val main = Handler(Looper.getMainLooper())
    private val loader = WebViewAssetLoader.Builder()
        .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(activity))
        .build()
    private var ready = false
    private var gone = false
    private var pendingSection: String? = null

    init {
        view.setBackgroundColor(activity.getColor(R.color.surface))
        view.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            domStorageEnabled = false
            setGeolocationEnabled(false)
            textZoom = 100
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(v: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (request.url.host == HOST) loader.shouldInterceptRequest(request.url) else EMPTY

            override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest) = true

            override fun onRenderProcessGone(v: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                activity.settingsGone()
                return true
            }

            override fun onPageFinished(v: WebView, url: String?) {
                ready = true
                push()
                pendingSection?.let { opened(it) }
            }
        }
        // the broadcast page picks its list and its photos, and asks before it clears the list
        view.webChromeClient = object : android.webkit.WebChromeClient() {
            override fun onShowFileChooser(
                w: WebView,
                cb: android.webkit.ValueCallback<Array<android.net.Uri>>,
                params: FileChooserParams,
            ) = activity.pickFiles(cb, params)

            override fun onJsConfirm(w: WebView, url: String?, message: String?, result: android.webkit.JsResult): Boolean {
                Sheet(activity).message(message.orEmpty())
                    .buttons(Triple("Да", "primary") { result.confirm() }, Triple("Отмена", "ghost") { result.cancel() })
                    .onDismiss { result.cancel() }
                    .show()
                return true
            }
        }
        view.addJavascriptInterface(SettingsBridge(), "HivoNative")
        view.loadUrl("https://$HOST/assets/ui/settings.html")
    }

    /** The state to the page, while it is on the screen (opening it pushes again). */
    fun push() {
        if (!ready || !hub.panelOpen) return
        view.evaluateJavascript("window.hvState && hvState(${hub.stateJson()})", null)
        view.evaluateJavascript("window.hvAi && hvAi(${hub.ai.view()})", null)
        view.evaluateJavascript("window.hvRp && hvRp(${hub.repeat.view()})", null)
        // the whole list of a broadcast is big: only for its own page and for the line about it in the settings
        if (hub.panelModule == "bc" || hub.panelModule.isEmpty()) view.evaluateJavascript("window.hvBc && hvBc(${hub.broadcast.view()})", null)
    }

    fun opened(section: String?) {
        if (!ready) {
            pendingSection = section ?: ""
            return
        }
        pendingSection = null
        view.evaluateJavascript("window.hvOpened && hvOpened(${JSONObject.quote(section ?: "")})", null)
    }

    fun destroy() {
        ready = false
        gone = true
        view.removeJavascriptInterface("HivoNative")
        (view.parent as? android.view.ViewGroup)?.removeView(view)
        view.destroy()
    }

    private fun handle(cmd: String, a: JSONObject) {
        val id = a.optString("id")
        when (cmd) {
            "close" -> activity.closeSettings()
            "account_add" -> {
                activity.closeSettings()
                hub.add()
            }
            "max_profile" -> activity.openMaxSettings()
            "account_open" -> {
                activity.closeSettings()
                hub.select(id)
            }
            "account_update" -> a.optJSONObject("patch")?.let { hub.update(id, it) }
            "account_move" -> hub.move(id, a.optInt("to"))
            "account_reload" -> hub.reload(id)
            "account_remove" -> hub.store.account(id)?.let(activity::confirmRemove)
            "settings_set" -> a.optJSONObject("patch")?.let(hub::applySettings)
            "demo_set" -> {
                activity.closeSettings()
                hub.setDemo(a.optBoolean("on"))
            }
            "ai_open" -> activity.openSettings("ai")
            "repeat_open" -> activity.openSettings("rp")
            "inbox_open" -> activity.openSettings("in")
            "broadcast_open" -> activity.openSettings("bc")
            // the «Автоответы» module (hivomax/ui/autoreply.js): invoke(cmd, args) → hvAiResult(id, ok, value)
            "ai" -> {
                val req = a.optInt("id")
                hub.ai.command(a.optString("cmd"), a.optJSONObject("args") ?: JSONObject()) { ok, v ->
                    if (gone) return@command
                    val value = when (v) {
                        null -> "null"
                        is String -> JSONObject.quote(v)
                        else -> v.toString()
                    }
                    view.evaluateJavascript("window.hvAiResult && hvAiResult($req, $ok, $value)", null)
                }
            }
            // «Автоповтор» (hivomax/ui/repeat.js), answered the same way
            "rp" -> {
                val req = a.optInt("id")
                hub.repeat.command(a.optString("cmd"), a.optJSONObject("args") ?: JSONObject()) { ok, v ->
                    if (gone) return@command
                    val value = when (v) {
                        null -> "null"
                        is String -> JSONObject.quote(v)
                        else -> v.toString()
                    }
                    view.evaluateJavascript("window.hvAiResult && hvAiResult($req, $ok, $value)", null)
                }
            }
            // «Рассылка по базе» (hivomax/ui/broadcast.js); the sending runs on its own thread, so commands too
            "bc" -> {
                val req = a.optInt("id")
                val cmd = a.optString("cmd")
                val args = a.optJSONObject("args") ?: JSONObject()
                Thread {
                    hub.broadcast.command(cmd, args) { ok, v ->
                        val value = when (v) {
                            null -> "null"
                            is String -> JSONObject.quote(v)
                            else -> v.toString()
                        }
                        main.post { if (!gone) view.evaluateJavascript("window.hvAiResult && hvAiResult($req, $ok, $value)", null) }
                    }
                }.start()
            }
            // small commands of the shared pages answered by the app itself (templates)
            "app" -> {
                val req = a.optInt("id")
                val args = a.optJSONObject("args") ?: JSONObject()
                fun answer(ok: Boolean, value: String) {
                    if (!gone) view.evaluateJavascript("window.hvAiResult && hvAiResult($req, $ok, $value)", null)
                }
                when (a.optString("cmd")) {
                    "tpl_get" -> answer(true, hub.templates.toString())
                    "tpl_set" -> answer(true, hub.setTemplates(args.optJSONArray("list") ?: org.json.JSONArray()).toString())
                    "inbox_get" -> hub.inbox.get { answer(true, it.toString()) }
                    "backup_export" -> {
                        val where = hub.backupExport()
                        answer(where != null, JSONObject.quote(where ?: "Не удалось сохранить файл."))
                    }
                    "backup_restore" -> {
                        val r = runCatching { hub.backupRestore(args.optString("json")) }
                        answer(r.isSuccess, JSONObject.quote(r.getOrNull() ?: r.exceptionOrNull()?.message ?: "Ошибка"))
                    }
                    "groups_set" -> {
                        hub.setGroups(args.optJSONArray("list") ?: org.json.JSONArray())
                        answer(true, "null")
                    }
                    "sort_get" -> answer(true, hub.sort.toString())
                    "sort_set" -> answer(true, hub.setSort(args.optJSONObject("config") ?: JSONObject()).toString())
                    "px_get" -> answer(true, hub.proxy.view().toString())
                    // the proxy is tried over the net first: off the main thread
                    "px_set" -> Thread {
                        val err = hub.setProxy(args.optString("text"), args.optBoolean("force"))
                        main.post { answer(err == null, if (err == null) hub.proxy.view().toString() else JSONObject.quote(err)) }
                    }.start()
                    "lock_now" -> {
                        answer(true, "null")
                        activity.lockNow()
                    }
                    "lock_auto" -> {
                        hub.lock.auto = args.optInt("minutes")
                        hub.changed()
                        answer(true, "null")
                    }
                    // the hash of a password takes a moment: off the main thread
                    "lock_set", "lock_off" -> Thread {
                        val err = if (a.optString("cmd") == "lock_set") hub.lock.set(args.optString("password"), args.optString("current"))
                        else hub.lock.off(args.optString("current"))
                        main.post {
                            hub.changed()
                            activity.lockChanged()
                            answer(err == null, if (err == null) "null" else JSONObject.quote(err))
                        }
                    }.start()
                    "inbox_act" -> {
                        val err = hub.inbox.act(args.optString("account"), args.optJSONArray("chats") ?: org.json.JSONArray(), args.optString("act"))
                        answer(err == null, if (err == null) "null" else JSONObject.quote(err))
                    }
                    "inbox_go" -> {
                        val err = hub.inbox.go(args.optString("account"), args.optString("key"))
                        answer(err == null, if (err == null) "null" else JSONObject.quote(err))
                    }
                    else -> answer(false, JSONObject.quote("unknown command"))
                }
            }
            "check_sleeping_now" -> hub.checkSleeping(Int.MAX_VALUE) // all of them; they wake a few at a time
            "update_check" -> hub.checkUpdates(true)
            "update_install" -> hub.installUpdate()
            "app_settings" -> activity.openAppSettings()
            "notification_settings" -> activity.openNotificationSettings()
            "install_settings" -> activity.openInstallPermission()
            "request_permission" -> {
                val p = when (a.optString("kind")) {
                    "mic" -> android.Manifest.permission.RECORD_AUDIO
                    "camera" -> android.Manifest.permission.CAMERA
                    "notifications" -> if (android.os.Build.VERSION.SDK_INT >= 33) android.Manifest.permission.POST_NOTIFICATIONS else null
                    else -> null
                } ?: return
                if (hub.hasPermission(p)) return
                activity.requestAndroidPermissions(listOf(p)) {
                    if (!hub.hasPermission(p) && !activity.shouldShowRequestPermissionRationale(p)) activity.openAppSettings()
                    hub.pages.values.forEach { it.pushMedia() }
                }
            }
        }
    }

    /** Called by the settings page from WebView's JS thread; everything is handed to the main thread. */
    inner class SettingsBridge {
        @JavascriptInterface
        fun state(): String {
            var out = "{}"
            val done = CountDownLatch(1)
            main.post {
                out = hub.stateJson().toString()
                done.countDown()
            }
            done.await(2, TimeUnit.SECONDS)
            return out
        }

        @JavascriptInterface
        fun call(cmd: String, args: String) {
            val a = try {
                JSONObject(args)
            } catch (_: Exception) {
                JSONObject()
            }
            main.post { handle(cmd, a) }
        }
    }

    companion object {
        private const val HOST = Rules.ASSETS_HOST
        private val EMPTY = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), null)
    }
}
