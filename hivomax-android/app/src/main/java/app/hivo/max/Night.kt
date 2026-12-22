package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/**
 * «Автоответ в нерабочее время», a port of the Windows app's hivomax/src/night.rs (the same cases in NightTest):
 * from «с» till «до» (19:00–09:00 by default, Kyiv time), when a person writes to an account in a private chat and
 * the manager is not in Hivo Max, a ready text goes to that chat once per night. No AI and no key: the same watcher
 * and send step as «Автоответы» ([AiEngine] drives it, this file holds the settings and the rules).
 *
 * «Менеджер не в сети» on a phone = Hivo Max has not been on screen with someone touching it for `away_min`
 * minutes (another app in front, the screen off, or nobody touched it). `away_min` = 0: answer in these hours always.
 */
object Night {
    const val DEFAULT_TEXT = "Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}."
    /** The choices of «менеджер не в сети», minutes (0 = always in these hours). */
    val AWAY = listOf(0, 5, 10, 15, 30, 60)
    const val TEXT_MAX = 1000
    /** Only a message this recent by the page's clock gets the reply: unread ones from the day are the manager's. */
    const val FRESH_MIN = 60
    /** Someone touched the screen this recently: the person is in the app. */
    const val INPUT_MS = 60_000L

    enum class Zone(val id: String) {
        /** Europe/Kyiv: UTC+2, summer UTC+3 (EU rules). */
        KYIV("kyiv"),
        /** Europe/Moscow: UTC+3 all year. */
        MOSCOW("moscow");

        /** Minutes east of UTC at `utc` (unix seconds). */
        fun offsetMin(utc: Long): Long = when {
            this == MOSCOW -> 180
            euSummer(utc) -> 180
            else -> 120
        }

        companion object {
            fun of(s: String?) = entries.firstOrNull { it.id == s } ?: KYIV
        }
    }

