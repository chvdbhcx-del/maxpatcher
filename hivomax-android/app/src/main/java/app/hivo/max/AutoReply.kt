package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/**
 * «Автоответы»: the rules and the memory of the bot, a port of the desktop app's hivomax/src/autoreply.rs
 * (decide, remember, the operator pause, the daily limit, the chats lists). Pure, JVM-tested (AutoReplyTest);
 * the worker that looks at the pages and sends is AiEngine.
 *
 * Rules that cannot be switched off: inbound only (a chat is touched only when its last message is the person's
 * and new), never a group, channel or bot, never denies being an AI (Ai.CORE_RULES); on a handoff the handoff text
 * goes once and the chat is left to a person until resumed; if the owner writes in a chat by hand the bot is quiet
 * there for the operator pause; one reply in flight per account (so per chat); on an AI error or a Max limit
 * notice nothing is sent and the account pauses.
 */
object AutoReply {
    val PAUSES = listOf(0, 1, 2, 4, 8)
    val OPERATOR_PAUSES = listOf(15, 30, 60, 120, 240)
    const val PERSONA_MAX = 8_000
    const val KNOWLEDGE_MAX = 60_000
    const val JOURNAL_MAX = 300
    /** An account on screen is answered only after this long without the user's input in its page. */
    const val IDLE_MS = 120_000L
    /** How long a chat the bot answered stays under «Чаты → бот отвечает». */
    const val ANSWERING_SECS = 24 * 3600L

    class Config(
        var enabled: Boolean = false,
        var provider: Ai.Provider = Ai.Provider.GEMINI,
        /** Ollama and «свой» only; empty = the service's own address. */
        var baseUrl: String = "",
        var model: String = Ai.Provider.GEMINI.defaultModel,
        var persona: String = "",
        var knowledge: String = "",
        var handoffText: String = Ai.HANDOFF_TEXT,
        /** Wait after the person's message before answering (more may come), seconds. */
        var pauseS: Int = 2,
        /** Replies per account in 24 hours. */
        var dailyLimit: Int = 100,
        /** The owner wrote in a chat by hand: the bot is quiet there this long. */
        var operatorPauseMin: Int = 60,
        /** Chats with notifications off are left alone. */
        var skipMuted: Boolean = true,
        /** Accounts the bot answers in. */
        val accounts: MutableSet<String> = sortedSetOf(),
    ) {
        fun toJson(): JSONObject = JSONObject()
            .put("enabled", enabled).put("provider", provider.id).put("base_url", baseUrl).put("model", model)
            .put("persona", persona).put("knowledge", knowledge).put("handoff_text", handoffText).put("pause_s", pauseS)
            .put("daily_limit", dailyLimit).put("operator_pause_min", operatorPauseMin).put("skip_muted", skipMuted)
            .put("accounts", JSONArray(accounts.toList()))

        fun copy() = fromJson(toJson())

        /** Checks and trims what the settings page sent (throws Ai.AiError with a message for the user). */
        fun clean(): Config {
            model = model.trim().take(120)
            persona = persona.trim().take(PERSONA_MAX)
            knowledge = knowledge.trim().take(KNOWLEDGE_MAX)
            handoffText = handoffText.trim().take(500).ifEmpty { Ai.HANDOFF_TEXT }
            provider = Ai.migrate(provider, baseUrl)
            baseUrl = baseUrl.trim()
            if (!provider.ownBase || baseUrl.trimEnd('/') == provider.base) baseUrl = ""
            if (baseUrl.isNotEmpty()) baseUrl = Ai.checkBaseUrl(baseUrl).toString()
            if (pauseS !in PAUSES) pauseS = 2
            dailyLimit = dailyLimit.coerceIn(1, 1000)
            if (operatorPauseMin !in OPERATOR_PAUSES) operatorPauseMin = 60
            return this
        }

        companion object {
            fun fromJson(o: JSONObject?): Config {
                val c = Config()
                if (o == null) return c
                c.enabled = o.optBoolean("enabled", false)
                c.provider = Ai.Provider.of(o.optString("provider")) ?: Ai.Provider.GEMINI
                c.baseUrl = o.optString("base_url")
                c.model = if (o.has("model")) o.optString("model") else c.provider.defaultModel
                c.persona = o.optString("persona")
                c.knowledge = o.optString("knowledge")
                c.handoffText = o.optString("handoff_text", Ai.HANDOFF_TEXT)
                c.pauseS = o.optInt("pause_s", 2)
                c.dailyLimit = o.optInt("daily_limit", 100)
                c.operatorPauseMin = o.optInt("operator_pause_min", 60)
                c.skipMuted = o.optBoolean("skip_muted", true)
                o.optJSONArray("accounts")?.let { a -> for (i in 0 until a.length()) a.optString(i).takeIf { it.isNotEmpty() }?.let(c.accounts::add) }
                c.provider = Ai.migrate(c.provider, c.baseUrl)
                return c
            }
        }
    }

