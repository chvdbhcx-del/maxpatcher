package app.hivo.max

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.webkit.CookieManager
import androidx.core.net.toUri
import androidx.webkit.ProfileStore
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.util.Base64

/**
 * Files saved from Max go only to «Загрузки/Hivo Max» (Android 10+; on older phones to the app's own folder,
 * since the app has no storage permission). The page never chooses the path; names are cleaned, nothing is
 * overwritten. https files go through Android's download manager with the account's cookies; blob: files
 * (made in the page) are read by a short script in that page and streamed here in chunks.
 */
class Downloads(private val hub: Hub) {
    private class Pending(val name: String, val mime: String, val uri: Uri?, val file: File?, val out: OutputStream, var written: Long = 0)

    private val pending = HashMap<String, Pending>()

    fun start(page: Page, url: String, name: String, mime: String?) {
        val fileName = Rules.safeFileName(name)
        when {
            // a photo about to be saved as webp or as an error page: photos.js saves it as jpg instead
            PhotoFiles.wantsNormal(url, mime) ->
                page.web?.evaluateJavascript("window.__hvPhotos && window.__hvPhotos.save(${JSONObject.quote(url)})", null)
            url.startsWith("blob:") -> readBlob(page, url, fileName)
            url.startsWith("https://") -> viaManager(page, url, fileName, mime)
            else -> hub.toast("Этот файл нельзя скачать")
        }
    }

