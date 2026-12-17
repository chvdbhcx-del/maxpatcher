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
        view.addJavascriptInterface(SettingsBridge(), "HivoNative")
        view.loadUrl("https://$HOST/assets/ui/settings.html")
    }

    fun push() {
        if (!ready) return
        view.evaluateJavascript("window.hvState && hvState(${hub.stateJson()})", null)
        view.evaluateJavascript("window.hvAi && hvAi(${hub.ai.view()})", null)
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
            // the «ИИ-ответы» module (hivomax/ui/autoreply.js): invoke(cmd, args) → hvAiResult(id, ok, value)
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
            "check_sleeping_now" -> hub.checkSleeping(2)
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