    /** What the bot remembers about one chat. */
    class ChatRec(
        var name: String = "",
        var href: String = "",
        /** Not a private chat (a group, a channel, a bot): never opened again. */
        var group: Boolean = false,
        /** Handed to a person (or stopped by the user): quiet here until resumed. */
        var stopped: String? = null,
        var pausedUntil: Long = 0,
        var pauseReason: String = "",
        /** The start of every text the bot sent here (normalized), to tell them from the owner's. */
        val bot: MutableList<String> = mutableListOf(),
        /** Outgoing messages already seen here (hashes). */
        val known: MutableList<Long> = mutableListOf(),
        /** The person's last message the bot has dealt with (hash). */
        var lastIn: Long = 0,
        /** When the bot last read this chat; 0 = never. */
        var seenAt: Long = 0,
        /** When the bot last sent a reply here; 0 = never. */
        var repliedAt: Long = 0,
        /** The night (Night.windowKey) the after-hours text went here. */
        var night: Long? = null,
    ) {
        fun toJson(): JSONObject = JSONObject().put("name", name).put("href", href).put("group", group)
            .put("stopped", stopped ?: JSONObject.NULL).put("paused_until", pausedUntil).put("pause_reason", pauseReason)
            .put("bot", JSONArray(bot)).put("known", JSONArray(known)).put("last_in", lastIn).put("seen_at", seenAt)
            .put("replied_at", repliedAt).put("night", night ?: JSONObject.NULL)

        companion object {
            fun fromJson(o: JSONObject) = ChatRec(
                name = o.optString("name"), href = o.optString("href"), group = o.optBoolean("group"),
                stopped = if (o.isNull("stopped")) null else o.optString("stopped"),
                pausedUntil = o.optLong("paused_until"), pauseReason = o.optString("pause_reason"),
                lastIn = o.optLong("last_in"), seenAt = o.optLong("seen_at"), repliedAt = o.optLong("replied_at"),
                night = if (o.has("night") && !o.isNull("night")) o.optLong("night") else null,
            ).also { r ->
                o.optJSONArray("bot")?.let { a -> for (i in 0 until a.length()) r.bot.add(a.optString(i)) }
                o.optJSONArray("known")?.let { a -> for (i in 0 until a.length()) r.known.add(a.optLong(i)) }
            }
        }
    }

    /** One line of «Журнал». result: sent · handoff · operator · error · limit · skip · paused · resumed */
    data class Entry(val at: Long, val account: String, val chat: String, val text: String, val result: String, val note: String) {
        fun toJson(): JSONObject = JSONObject().put("at", at).put("account", account).put("chat", chat).put("text", text)
            .put("result", result).put("note", note)

        companion object {
            fun fromJson(o: JSONObject) = Entry(
                o.optLong("at"), o.optString("account"), o.optString("chat"), o.optString("text"), o.optString("result"), o.optString("note"),
            )
        }
    }

    /** Everything the bot keeps (files/autoreply.json); the API key is kept apart, encrypted (Secret). */
    class Book {
        var config = Config()
        /** «Автоответ в нерабочее время» (Night). */
        var night = Night.Config()
        /** Account → chat key → what the bot knows about it. */
        val chats = HashMap<String, HashMap<String, ChatRec>>()
        /** Account → reply times (last 24 hours) for the daily limit. */
        val sent = HashMap<String, MutableList<Long>>()
        /** Account → why the bot is paused there (until the user resumes it). */
        val paused = HashMap<String, String>()
        val journal = ArrayDeque<Entry>()
        /** Account → when the «limit reached» line was last written. */
        val limitNoted = HashMap<String, Long>()