    /** Days since 1970-01-01 of a date (proleptic Gregorian; H. Hinnant's algorithm). */
    fun daysFromCivil(y0: Long, m: Int, d: Int): Long {
        val y = if (m <= 2) y0 - 1 else y0
        val era = Math.floorDiv(y, 400L)
        val yoe = y - era * 400
        val mp = (m + 9) % 12
        val doy = (153L * mp + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }

    fun yearOfDays(z0: Long): Long {
        val z = z0 + 719_468
        val era = Math.floorDiv(z, 146_097L)
        val doe = z - era * 146_097
        val yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val m = if (mp < 10) mp + 3 else mp - 9
        return yoe + era * 400 + if (m <= 2) 1 else 0
    }

    /** The last Sunday of month `m` (3 or 10), in days since 1970. */
    private fun lastSunday(y: Long, m: Int): Long {
        val last = daysFromCivil(y, m + 1, 1) - 1
        return last - Math.floorMod(last + 4, 7L)
    }

    /** EU summer time: from the last Sunday of March 01:00 UTC to the last Sunday of October 01:00 UTC. */
    fun euSummer(utc: Long): Boolean {
        val y = yearOfDays(Math.floorDiv(utc, 86_400L))
        val start = lastSunday(y, 3) * 86_400 + 3600
        val end = lastSunday(y, 10) * 86_400 + 3600
        return utc in start until end
    }

    /** Minutes since 1970 on the zone's clock. */
    fun localMin(zone: Zone, utc: Long) = Math.floorDiv(utc, 60L) + zone.offsetMin(utc)

    /**
     * Inside the window from `from` till `to` (minutes since midnight; `from` = `to` = all day): the day number on
     * which this night began (the key of «once per night»), or null.
     */
    fun windowKey(from: Int, to: Int, local: Long): Long? {
        val m = Math.floorMod(local, 1440L).toInt()
        val inside = when {
            from == to -> true
            from < to -> m >= from && m < to
            else -> m >= from || m < to
        }
        return if (inside) Math.floorDiv(local - from, 1440L) else null
    }

    /** «9:5» → «09:05», or null when it is no time. */
    fun cleanTime(s: String): String? = AutoReply.parseHm(s)?.let { hm(it) }

    private fun hm(m: Int) = "%02d:%02d".format(m / 60, m % 60)

    class Config(
        var enabled: Boolean = false,
        var from: String = "19:00",
        var to: String = "09:00",
        var zone: Zone = Zone.KYIV,
        var awayMin: Int = 10,
        var text: String = DEFAULT_TEXT,
        val accounts: MutableSet<String> = sortedSetOf(),
        /** Account → its own text instead of `text`. */
        val texts: MutableMap<String, String> = sortedMapOf(),
    ) {
        /** Checks and trims what the settings page sent; an error text for a bad time. */
        fun clean(): Config {
            val f = AutoReply.parseHm(from) ?: throw IllegalArgumentException("Время «с» — в виде 19:00")
            val t = AutoReply.parseHm(to) ?: throw IllegalArgumentException("Время «до» — в виде 09:00")
            val own = texts.mapValues { it.value.trim().take(TEXT_MAX) }.filterValues { it.isNotEmpty() }
            return Config(
                enabled, hm(f), hm(t), zone, if (awayMin in AWAY) awayMin else 10,
                text.trim().take(TEXT_MAX).ifEmpty { DEFAULT_TEXT }, accounts.toSortedSet(), own.toSortedMap(),
            )
        }

        private fun minutes() = (AutoReply.parseHm(from) ?: (19 * 60)) to (AutoReply.parseHm(to) ?: (9 * 60))

        /** The night's key if `utc` falls in the window. */
        fun keyAt(utc: Long): Long? {
            val (f, t) = minutes()
            return windowKey(f, t, localMin(zone, utc))
        }

        /** The text for this account, {с} and {до} filled in. */
        fun textFor(account: String) = (texts[account] ?: text).replace("{с}", from).replace("{до}", to)

        fun toJson(): JSONObject = JSONObject().put("enabled", enabled).put("from", from).put("to", to).put("zone", zone.id)
            .put("away_min", awayMin).put("text", text).put("accounts", JSONArray(accounts.toList()))
            .put("texts", JSONObject().also { o -> texts.forEach { (k, v) -> o.put(k, v) } })

        companion object {
            fun fromJson(o: JSONObject?): Config {
                if (o == null) return Config()
                val acc = o.optJSONArray("accounts")
                val tx = o.optJSONObject("texts")
                return Config(
                    o.optBoolean("enabled"), o.optString("from", "19:00"), o.optString("to", "09:00"), Zone.of(o.optString("zone")),
                    o.optInt("away_min", 10), o.optString("text", DEFAULT_TEXT),
                    (0 until (acc?.length() ?: 0)).mapNotNull { acc!!.optString(it).takeIf { s -> s.isNotEmpty() } }.toSortedSet(),
                    tx?.keys()?.asSequence()?.associateWith { tx.optString(it) }?.toSortedMap() ?: sortedMapOf(),
                )
            }
        }
    }

    sealed class Decision {
        object Reply : Decision()
        /** Not a private chat: remembered, never opened again. */
        object Group : Decision()
        /** The manager wrote in this chat by hand lately: they are there, quiet for an hour. */
        object OperatorPause : Decision()
        data class Skip(val why: String) : Decision()
        /** Not answered, and this message counts as dealt with (the chat is not opened again for it). */
        data class Done(val why: String) : Decision()
    }

    /** Whether the ready text goes to this chat now. [night] is this night's key ([windowKey]). */
    fun decide(rec: AutoReply.ChatRec?, kind: String, msgs: List<Ai.ChatMsg>, now: Long, clock: Int?, night: Long): Decision {
        if (kind != "private") return Decision.Group
        if (rec != null) {
            if (rec.group) return Decision.Group
            if (rec.stopped != null) return Decision.Skip("в этом чате ответы отключены")
            if (rec.pausedUntil > now) return Decision.Skip("чат на паузе")
        }
        val lastIn = msgs.lastOrNull { !it.out } ?: return Decision.Skip("собеседник ничего не писал")
        if (AutoReply.operatorWrote(rec, msgs, clock)) return Decision.OperatorPause
        if (msgs.lastOrNull()?.out == true) return Decision.Skip("последнее сообщение уже ваше")
        if (rec?.night == night) return Decision.Done("этой ночью уже отвечали")
        if (rec != null && rec.lastIn == AutoReply.hash(lastIn.text)) return Decision.Skip("на это сообщение уже ответили")
        // a time the page shows: only a fresh message; «вчера», a date: old
        val t = lastIn.t.trim()
        if (t.isNotEmpty() && !AutoReply.recentByClock(t, clock, FRESH_MIN)) return Decision.Done("сообщение пришло раньше, днём")
        return Decision.Reply
    }
}
