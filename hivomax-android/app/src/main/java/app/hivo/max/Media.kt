package app.hivo.max

import android.Manifest
import android.webkit.PermissionRequest

/**
 * Microphone and camera for Max calls and voice messages, per account (Settings → «Звонки и микрофон»):
 * «Разрешить» grants at once, «Запретить» refuses, «Спрашивать» shows a Hivo Max prompt. Android's own
 * permission is asked only when an account actually needs the device. Everything else a page may ask for
 * (protected media ids, MIDI) is refused.
 */
class Media(private val hub: Hub) {
    private val pending = mutableSetOf<PermissionRequest>()

    fun onRequest(page: Page, request: PermissionRequest) {
        val origin = request.origin
        if (origin.scheme != "https" || !Rules.hostAllowed(origin.host)) {
            request.deny()
            return
        }
        val a = page.account
        val asked = request.resources.filter {
            it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
        }
        if (asked.isEmpty()) {
            request.deny()
            return
        }
        fun choice(r: String) = if (r == PermissionRequest.RESOURCE_VIDEO_CAPTURE) a.camera else a.mic
        val blocked = asked.filter { choice(it) == Access.BLOCK }
        val allowed = asked.filter { choice(it) == Access.ALLOW }
        val ask = asked.filter { choice(it) == Access.ASK }
        val activity = hub.activity
        if (blocked.isNotEmpty() && blocked.size == asked.size) {
            request.deny()
            return
        }
        pending.add(request)
        if (ask.isEmpty() || activity == null || a.id != hub.store.active) {
            if (ask.isNotEmpty() && allowed.isEmpty()) {
                finish(request, emptyList())
            } else {
                grantWithAndroid(request, allowed)
            }
            return
        }
        activity.askMedia(a, ask.map { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }) { yes, always ->
            if (always) {
                if (ask.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) a.mic = if (yes) Access.ALLOW else Access.BLOCK
                if (ask.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) a.camera = if (yes) Access.ALLOW else Access.BLOCK
                hub.save()
                hub.pages[a.id]?.pushMedia()
                hub.changed()
            }
            grantWithAndroid(request, if (yes) allowed + ask else allowed)
        }
    }

    fun onCanceled(request: PermissionRequest) {
        pending.remove(request)
    }

    /** Asks Android for the devices not granted to the app yet, then grants what both allow. */
    private fun grantWithAndroid(request: PermissionRequest, resources: List<String>) {
        if (resources.isEmpty()) {
            finish(request, emptyList())
            return
        }
        val perms = resources.map {
            if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) Manifest.permission.CAMERA else Manifest.permission.RECORD_AUDIO
        }
        val missing = perms.filter { !hub.hasPermission(it) }
        val activity = hub.activity
        if (missing.isEmpty()) {
            finish(request, resources)
        } else if (activity == null) {
            finish(request, resources.filterIndexed { i, _ -> hub.hasPermission(perms[i]) })
        } else {
            activity.requestAndroidPermissions(missing) {
                finish(request, resources.filterIndexed { i, _ -> hub.hasPermission(perms[i]) })
                hub.pages.values.forEach { p -> p.pushMedia() }
                hub.changed()
            }
        }
    }

    private fun finish(request: PermissionRequest, resources: List<String>) {
        if (!pending.remove(request)) return
        if (resources.isEmpty()) request.deny() else request.grant(resources.toTypedArray())
    }
}
