package app.hivo.max

import org.json.JSONObject

/**
 * Напоминания по чату, as on Windows (remind.rs) and in Hivogram and Hivo Space: a chat's reminder (labels.js keeps
 * it in the chat's record: `remind: {at, text}`) becomes a notification at its time, once. The page reports its
 * records after every change (Hub.meta), so a reminder fires even when its account sleeps.
 */
object Remind {
    /** a reminder older than this (the phone was off) is not shown any more */
    const val STALE_MS = 7L * 24 * 3600 * 1000

    data class Due(val key: String, val account: String, val chat: String, val text: String)

    /** Reminders due at [now] that were not shown yet; [told] = "<account>|<chat key>|<at>" → when shown. */
    fun due(meta: Map<String, JSONObject>, told: Map<String, Long>, now: Long): List<Due> {
        val out = mutableListOf<Due>()
        for ((account, m) in meta) {
            val chats = m.optJSONObject("chats") ?: continue
            for (key in chats.keys()) {
                val r = chats.optJSONObject(key) ?: continue
                val rem = r.optJSONObject("remind") ?: continue
                if (!rem.has("at")) continue
                val at = rem.optDouble("at", -1.0).takeIf { !it.isNaN() }?.coerceAtLeast(0.0)?.toLong() ?: continue
                if (at > now || now - at > STALE_MS) continue
                val k = "$account|$key|$at"
                if (told.containsKey(k)) continue
                out += Due(k, account, r.optString("name").take(300), rem.optString("text").take(300))
            }
        }
        return out
    }

    /** Keeps only the shown marks of the last week. */
    fun prune(told: MutableMap<String, Long>, now: Long) {
        told.entries.removeAll { now - it.value > STALE_MS }
    }
}
