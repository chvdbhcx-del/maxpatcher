package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/** One group of accounts (hivomax/src/groups.rs, the same fields and rules). */
class Group(
    val id: String,
    val name: String,
    val color: String,
    val accounts: MutableList<String> = mutableListOf(),
    /** Off: no notifications of new messages from its accounts. */
    val notify: Boolean = true,
    /** Its own quiet hours in place of the common ones. */
    val quiet: Boolean = false,
    val quietFrom: String = "22:00",
    val quietTo: String = "08:00",
) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("name", name).put("color", color)
        .put("accounts", JSONArray(accounts.toList())).put("notify", notify)
        .put("quiet", quiet).put("quiet_from", quietFrom).put("quiet_to", quietTo)
}

/**
 * «Группы аккаунтов»: named sets of accounts. The one picked on the strip leaves only its accounts there and in
 * «Входящие» and «Все чаты»; «Все» shows everything again. A group may keep its notifications off, or have quiet
 * hours of its own. An account is in one group at most; the accounts of the other groups go on working.
 */
class Groups {
    val list = mutableListOf<Group>()
    /** The group the strip shows, "" = every account. */
    var current = ""

    /** The picked group while it is there. */
    val shown get() = list.firstOrNull { it.id == current }

    fun shows(account: String) = shown?.accounts?.contains(account) ?: true

    fun of(account: String) = list.firstOrNull { account in it.accounts }

    /** Moves the account into the group [id], out of any other ("" = into none). */
    fun put(account: String, id: String) {
        for (g in list) {
            g.accounts.remove(account)
            if (g.id == id) g.accounts.add(account)
        }
    }

    /** An account is opened: the strip must show it, so a group without it gives way to «Все». */
    fun reveal(account: String) {
        if (!shows(account)) current = ""
    }

    /** Takes the list of the settings page, a backup or the file, cleaned; [ids]: accounts that got other ids here. */
    fun set(groups: JSONArray?, known: Set<String>, ids: Map<String, String> = emptyMap()) {
        list.clear()
        val taken = HashSet<String>()
        for (i in 0 until (groups?.length() ?: 0)) {
            if (list.size >= MAX) break
            val o = groups!!.optJSONObject(i) ?: continue
            val id = o.optString("id")
            if (!ID.matches(id) || list.any { it.id == id }) continue
            val arr = o.optJSONArray("accounts") ?: JSONArray()
            val accounts = (0 until arr.length()).map { arr.optString(it) }.map { ids[it] ?: it }
                .filter { it in known && taken.add(it) }
            list += Group(
                id = id,
                name = o.optString("name").trim().take(32).ifEmpty { "Группа ${list.size + 1}" },
                color = o.optString("color").takeIf(Store::validColor) ?: Store.COLORS[list.size % Store.COLORS.size],
                accounts = accounts.toMutableList(),
                notify = o.optBoolean("notify", true),
                quiet = o.optBoolean("quiet"),
                quietFrom = Night.cleanTime(o.optString("quiet_from")) ?: "22:00",
                quietTo = Night.cleanTime(o.optString("quiet_to")) ?: "08:00",
            )
        }
        if (shown == null) current = ""
    }

    fun toJson(): JSONObject = JSONObject().put("current", current)
        .put("list", JSONArray().also { a -> list.forEach { a.put(it.toJson()) } })

    companion object {
        const val MAX = 20
        private val ID = Regex("^[A-Za-z0-9]{1,24}$")

        /** No notification of a new message at [min] (minutes since midnight): the group's own rule, else the common hours. */
        fun silent(g: Group?, common: Settings, min: Long): Boolean = when {
            g == null -> common.quietAt(min)
            !g.notify -> true
            g.quiet -> Settings(quiet = true, quietFrom = g.quietFrom, quietTo = g.quietTo).quietAt(min)
            else -> common.quietAt(min)
        }
    }
}