        fun recs(account: String) = chats.getOrPut(account) { HashMap() }

        fun log(now: Long, account: String, chat: String, text: String, result: String, note: String) {
            journal.addLast(
                Entry(now, account, chat.take(80), text.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ").take(140), result, note.take(300)),
            )
            while (journal.size > JOURNAL_MAX) journal.removeFirst()
        }

        fun toJson(): JSONObject {
            val c = JSONObject()
            chats.forEach { (acc, m) -> c.put(acc, JSONObject().also { o -> m.forEach { (k, r) -> o.put(k, r.toJson()) } }) }
            val s = JSONObject()
            sent.forEach { (acc, l) -> s.put(acc, JSONArray(l)) }
            return JSONObject().put("version", 1).put("config", config.toJson()).put("night", night.toJson()).put("chats", c).put("sent", s)
                .put("paused", JSONObject(paused as Map<*, *>)).put("journal", JSONArray().also { a -> journal.forEach { a.put(it.toJson()) } })
                .put("limit_noted", JSONObject(limitNoted as Map<*, *>))
        }

        companion object {
            fun fromJson(o: JSONObject?): Book {
                val b = Book()
                if (o == null) return b
                b.config = Config.fromJson(o.optJSONObject("config"))
                b.night = runCatching { Night.Config.fromJson(o.optJSONObject("night")).clean() }.getOrDefault(Night.Config())
                o.optJSONObject("chats")?.let { c ->
                    c.keys().forEach { acc ->
                        val m = HashMap<String, ChatRec>()
                        c.optJSONObject(acc)?.let { recs -> recs.keys().forEach { k -> recs.optJSONObject(k)?.let { m[k] = ChatRec.fromJson(it) } } }
                        b.chats[acc] = m
                    }
                }
                o.optJSONObject("sent")?.let { s ->
                    s.keys().forEach { acc ->
                        val a = s.optJSONArray(acc) ?: return@forEach
                        b.sent[acc] = (0 until a.length()).map { a.optLong(it) }.toMutableList()
                    }
                }
                o.optJSONObject("paused")?.let { p -> p.keys().forEach { b.paused[it] = p.optString(it) } }
                o.optJSONArray("journal")?.let { j -> for (i in 0 until j.length()) j.optJSONObject(i)?.let { b.journal.addLast(Entry.fromJson(it)) } }
                o.optJSONObject("limit_noted")?.let { l -> l.keys().forEach { b.limitNoted[it] = l.optLong(it) } }
                return b
            }
        }
    }

    // ---------- pure helpers ----------

    fun norm(t: String) = t.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ").lowercase()

    /** FNV-1a of the normalized text (UTF-8 bytes), the same numbers as the desktop's. */
    fun hash(t: String): Long {
        var h = -0x340d631b7bdddcdbL // 0xcbf29ce484222325
        for (b in norm(t).toByteArray(Charsets.UTF_8)) {
            h = h xor (b.toLong() and 0xff)
            h *= 0x100000001b3L
        }
        return h
    }

    /** How the bot remembers what it sent: the start of the text (Max may add a link preview after it). */
    fun botMark(t: String) = norm(t).let { s -> s.substring(0, s.offsetByCodePoints(0, minOf(60, s.codePointCount(0, s.length)))) }

    fun chatKey(href: String, name: String) = if (href.isEmpty()) "name:$name" else href

    /** «12:34» → minutes since midnight. */
    fun parseHm(t: String): Int? {
        val parts = t.trim().split(':')
        if (parts.size != 2) return null
        val h = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        return if (h in 0..23 && m in 0..59) h * 60 + m else null
    }

    /** The message time is within `window` minutes before the page's clock (across midnight too). */
    fun recentByClock(t: String, clock: Int?, window: Int): Boolean {
        val m = parseHm(t) ?: return false
        val c = clock ?: return false
        return (c + 1440 - m) % 1440 <= window
    }

    fun sentInDay(log: List<Long>?, now: Long) = log?.count { it + 86_400 > now } ?: 0

    fun isQuiet(r: ChatRec, now: Long) = r.stopped != null || r.pausedUntil > now

    fun isAnswering(r: ChatRec, now: Long) = !r.group && !isQuiet(r, now) && r.repliedAt > 0 && r.repliedAt + ANSWERING_SECS > now

