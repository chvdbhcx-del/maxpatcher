package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/**
 * «Авто-повтор»: the rules and the memory, a port of the Windows app's hivomax/src/repeat.rs (the same cases in
 * RepeatTest). If we wrote first to a new client and they did not answer within N hours (the chat still holds
 * only our one message), the message goes to the chat once more. Off by default. Pure: unit-tested on the JVM.
 */
object Repeat {
    /** A repeat later than its time (the phone was off) still goes within this of the message. */
    const val LATE_SECS = 3L * 24 * 3600
    const val JOURNAL_MAX = 300
    const val TEXT_MAX = 1000
    val AFTER = listOf(12, 24, 36, 48, 72)
    /** Night: 21:00–09:00 by the phone's clock. */
    const val NIGHT_FROM = 21 * 60
    const val NIGHT_TO = 9 * 60
    /** The user's hands were on the shown account's page less than this ago: wait. */
    const val IDLE_MS = 120_000L
    const val DEFAULT_TEXT = "Здравствуйте! Напомню о своём сообщении выше 🙂"

    class Config(
        var enabled: Boolean = false,
        var afterH: Int = 24,
        var what: String = "same",
        var text: String = DEFAULT_TEXT,
        var night: Boolean = false,
        var dailyLimit: Int = 30,
        val accounts: MutableSet<String> = sortedSetOf(),
        /** When it was last switched on: only messages after this count. */
        var enabledAt: Long = 0,
    ) {
        fun check() {
            if (afterH !in AFTER) afterH = 24
            if (what != "own") what = "same"
            text = text.take(TEXT_MAX)
            dailyLimit = dailyLimit.coerceIn(1, 200)
        }

        fun copy() = Config(enabled, afterH, what, text, night, dailyLimit, accounts.toSortedSet(), enabledAt)

        fun toJson(): JSONObject = JSONObject()
            .put("enabled", enabled).put("after_h", afterH).put("what", what).put("text", text).put("night", night)
            .put("daily_limit", dailyLimit).put("accounts", JSONArray(accounts.toList())).put("enabled_at", enabledAt)

        companion object {
            fun fromJson(o: JSONObject?): Config {
                val d = Config()
                if (o == null) return d
                return Config(
                    enabled = o.optBoolean("enabled", d.enabled),
                    afterH = o.optInt("after_h", d.afterH),
                    what = o.optString("what", d.what),
                    text = o.optString("text", d.text),
                    night = o.optBoolean("night", d.night),
                    dailyLimit = o.optInt("daily_limit", d.dailyLimit),
                    accounts = strings(o.optJSONArray("accounts")).toSortedSet(),
                    enabledAt = o.optLong("enabled_at", 0),
                ).also { it.check() }
            }
        }
    }

    /** A chat waiting for its repeat. */
    class Track(
        var name: String = "",
        var text: String = "",
        var media: String = "",
        /** Our message, unix seconds. */
        var sentAt: Long = 0,
        /** Absent from the page's data since (it may be unloaded): dropped after LATE_SECS. */
        var missingSince: Long = 0,
    ) {
        fun toJson(): JSONObject = JSONObject().put("name", name).put("text", text).put("media", media)
            .put("sent_at", sentAt).put("missing_since", missingSince)

        companion object {
            fun fromJson(o: JSONObject) = Track(
                o.optString("name"), o.optString("text"), o.optString("media"), o.optLong("sent_at"), o.optLong("missing_since"),
            )
        }
    }

    class Entry(val at: Long, val account: String, val chat: String, val text: String, val result: String, val note: String) {
        fun toJson(): JSONObject = JSONObject().put("at", at).put("account", account).put("chat", chat).put("text", text)
            .put("result", result).put("note", note)

        companion object {
            fun fromJson(o: JSONObject) = Entry(
                o.optLong("at"), o.optString("account"), o.optString("chat"), o.optString("text"), o.optString("result"), o.optString("note"),
            )
        }
    }

