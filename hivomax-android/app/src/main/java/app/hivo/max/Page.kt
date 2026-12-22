package app.hivo.max

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Bitmap
import android.net.Uri
import android.os.Message
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ProfileStore
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * One account's Max page: a WebView in the account's own profile (cookies, storage, cache, service workers),
 * created with a [MutableContextWrapper] so that it outlives the activity (the app keeps receiving messages
 * while its screen is closed) and moves into a new activity when one starts.
 */
class Page(private val hub: Hub, val account: Account) {
    var web: WebView? = null
        private set
    private val ctx = MutableContextWrapper(hub.app)
    private var guard: ScriptHandler? = null

    /** A background check keeps a sleeping account loaded until this time (elapsedRealtime). */
    var checkingUntil = 0L
    var checkedAt = 0L

    /** The page watchdog (Hub.watchdog), elapsedRealtime: (re)loaded, last sign of life, last asked. */
    var loadedAt = 0L
    var beatAt = 0L
    var pingedAt = 0L

    val asleep get() = web == null

    fun attach(context: Context) {
        ctx.baseContext = context
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature") // profiles only with hub.multiProfile
    fun load(): WebView {
        web?.let { return it }
        val w = WebView(ctx)
        val demo = hub.demo
        if (hub.multiProfile && !demo) {
            ProfileStore.getInstance().getOrCreateProfile(account.profile)
            WebViewCompat.setProfile(w, account.profile)
        }
        w.setBackgroundColor(0)
        w.isVerticalScrollBarEnabled = false
        w.overScrollMode = View.OVER_SCROLL_NEVER
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            // no file:// or content:// pages, no access to the phone's files from a page
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            textZoom = hub.store.settings.textZoom
            // look like the phone's Chrome, not like an app's WebView
            userAgentString = userAgentString.replace("; wv)", ")").replace(Regex(" Version/\\d+(\\.\\d+)*"), "")
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(w.settings, false)
        }
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(w, "hivoMax", Rules.MAX_ORIGINS) { _, message, origin, isMainFrame, _ ->
                if (isMainFrame && origin.toString().trimEnd('/') in Rules.MAX_ORIGINS) {
                    message.data?.let { onMessage(it) }
                }
            }
        }
        web = w
        loadedAt = android.os.SystemClock.elapsedRealtime()
        beatAt = 0
        pingedAt = 0
        installGuard()
        w.webViewClient = Client()
        w.webChromeClient = Chrome()
        w.setDownloadListener { url, _, contentDisposition, mime, _ ->
            hub.downloads.start(this, url, URLUtil.guessFileName(url, contentDisposition, mime), mime)
        }
        w.loadUrl(if (demo) "https://${Rules.ASSETS_HOST}/assets/ui/demo.html#${account.id}" else Rules.START_URL)
        return w
    }

    /** The guard script (assets/guard.js) with this account's choices, before every Max document. */
    fun installGuard() {
        val w = web ?: return
        guard?.remove()
        guard = null
        val script = hub.guardScript(account)
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            guard = WebViewCompat.addDocumentStartJavaScript(w, script, setOf("*"))
        }
    }

    /** New media choices take effect at once in the loaded page (the guard reads them on every query). */
    fun pushMedia() {
        installGuard()
        web?.evaluateJavascript("window.__hvMedia && window.__hvMedia(${hub.mediaJson(account)})", null)
    }

    fun reload() {
        val w = web ?: return
        loadedAt = android.os.SystemClock.elapsedRealtime()
        beatAt = 0
        // a page stuck on about:blank has nothing to reload: load Max again
        if (w.url.isNullOrEmpty() || w.url == "about:blank") w.loadUrl(Rules.START_URL) else w.reload()
    }

    /**
     * Asks the page for a sign of life: a page that shows something answers true. A blank page, one still loading or
     * one whose renderer hangs does not (nothing here depends on Max's chat list: only visible chats are in the DOM).
     */
    fun ping(answer: (Boolean) -> Unit) {
        val w = web ?: return
        pingedAt = android.os.SystemClock.elapsedRealtime()
        w.evaluateJavascript(PING_JS) { r -> if (web === w) answer(r == "true") }
    }

    fun destroy() {
        val w = web ?: return
        web = null
        guard = null
        (w.parent as? android.view.ViewGroup)?.removeView(w)
        w.stopLoading()
        w.loadUrl("about:blank")
        w.destroy()
    }

    private fun onMessage(data: String) {
        val o = try {
            JSONObject(data)
        } catch (_: Exception) {
            return
        }
        when (o.optString("t")) {
            "media-error" -> hub.mediaProblem(account, o.optString("d"), o.optString("e"))
            "media-ok" -> hub.mediaOk(account, o.optString("d"))
            "say" -> hub.onReport(this, o.optString("text"))
            "files-off" -> hub.toast("Файлы отключены в настройках Hivo Max")
            "dl-start", "dl-chunk", "dl-end", "dl-fail" -> hub.downloads.onPageMessage(o)
            "ph-start", "ph-piece", "ph-end", "ph-finish" -> hub.downloads.onPhotoMessage(this, o)
        }
    }

    private inner class Client : WebViewClient() {
        // the app-wide proxy asks for its login (Proxy.kt); anything else asking for one is refused
        override fun onReceivedHttpAuthRequest(view: WebView, handler: android.webkit.HttpAuthHandler, host: String?, realm: String?) {
            val c = hub.proxy.credentialsFor(host)
            if (c != null) handler.proceed(c.first, c.second) else handler.cancel()
        }

        // demo pages come from the app's assets and go nowhere
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (hub.demo && request.url.host == Rules.ASSETS_HOST) hub.assets.shouldInterceptRequest(request.url) else null

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (hub.demo) return true
            val url = request.url.toString()
            return when (Rules.navigation(url)) {
                Rules.Nav.INSIDE -> false
                Rules.Nav.EXTERNAL -> {
                    hub.openExternal(request.url)
                    true
                }
                Rules.Nav.BLOCK -> true
            }
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            // older WebViews without document-start scripts: as early as this API allows
            if (guard == null && url != null && Rules.navigation(url) == Rules.Nav.INSIDE) {
                view.evaluateJavascript(hub.guardScript(account), null)
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // The page's renderer crashed or was killed to free memory: drop this WebView, never the app.
            if (view === web) hub.onPageGone(this@Page)
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onReceivedTitle(view: WebView, title: String?) {
            hub.onTitle(this@Page, title)
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            hub.media.onRequest(this@Page, request)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            hub.media.onCanceled(request)
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
            callback.invoke(origin, false, false)
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            return hub.pickFiles(this@Page, callback, params)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message?) = false

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            hub.showFullscreen(view, callback)
        }

        override fun onHideCustomView() {
            hub.hideFullscreen()
        }

        override fun onConsoleMessage(consoleMessage: ConsoleMessage?) = true
    }

    private companion object {
        const val PING_JS = "(() => { try { const b = document.body; if (location.protocol !== 'https:' || document.readyState === 'loading' || !b) return false; return !!((b.innerText || '').trim() || b.querySelector('svg,canvas,img,video')); } catch (e) { return false; } })()"
    }
}