    @SuppressLint("RequiresFeature") // only with hub.multiProfile
    private fun viaManager(page: Page, url: String, name: String, mime: String?) {
        val cookies = if (hub.multiProfile) {
            ProfileStore.getInstance().getProfile(page.account.profile)?.cookieManager?.getCookie(url)
        } else {
            CookieManager.getInstance().getCookie(url)
        }
        val req = DownloadManager.Request(url.toUri())
            .setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .addRequestHeader("User-Agent", page.web?.settings?.userAgentString ?: "")
        if (cookies != null) req.addRequestHeader("Cookie", cookies)
        if (mime != null) req.setMimeType(mime)
        if (Build.VERSION.SDK_INT >= 29) {
            req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "$FOLDER/$name")
        } else {
            req.setDestinationInExternalFilesDir(hub.app, Environment.DIRECTORY_DOWNLOADS, name)
        }
        try {
            hub.app.getSystemService(DownloadManager::class.java).enqueue(req)
            hub.toast("Скачивается: $name")
        } catch (e: Exception) {
            hub.toast("Не удалось скачать: ${e.message}")
        }
    }

    private fun readBlob(page: Page, url: String, name: String) {
        val js = """
            (async (u, name) => {
              const post = (m) => window.hivoMax && window.hivoMax.postMessage(JSON.stringify(m));
              const id = Math.random().toString(36).slice(2);
              try {
                const b = await (await fetch(u)).blob();
                if (b.size > $MAX_BYTES) { post({ t: 'dl-fail', id, name, e: 'too-big' }); return; }
                post({ t: 'dl-start', id, name, mime: b.type || '', size: b.size });
                const CH = 393216;
                for (let o = 0; o < b.size; o += CH) {
                  const buf = new Uint8Array(await b.slice(o, o + CH).arrayBuffer());
                  let s = '';
                  for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
                  post({ t: 'dl-chunk', id, data: btoa(s) });
                }
                post({ t: 'dl-end', id });
              } catch (e) { post({ t: 'dl-fail', id, name }); }
            })(${JSONObject.quote(url)}, ${JSONObject.quote(name)});
        """.trimIndent()
        page.web?.evaluateJavascript(js, null)
    }

    fun onPageMessage(o: JSONObject) {
        val id = o.optString("id").takeIf { it.isNotEmpty() && it.length <= 16 } ?: return
        when (o.optString("t")) {
            "dl-start" -> {
                if (pending.size >= 8 || pending.containsKey(id)) return
                val name = Rules.safeFileName(o.optString("name"))
                val mime = o.optString("mime").takeIf { Regex("^[\\w.+-]+/[\\w.+-]+$").matches(it) } ?: "application/octet-stream"
                pending[id] = open(name, mime) ?: run { hub.toast("Не удалось сохранить $name"); return }
            }
            "dl-chunk" -> {
                val p = pending[id] ?: return
                try {
                    val bytes = Base64.getDecoder().decode(o.optString("data"))
                    p.written += bytes.size
                    if (p.written > MAX_BYTES) throw IllegalStateException("too big")
                    p.out.write(bytes)
                } catch (_: Exception) {
                    fail(id)
                }
            }
            "dl-end" -> {
                val p = pending.remove(id) ?: return
                try {
                    p.out.close()
                    if (p.uri != null && Build.VERSION.SDK_INT >= 29) {
                        hub.app.contentResolver.update(p.uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                    }
                    saved(p)
                } catch (_: Exception) {
                    hub.toast("Не удалось сохранить ${p.name}")
                }
            }
            "dl-fail" -> {
                fail(id)
                hub.toast("Не удалось скачать ${Rules.safeFileName(o.optString("name"))}")
            }
        }
    }

    private fun fail(id: String) {
        val p = pending.remove(id) ?: return
        runCatching { p.out.close() }
        if (p.uri != null) runCatching { hub.app.contentResolver.delete(p.uri, null, null) }
        p.file?.delete()
    }

    // ---------- photos.js: jpg / png / gif in pieces, the same messages as on Windows (hivomax/src/photos.rs) ----------

    private val photos = PhotoFiles()

    fun onPhotoMessage(page: Page, o: JSONObject) {
        val id = o.optString("id")
        when (o.optString("t")) {
            "ph-start" -> if (!photos.start(page.account.id, id, o.optString("name"), o.optString("dir"), o.optInt("size"))) answer(page, id, false)
            "ph-piece" -> if (!photos.piece(page.account.id, id, o.optString("data"))) answer(page, id, false)
            "ph-end" -> {
                val f = photos.end(page.account.id, id) ?: return answer(page, id, false)
                Thread {
                    val ok = savePhoto(f)
                    page.web?.post { answer(page, id, ok) }
                }.start()
            }
            "ph-finish" -> {
                val where = if (Build.VERSION.SDK_INT >= 29) "Загрузки/$FOLDER" else "папку приложения"
                hub.toast("Фото сохранены в $where/${Rules.safeFileName(o.optString("dir"))}")
            }
        }
    }

    private fun answer(page: Page, id: String, ok: Boolean) {
        if (PhotoFiles.goodId(id)) page.web?.evaluateJavascript("window.__hvPhotos && window.__hvPhotos.done('$id', $ok)", null)
    }

    private fun savePhoto(f: PhotoFiles.Done): Boolean {
        val p = open(f.name, f.mime, f.dir) ?: return false
        return try {
            p.out.use { it.write(f.bytes) }
            if (p.uri != null && Build.VERSION.SDK_INT >= 29) {
                hub.app.contentResolver.update(p.uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            }
            true
        } catch (_: Exception) {
            if (p.uri != null) runCatching { hub.app.contentResolver.delete(p.uri, null, null) }
            p.file?.delete()
            false
        }
    }

    /** [sub]: a folder inside «Загрузки/Hivo Max» (a chat's photos), or empty. */
    private fun open(name: String, mime: String, sub: String = ""): Pending? = try {
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER" + if (sub.isEmpty()) "" else "/$sub")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = hub.app.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
            Pending(name, mime, uri, null, hub.app.contentResolver.openOutputStream(uri)!!)
        } else {
            val dir = hub.app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)!!.let { if (sub.isEmpty()) it else File(it, sub) }.also { it.mkdirs() }
            var f = File(dir, name)
            var i = 1
            while (f.exists()) {
                val dot = name.lastIndexOf('.')
                f = File(dir, if (dot > 0) "${name.substring(0, dot)} ($i)${name.substring(dot)}" else "$name ($i)")
                i++
            }
            Pending(name, mime, null, f, f.outputStream())
        }
    } catch (_: Exception) {
        null
    }

    /** A file the app made itself (the broadcast's report): saved like a download; returns where, for the page. */
    fun saveBytes(name: String, mime: String, bytes: ByteArray): String? {
        val p = open(Rules.safeFileName(name), mime) ?: return null
        return try {
            p.out.use { it.write(bytes) }
            if (p.uri != null && Build.VERSION.SDK_INT >= 29) {
                hub.app.contentResolver.update(p.uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            }
            saved(p, quiet = true)
            (if (Build.VERSION.SDK_INT >= 29) "Загрузки/$FOLDER/" else "папку приложения/") + (p.file?.name ?: p.name)
        } catch (_: Exception) {
            if (p.uri != null) runCatching { hub.app.contentResolver.delete(p.uri, null, null) }
            p.file?.delete()
            null
        }
    }

    private fun saved(p: Pending, quiet: Boolean = false) {
        val where = if (Build.VERSION.SDK_INT >= 29) "Загрузки/$FOLDER" else "папку приложения"
        val nm = hub.app.getSystemService(NotificationManager::class.java)
        val view = p.uri?.let {
            PendingIntent.getActivity(
                hub.app, it.hashCode(),
                Intent(Intent.ACTION_VIEW).setDataAndType(it, p.mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE,
            )
        }
        val ok = Build.VERSION.SDK_INT < 33 || hub.hasPermission(android.Manifest.permission.POST_NOTIFICATIONS)
        if (ok) {
            val b = Notification.Builder(hub.app, Hub.CH_FILES)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(p.name)
                .setContentText("Сохранено в $where")
                .setAutoCancel(true)
            if (view != null) b.setContentIntent(view)
            nm.notify(p.name.hashCode(), b.build())
        }
        if (!quiet) hub.toast("Сохранено в $where: ${p.name}")
    }

    companion object {
        const val FOLDER = "Hivo Max"
        private const val MAX_BYTES = 512L * 1024 * 1024
    }
}