    private fun isBot(r: ChatRec, text: String): Boolean {
        val n = norm(text)
        return r.bot.any { it.isNotEmpty() && (n.startsWith(it) || n.contains(it)) }
    }

    /**
     * The owner wrote in this chat by hand recently: an outgoing message the bot did not send and has not seen
     * before. In a chat the bot never read, only one with a time in the last hour counts.
     */
    fun operatorWrote(rec: ChatRec?, msgs: List<Ai.ChatMsg>, clock: Int?): Boolean = msgs.filter { it.out }.any { m ->
        when {
            rec != null && rec.seenAt > 0 -> !isBot(rec, m.text) && hash(m.text) !in rec.known
            rec != null -> !isBot(rec, m.text) && recentByClock(m.t, clock, 60)
            else -> recentByClock(m.t, clock, 60)
        }
    }

    sealed class Decision {
        data object Reply : Decision()
        /** Not a private chat: remembered, never opened again. */
        data object Group : Decision()
        /** The owner wrote by hand: quiet here for the operator pause. */
        data object OperatorPause : Decision()
        /** The daily limit is used up. */
        data object Limit : Decision()
        data class Skip(val why: String) : Decision()
    }

    /** Whether the bot answers this chat now. */
    fun decide(rec: ChatRec?, kind: String, msgs: List<Ai.ChatMsg>, now: Long, clock: Int?, sentToday: Int, limit: Int): Decision {
        if (kind != "private") return Decision.Group
        if (rec != null) {
            if (rec.group) return Decision.Group
            if (rec.stopped != null) return Decision.Skip("чат передан человеку")
            if (rec.pausedUntil > now) return Decision.Skip("чат на паузе")
        }
        // inbound only: the bot never starts a conversation
        val lastIn = msgs.lastOrNull { !it.out } ?: return Decision.Skip("собеседник ничего не писал")
        if (operatorWrote(rec, msgs, clock)) return Decision.OperatorPause
        if (msgs.lastOrNull()?.out == true) return Decision.Skip("последнее сообщение уже ваше")
        if (rec != null && rec.lastIn == hash(lastIn.text)) return Decision.Skip("на это сообщение уже ответили")
        if (sentToday >= limit) return Decision.Limit
        return Decision.Reply
    }

    /** What the bot learnt from reading a chat (every outgoing message is «seen» now). */
    fun remember(rec: ChatRec, name: String, href: String, msgs: List<Ai.ChatMsg>, now: Long) {
        if (name.isNotEmpty()) rec.name = name
        if (href.isNotEmpty()) rec.href = href
        for (m in msgs.filter { it.out }) {
            val h = hash(m.text)
            if (h !in rec.known) rec.known.add(h)
        }
        while (rec.known.size > 80) rec.known.removeAt(0)
        rec.seenAt = now
    }

    /** The trailing block of the person's messages (to see whether more came during the pause). */
    fun tailIn(msgs: List<Ai.ChatMsg>): List<String> = msgs.takeLastWhile { !it.out }.map { it.text }

    /** The saved key goes to `to` only if it was given for it, or the key may belong to it as well (plain `sk-`). */
    fun keyFits(key: String?, from: Ai.Provider, to: Ai.Provider) = from == to || (key != null && to in Ai.detect(key))

    fun findRec(recs: Map<String, ChatRec>?, href: String, name: String): ChatRec? {
        if (recs == null) return null
        if (href.isNotEmpty()) recs[href]?.let { return it }
        return recs[chatKey("", name)] ?: recs.values.firstOrNull { name.isNotEmpty() && it.name == name }
    }

    fun blocked(r: ChatRec?, now: Long) = r != null && (r.group || r.stopped != null || r.pausedUntil > now)

    /** A chat in the list the bot may open: private, not «Избранное», not muted when those are skipped, not quiet. */
    fun listPick(chats: List<JSONObject>, recs: Map<String, ChatRec>?, now: Long, skipMuted: Boolean): JSONObject? = chats.firstOrNull { c ->
        !c.optBoolean("group") && !c.optBoolean("saved") && !(skipMuted && c.optBoolean("muted")) &&
            !blocked(findRec(recs, c.optString("href"), c.optString("name")), now)
    }
}
