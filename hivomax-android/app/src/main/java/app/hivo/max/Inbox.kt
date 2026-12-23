package app.hivo.max

import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject

/**
 * «Входящие»: one list of the chats that need an answer in all loaded accounts — unread ones and ones marked with
 * a status or a label (hivomax/src/labels.js in each Max page answers `window.__hvInboxScan()`). The same as
 * the Windows app's hivomax/src/inbox.rs, except that a phone asks the pages only while the list is on screen
 * (the page hivomax/ui/inbox.js asks every 5 s), straight through evaluateJavascript.
 */
class Inbox(private val hub: Hub) {
    private val main = Handler(Looper.getMainLooper())

    /** Asks every loaded page, then answers with inbox::View {accounts, rows} on the main thread. */
    fun get(reply: (JSONObject) -> Unit) {
        val accounts = hub.store.accounts.filter { hub.store.groups.shows(it.id) }
        val loaded = accounts.filter { hub.pages[it.id]?.web != null }
        val got = LinkedHashMap<String, List<JSONObject>>()
        var left = loaded.size
        var done = false
        fun finish() {
            if (done) return
            done = true
            val acc = JSONArray()
            for (a in accounts) {
                acc.put(JSONObject().put("id", a.id).put("name", a.name).put("color", a.color).put("on", loaded.any { it.id == a.id }))
            }
            reply(JSONObject().put("accounts", acc).put("rows", JSONArray(merge(loaded.mapNotNull { a -> got[a.id]?.let { a.id to it } })))
                .put("statuses", hub.ownStatuses() ?: JSONObject.NULL))
        }
        if (loaded.isEmpty()) return finish()
        // a page that does not answer in 3 s is left out of this round
        main.postDelayed({ finish() }, 3000)
        for (a in loaded) {
            val w = hub.pages[a.id]?.web
            if (w == null) {
                if (--left == 0) finish()
                continue
            }
            w.evaluateJavascript(SCAN_JS) { v ->
                parse(unquote(v))?.let { got[a.id] = it }
                if (--left == 0) finish()
            }
        }
    }

    /** A tap on a row: show the account, then open the chat in it once its page can. */
    fun go(id: String, key: String): String? {
        if (hub.store.account(id) == null) return "нет такого аккаунта"
        hub.activity?.closeSettings()
        hub.select(id)
        val script = "window.__hvOpenChat && window.__hvOpenChat(${JSONObject.quote(key)})"
        // the page may be waking up: a few tries (opening an open chat again changes nothing)
        for (wait in longArrayOf(150, 950, 3450)) {
            main.postDelayed({ hub.pages[id]?.web?.evaluateJavascript(script, null) }, wait)
        }
        return null
    }

    /** «Прочитано» / «Отложить на 1 ч» / «Вернуть» / a status («status:<id>», empty = none) for chats of one account (labels.js, __hvChatsAct). */
    fun act(id: String, chats: JSONArray, what: String): String? {
        if (!ACT.matches(what)) return "неизвестное действие"
        val w = hub.pages[id]?.web ?: return "Аккаунт спит: откройте его"
        w.evaluateJavascript("window.__hvChatsAct && window.__hvChatsAct($chats, '$what')", null)
        return null
    }

    companion object {
        /** up to 60 chats that wait and 60 more for «Все чаты» (labels.js) */
        const val ROWS_MAX = 120
        /**
         * The user names the statuses, so an id is any short word that comes with a name; a page from before that
         * sends only the four first ids (labels.js).
         */
        private val FIRST_STATUSES = setOf("urgent", "new", "work", "wait", "done")
        private val ACT = Regex("^(read|later|back|status:[a-z0-9]{0,16})$")
        private val STATUS = Regex("^[a-z0-9]{1,16}$")
        private const val SCAN_JS = "(() => { try { return window.__hvInboxScan ? JSON.stringify(window.__hvInboxScan()) : null; } catch (e) { return null; } })()"
        private val COLOR = Regex("^#[0-9a-fA-F]{6}$")

        /** evaluateJavascript gives a JSON string literal (or null): the text inside it. */
        fun unquote(v: String?): String? {
            if (v == null || v == "null") return null
            return runCatching { JSONArray("[$v]").getString(0) }.getOrNull()
        }

        /** A page's answer, cleaned as on Windows (inbox::parse). */
        fun parse(json: String?): List<JSONObject>? {
            val a = runCatching { JSONArray(json ?: return null) }.getOrNull() ?: return null
            val out = ArrayList<JSONObject>()
            for (i in 0 until a.length()) {
                if (out.size >= ROWS_MAX) break
                val r = a.optJSONObject(i) ?: continue
                val key = r.optString("key")
                if (key.isEmpty() || key.length > 200) continue
                val labels = JSONArray()
                r.optJSONArray("labels")?.let { l ->
                    for (j in 0 until minOf(l.length(), 6)) {
                        val x = l.optJSONObject(j) ?: continue
                        val c = x.optString("color")
                        labels.put(JSONObject().put("name", x.optString("name").take(24)).put("color", if (COLOR.matches(c)) c else "#546e7a"))
                    }
                }
                val status = r.optString("status")
                out += JSONObject().put("key", key).put("name", r.optString("name").take(80))
                    .put("unread", r.optLong("unread").coerceIn(0, 9999)).put("last", r.optString("last").take(120))
                    .put("t", r.optLong("t")).put("status", if (status in FIRST_STATUSES || r.optString("sn").isNotEmpty() && STATUS.matches(status)) status else "")
                    .put("sn", r.optString("sn").take(24)).put("sc", r.optString("sc").takeIf { COLOR.matches(it) } ?: "").put("si", r.optInt("si"))
                    .put("labels", labels)
                    .put("note", r.optBoolean("note")).put("nt", r.optString("nt").take(80)).put("rem", r.optLong("rem"))
                    // waits for an answer: in «Входящие»; false = only in «Все чаты» (an older page sends only waiting chats)
                    .put("w", r.optBoolean("w", true)).put("z", r.optBoolean("z"))
            }
            return out
        }

        /** All accounts' rows in one list, newest first (inbox::merge); each row gets its account. */
        fun merge(byAccount: List<Pair<String, List<JSONObject>>>): List<JSONObject> =
            byAccount.flatMap { (id, rows) -> rows.map { JSONObject(it.toString()).put("account", id) } }
                .sortedWith(compareByDescending<JSONObject> { it.optLong("t") }.thenBy { it.optString("name") })
    }
}