    class Book(
        var config: Config = Config(),
        /** account → chat key → track */
        val waiting: MutableMap<String, MutableMap<String, Track>> = sortedMapOf(),
        /** account → chat key → when it was settled (never again for this chat) */
        val done: MutableMap<String, MutableMap<String, Long>> = sortedMapOf(),
        /** account → send times (the daily limit) */
        val sent: MutableMap<String, MutableList<Long>> = sortedMapOf(),
        val journal: ArrayDeque<Entry> = ArrayDeque(),
    ) {
        fun log(at: Long, account: String, chat: String, text: String, result: String, note: String) {
            journal.addLast(
                Entry(
                    at, account, chat.take(80),
                    text.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ").take(160),
                    result, note.take(300),
                ),
            )
            while (journal.size > JOURNAL_MAX) journal.removeFirst()
        }

        fun toJson(): JSONObject {
            val w = JSONObject()
            for ((id, m) in waiting) w.put(id, JSONObject().also { o -> m.forEach { (k, t) -> o.put(k, t.toJson()) } })
            val d = JSONObject()
            for ((id, m) in done) d.put(id, JSONObject().also { o -> m.forEach { (k, t) -> o.put(k, t) } })
            val s = JSONObject()
            for ((id, l) in sent) s.put(id, JSONArray(l))
            return JSONObject().put("config", config.toJson()).put("waiting", w).put("done", d).put("sent", s)
                .put("journal", JSONArray(journal.map { it.toJson() }))
        }

        companion object {
            fun fromJson(o: JSONObject): Book {
                val b = Book(Config.fromJson(o.optJSONObject("config")))
                o.optJSONObject("waiting")?.let { w ->
                    for (id in w.keys()) {
                        val m = w.optJSONObject(id) ?: continue
                        b.waiting[id] = m.keys().asSequence().mapNotNull { k -> m.optJSONObject(k)?.let { k to Track.fromJson(it) } }
                            .toMap(sortedMapOf())
                    }
                }
                o.optJSONObject("done")?.let { d ->
                    for (id in d.keys()) {
                        val m = d.optJSONObject(id) ?: continue
                        b.done[id] = m.keys().asSequence().map { k -> k to m.optLong(k) }.toMap(sortedMapOf())
                    }
                }
                o.optJSONObject("sent")?.let { s ->
                    for (id in s.keys()) {
                        val a = s.optJSONArray(id) ?: continue
                        b.sent[id] = (0 until a.length()).map { a.optLong(it) }.toMutableList()
                    }
                }
                o.optJSONArray("journal")?.let { j ->
                    for (i in 0 until j.length()) j.optJSONObject(i)?.let { b.journal.addLast(Entry.fromJson(it)) }
                }
                return b
            }
        }
    }

    /** A private chat of the page whose messages are all ours (repeat.js 'scan'). */
    class Cand(val key: String, val name: String, val outN: Int, val inN: Int, val firstT: Long, val text: String, val media: String) {
        companion object {
            fun list(a: JSONArray?): List<Cand> = (0 until (a?.length() ?: 0)).mapNotNull { i ->
                a!!.optJSONObject(i)?.let {
                    Cand(it.optString("key"), it.optString("name"), it.optInt("out_n"), it.optInt("in_n"), it.optLong("first_t"),
                        it.optString("text"), it.optString("media"))
                }
            }
        }
    }

    /** The counts of a chat already waiting, as the page sees them now. */
    class Tracked(val inN: Int, val outN: Int) {
        companion object {
            fun map(o: JSONObject?): Map<String, Tracked> {
                if (o == null) return emptyMap()
                return o.keys().asSequence().mapNotNull { k -> o.optJSONObject(k)?.let { k to Tracked(it.optInt("in_n"), it.optInt("out_n")) } }.toMap()
            }
        }
    }

    fun dueAt(t: Track, c: Config) = t.sentAt + c.afterH * 3600L

    fun isNight(clock: Int) = clock !in NIGHT_TO until NIGHT_FROM

    fun sentInDay(log: List<Long>, now: Long) = log.count { now - it in 0 until 86_400 || it > now }

    /** What goes to the chat: our text, or the reminder (also for a photo or file without a caption). */
    fun textFor(t: Track, c: Config): String = if (c.what == "own" || t.text.isBlank()) c.text.trim() else t.text

    /**
     * Folds one scan of an account into the book: new chats start waiting, answered / rewritten / lost ones leave.
     * Returns the journal lines to add: (chat, result, note).
     */
    fun fold(book: Book, id: String, chats: List<Cand>, tracked: Map<String, Tracked>, now: Long): List<Triple<String, String, String>> {
        val since = book.config.enabledAt
        val lines = ArrayList<Triple<String, String, String>>()
        val done = book.done.getOrPut(id) { sortedMapOf() }
        val waiting = book.waiting.getOrPut(id) { sortedMapOf() }
        for (c in chats) {
            if (c.outN == 1 && c.inN == 0 && c.firstT >= since && c.firstT > 0 && c.key !in done && c.key !in waiting) {
                waiting[c.key] = Track(c.name, c.text, c.media, c.firstT, 0)
            }
        }
        val settled = ArrayList<String>()
        for ((key, t) in waiting) {
            val s = tracked[key]
            when {
                s != null && s.inN > 0 -> {
                    lines += Triple(t.name, "replied", "Клиент ответил — повтор не нужен.")
                    settled += key
                }
                s != null && s.outN >= 2 -> {
                    lines += Triple(t.name, "own", "Вы написали в чат ещё раз сами — повтор отменён.")
                    settled += key
                }
                s != null -> t.missingSince = 0
                t.missingSince == 0L -> t.missingSince = now
                now - t.missingSince > LATE_SECS -> settled += key
            }
        }
        for (k in settled) {
            waiting.remove(k)
            done[k] = now
        }
        // forget settled chats after 60 days (the message is long out of the «only ours» window)
        done.entries.removeAll { now - it.value >= 60L * 86_400 }
        return lines
    }

    /** "3 ч 12 мин" — the time left. */
    fun left(secs: Long): String {
        val s = secs.coerceAtLeast(0)
        val h = s / 3600
        val m = (s % 3600) / 60
        return when {
            h == 0L && m == 0L -> "меньше минуты"
            h == 0L -> "$m мин"
            else -> "$h ч $m мин"
        }
    }

    private fun strings(a: JSONArray?): List<String> = (0 until (a?.length() ?: 0)).mapNotNull { a!!.optString(it).takeIf { s -> s.isNotEmpty() } }
}
