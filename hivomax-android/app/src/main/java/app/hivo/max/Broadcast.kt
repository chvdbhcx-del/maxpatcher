package app.hivo.max

import org.json.JSONArray
import org.json.JSONObject

/**
 * «Рассылка по базе»: the rules and the memory, a port of the Windows app's hivomax/src/broadcast.rs (the same
 * cases in BroadcastTest). One message to each person of an imported list of phone numbers (people who contacted
 * the user themselves), sent from the user's own accounts slowly and with limits; never twice to one number.
 * Pure: unit-tested on the JVM. The sending is [BroadcastEngine].
 */
object Broadcast {
    const val MAX_RECIPIENTS = 5000
    const val MAX_VARIANTS = 10
    const val MAX_TEXT = 4000
    const val MAX_ATTACHMENTS = 60
    const val MAX_FILE_BYTES = 30L * 1024 * 1024
    const val MAX_FILES_BYTES = 400L * 1024 * 1024
    const val MAX_PER_MESSAGE = 10
    const val NOT_FOUND_STOP = 5
    const val COOLDOWN_SECS = 24L * 3600

    enum class RStatus(val id: String) {
        PENDING("pending"), SENT("sent"), NOT_FOUND("not_found"), FAILED("failed"), UNKNOWN("unknown");

        companion object {
            fun of(s: String?) = entries.firstOrNull { it.id == s } ?: PENDING
        }
    }

    enum class Phase(val id: String) {
        DRAFT("draft"), TRIAL("trial"), TRIAL_DONE("trial_done"), RUNNING("running"), PAUSED("paused"), DONE("done");

        val live get() = this == TRIAL || this == RUNNING

        companion object {
            fun of(s: String?) = entries.firstOrNull { it.id == s } ?: DRAFT
        }
    }

    class Recipient(
        val phone: String,
        var name: String = "",
        var status: RStatus = RStatus.PENDING,
        var account: String? = null,
        var at: Long? = null,
        var variant: Int? = null,
        var photos: MutableList<String> = mutableListOf(),
        var note: String = "",
    ) {
        fun reset() {
            status = RStatus.PENDING
            account = null
            at = null
            variant = null
            photos.clear()
            note = ""
        }

        fun toJson(): JSONObject = JSONObject().put("phone", phone).put("name", name).put("status", status.id)
            .put("account", account ?: JSONObject.NULL).put("at", at ?: JSONObject.NULL)
            .put("variant", variant ?: JSONObject.NULL).put("photos", JSONArray(photos)).put("note", note)

        companion object {
            fun fromJson(o: JSONObject) = Recipient(
                o.optString("phone"), o.optString("name"), RStatus.of(o.optString("status")),
                if (o.isNull("account")) null else o.optString("account"),
                if (o.isNull("at") || !o.has("at")) null else o.optLong("at"),
                if (o.isNull("variant") || !o.has("variant")) null else o.optInt("variant"),
                strings(o.optJSONArray("photos")), o.optString("note"),
            )
        }
    }

    data class Limits(
        val pauseMinS: Int = 35 * 60,
        val pauseMaxS: Int = 60 * 60,
        val perHour: Int = 2,
        val perDay: Int = 20,
        val trial: Int = 3,
        val stopErrors: Int = 3,
        /** Random photos from the variant's set per message; 0 = the whole set. */
        val photos: Int = 1,
    ) {
        fun clamp(): Limits {
            val lo = pauseMinS.coerceIn(30, 3600)
            return Limits(
                lo, pauseMaxS.coerceIn(lo + 10, 3 * 3600), perHour.coerceIn(1, 30), perDay.coerceIn(1, 100),
                trial.coerceIn(1, 20), stopErrors.coerceIn(1, 10), photos.coerceIn(0, MAX_PER_MESSAGE),
            )
        }

        fun toJson(): JSONObject = JSONObject().put("pause_min_s", pauseMinS).put("pause_max_s", pauseMaxS)
            .put("per_hour", perHour).put("per_day", perDay).put("trial", trial).put("stop_errors", stopErrors).put("photos", photos)

        companion object {
            fun fromJson(o: JSONObject?): Limits {
                val d = Limits()
                if (o == null) return d
                return Limits(
                    o.optInt("pause_min_s", d.pauseMinS), o.optInt("pause_max_s", d.pauseMaxS), o.optInt("per_hour", d.perHour),
                    o.optInt("per_day", d.perDay), o.optInt("trial", d.trial), o.optInt("stop_errors", d.stopErrors),
                    o.optInt("photos", d.photos),
                )
            }
        }
    }

    /** A photo or document sent with the text; [variants] empty = shared, with every variant. */
    data class Attachment(
        val id: String,
        val name: String,
        val mime: String,
        val size: Long,
        var variants: List<Int> = emptyList(),
    ) {
        fun with(v: Int) = v in variants
        val shared get() = variants.isEmpty()
        val isMedia get() = (mime.startsWith("image/") && "svg" !in mime && "icon" !in mime) || mime.startsWith("video/")

        fun toJson(): JSONObject = JSONObject().put("id", id).put("name", name).put("mime", mime).put("size", size)
            .put("variants", JSONArray(variants))

        companion object {
            fun fromJson(o: JSONObject): Attachment {
                val vs = o.optJSONArray("variants")
                val list = if (vs != null) (0 until vs.length()).map { vs.optInt(it) }
                else if (o.has("variant") && !o.isNull("variant")) listOf(o.optInt("variant")) else emptyList()
                return Attachment(o.optString("id"), o.optString("name"), o.optString("mime"), o.optLong("size"), cleanVariants(list))
            }
        }
    }

    class Campaign(
        var variants: List<String> = emptyList(),
        val attachments: MutableList<Attachment> = mutableListOf(),
        var accounts: List<String> = emptyList(),
        var limits: Limits = Limits(),
        val recipients: MutableList<Recipient> = mutableListOf(),
        var phase: Phase = Phase.DRAFT,
        var stopReason: String = "",
        var trialLeft: Int = 0,
        var createdAt: Long = 0,
    ) {
        fun toJson(): JSONObject = JSONObject().put("variants", JSONArray(variants))
            .put("attachments", JSONArray(attachments.map { it.toJson() })).put("accounts", JSONArray(accounts))
            .put("limits", limits.toJson()).put("recipients", JSONArray(recipients.map { it.toJson() }))
            .put("phase", phase.id).put("stop_reason", stopReason).put("trial_left", trialLeft).put("created_at", createdAt)

        companion object {
            fun fromJson(o: JSONObject?): Campaign {
                if (o == null) return Campaign()
                val atts = o.optJSONArray("attachments")
                val rs = o.optJSONArray("recipients")
                return Campaign(
                    strings(o.optJSONArray("variants")),
                    (0 until (atts?.length() ?: 0)).mapNotNull { atts!!.optJSONObject(it)?.let(Attachment::fromJson) }.toMutableList(),
                    strings(o.optJSONArray("accounts")),
                    Limits.fromJson(o.optJSONObject("limits")).clamp(),
                    (0 until (rs?.length() ?: 0)).mapNotNull { rs!!.optJSONObject(it)?.let(Recipient::fromJson) }.toMutableList(),
                    Phase.of(o.optString("phase")), o.optString("stop_reason"), o.optInt("trial_left"), o.optLong("created_at"),
                )
            }
        }
    }

    class Book(
        var campaign: Campaign = Campaign(),
        /** Every number a message went to (or may have gone to): never written to again. */
        val donePhones: java.util.TreeSet<String> = java.util.TreeSet(),
        /** Send times per account (last 24 hours) for the limits. */
        val log: HashMap<String, MutableList<Long>> = HashMap(),
        /** Account → until when it rests after Max signalled a limit (unix seconds). */
        val cooldown: HashMap<String, Long> = HashMap(),
    ) {
        fun toJson(): JSONObject = JSONObject().put("campaign", campaign.toJson()).put("done_phones", JSONArray(donePhones.toList()))
            .put("log", JSONObject().also { o -> log.forEach { (k, v) -> o.put(k, JSONArray(v)) } })
            .put("cooldown", JSONObject().also { o -> cooldown.forEach { (k, v) -> o.put(k, v) } })

        companion object {
            fun fromJson(o: JSONObject): Book {
                val b = Book(Campaign.fromJson(o.optJSONObject("campaign")))
                b.donePhones.addAll(strings(o.optJSONArray("done_phones")))
                o.optJSONObject("log")?.let { l ->
                    l.keys().forEach { k -> l.optJSONArray(k)?.let { a -> b.log[k] = (0 until a.length()).map { a.optLong(it) }.toMutableList() } }
                }
                o.optJSONObject("cooldown")?.let { c -> c.keys().forEach { k -> b.cooldown[k] = c.optLong(k) } }
                // sending never resumes by itself after a restart
                if (b.campaign.phase.live) {
                    b.campaign.phase = Phase.PAUSED
                    b.campaign.stopReason = "Приложение было закрыто во время рассылки."
                }
                return b
            }
        }
    }

    private fun strings(a: JSONArray?): MutableList<String> =
        (0 until (a?.length() ?: 0)).mapNotNull { a!!.optString(it).takeIf { s -> s.isNotEmpty() } }.toMutableList()

    // ---------- pure helpers (tested) ----------

    fun cleanVariants(v: List<Int>) = v.filter { it in 0 until MAX_VARIANTS }.distinct().sorted()

    /** The photos variant [v] picks from: its own set, or the shared photos when it has none. Never mixed. */
    fun photoPool(all: List<Attachment>, v: Int): List<Attachment> {
        val own = all.filter { it.isMedia && it.with(v) }
        return own.ifEmpty { all.filter { it.isMedia && it.shared } }
    }

    fun docsFor(all: List<Attachment>, v: Int) = all.filter { !it.isMedia && (it.shared || it.with(v)) }

    fun photosPerMessage(pool: Int, photos: Int) = (if (photos == 0) pool else minOf(photos, pool)).coerceAtMost(MAX_PER_MESSAGE)

    /** [photos] random photos of the variant's set (the previous message's avoided while others are left), then its documents. */
    fun pickFiles(all: List<Attachment>, v: Int, photos: Int, last: List<String>, rnd: () -> Long): List<Attachment> {
        val pool = photoPool(all, v)
        val n = photosPerMessage(pool.size, photos)
        val fresh = pool.filter { it.id !in last }.toMutableList()
        val used = pool.filter { it.id in last }.toMutableList()
        val out = ArrayList<Attachment>()
        for (bag in listOf(fresh, used)) {
            while (out.size < n && bag.isNotEmpty()) {
                val i = java.lang.Long.remainderUnsigned(rnd(), bag.size.toLong()).toInt()
                // swap_remove, as in Rust
                val last1 = bag.size - 1
                val x = bag[i]
                bag[i] = bag[last1]
                bag.removeAt(last1)
                out += x
            }
        }
        val room = (MAX_PER_MESSAGE - out.size).coerceAtLeast(0)
        out += docsFor(all, v).take(room)
        return out
    }

    fun mimeOf(name: String, given: String): String {
        val g = given.trim()
        if (g.isNotEmpty() && g != "application/octet-stream" && g.length < 100) return g
        return when (name.substringAfterLast('.', "").lowercase()) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "gif" -> "image/gif"
            "webp" -> "image/webp"
            "bmp" -> "image/bmp"
            "heic" -> "image/heic"
            "heif" -> "image/heif"
            "avif" -> "image/avif"
            "mp4" -> "video/mp4"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "pdf" -> "application/pdf"
            "doc" -> "application/msword"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xls" -> "application/vnd.ms-excel"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "ppt" -> "application/vnd.ms-powerpoint"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            "txt" -> "text/plain"
            "csv" -> "text/csv"
            "zip" -> "application/zip"
            "rar" -> "application/vnd.rar"
            else -> "application/octet-stream"
        }
    }

    /** +7XXXXXXXXXX for Russian numbers written any usual way; other countries need a leading +. */
    fun normalizePhone(raw: String): String? {
        val plus = raw.trimStart().startsWith('+')
        val d = raw.filter { it in '0'..'9' }
        val out = when {
            d.length == 11 && d.startsWith('7') -> d
            !plus && d.length == 11 && d.startsWith('8') -> "7" + d.substring(1)
            !plus && d.length == 10 && d.startsWith('9') -> "7$d"
            plus && d.length in 8..15 -> d
            else -> return null
        }
        return "+$out"
    }

    class Imported(var added: Int = 0, var duplicates: Int = 0, var alreadySent: Int = 0, val invalid: MutableList<String> = mutableListOf(), var tooMany: Int = 0) {
        fun toJson(): JSONObject = JSONObject().put("added", added).put("duplicates", duplicates).put("already_sent", alreadySent)
            .put("invalid", JSONArray(invalid)).put("too_many", tooMany)
    }

    /** One person per line: a number and, optionally, a name, split by ; , or tab. Headers and empty lines skipped. */
    fun parseList(text: String, existing: List<Recipient>, done: Set<String>): Pair<List<Recipient>, Imported> {
        val seen = existing.map { it.phone }.toHashSet()
        val out = ArrayList<Recipient>()
        val info = Imported()
        for (raw in text.lines()) {
            val line = raw.trim().trimStart('\uFEFF')
            if (line.isEmpty()) continue
            val parts = line.split('\t', ';', ',').map { it.trim().trim('"').trim() }
            val i = parts.indexOfFirst { normalizePhone(it) != null }
            if (i < 0) {
                if (line.any { it in '0'..'9' }) info.invalid += line.take(40)
                continue
            }
            val phone = normalizePhone(parts[i])!!
            val name = parts.withIndex().firstOrNull { (j, p) -> j != i && p.isNotEmpty() && p.none { it in '0'..'9' } }?.value.orEmpty().take(60)
            when {
                phone in done -> info.alreadySent++
                !seen.add(phone) -> info.duplicates++
                existing.size + out.size >= MAX_RECIPIENTS -> info.tooMany++
                else -> out += Recipient(phone, name)
            }
        }
        info.added = out.size
        return out to info
    }

    /** The user's variants: separated by a line of three or more dashes. */
    fun splitVariants(text: String): List<String> {
        val out = ArrayList<String>()
        val cur = StringBuilder()
        for (line in text.replace("\r\n", "\n").split('\n')) {
            val t = line.trim()
            if (t.length >= 3 && t.all { it == '-' }) {
                out += cur.toString()
                cur.setLength(0)
            } else {
                if (cur.isNotEmpty()) cur.append('\n')
                cur.append(line)
            }
        }
        out += cur.toString()
        return out.map { it.trim() }.filter { it.isNotEmpty() }.map { it.take(MAX_TEXT) }.take(MAX_VARIANTS)
    }

    /** {имя} → the name; {имя|друг} → the name or «друг» when there is none. {name} works too. */
    fun render(template: String, name: String): String {
        val out = StringBuilder()
        var rest = template
        while (true) {
            val start = rest.indexOf('{')
            if (start < 0) break
            out.append(rest, 0, start)
            val after = rest.substring(start + 1)
            val end = after.indexOf('}')
            if (end < 0) {
                out.append(rest.substring(start))
                return tidy(out.toString())
            }
            val inner = after.substring(0, end)
            val bar = inner.indexOf('|')
            val key = if (bar >= 0) inner.substring(0, bar) else inner
            val fallback = if (bar >= 0) inner.substring(bar + 1) else ""
            rest = after.substring(end + 1)
            if (key.trim().lowercase() == "имя" || key.trim().lowercase() == "name") {
                val value = name.trim().ifEmpty { fallback.trim() }
                if (value.isEmpty()) {
                    // «**{имя}**» with no name: drop the marks too
                    listOf("**", "__", "~~").firstOrNull { out.endsWith(it) && rest.startsWith(it) }?.let { m ->
                        out.setLength(out.length - m.length)
                        rest = rest.substring(m.length)
                    }
                }
                out.append(value)
            } else {
                out.append('{').append(inner).append('}')
            }
        }
        out.append(rest)
        return tidy(out.toString())
    }

    private fun tidy(s0: String): String {
        var s = s0
        for ((from, to) in listOf(" ," to ",", ", !" to "!", ", ." to ".", ",!" to "!", "  " to " ")) {
            while (from in s) s = s.replace(from, to)
        }
        return s.trim()
    }

    /** A piece to show bold ("b"), italic ("i") or struck through ("s"); offsets in UTF-16 units (as Kotlin strings). */
    data class Mark(val offset: Int, val length: Int, val kind: String) {
        fun toJson(): JSONObject = JSONObject().put("offset", offset).put("length", length).put("kind", kind)
    }

    /** **жирный**, __курсив__, ~~зачёркнутый~~ → the text without the marks and where each format goes. */
    fun parseMarks(text: String): Pair<String, List<Mark>> {
        val cps = text.codePoints().toArray()
        val out = StringBuilder()
        val marks = ArrayList<Mark>()
        marksInto(cps, 0, cps.size, out, marks)
        return out.toString() to marks.sortedWith(compareBy<Mark> { it.offset }.thenByDescending { it.length })
    }

    private fun marksInto(src: IntArray, from: Int, to: Int, out: StringBuilder, marks: MutableList<Mark>) {
        var i = from
        while (i < to) {
            val c = src[i]
            if ((c == '*'.code || c == '_'.code || c == '~'.code) && i + 1 < to && src[i + 1] == c) {
                var j = i + 2
                var close = -1
                while (j + 1 < to && src[j] != '\n'.code) {
                    if (src[j] == c && src[j + 1] == c && (i + 2 until j).any { !Character.isWhitespace(src[it]) }) {
                        close = j
                        break
                    }
                    j++
                }
                if (close >= 0) {
                    val start = out.length
                    marksInto(src, i + 2, close, out, marks)
                    val kind = when (c) {
                        '*'.code -> "b"
                        '_'.code -> "i"
                        else -> "s"
                    }
                    marks += Mark(start, out.length - start, kind)
                    i = close + 2
                    continue
                }
            }
            out.appendCodePoint(c)
            i++
        }
    }

    /** Seconds before this account may send again under the hourly and daily limits (0 = now). */
    fun limitWait(log: List<Long>, now: Long, limits: Limits): Long {
        fun waitFor(window: Long, max: Int): Long {
            val inside = log.filter { it + window > now }.sorted()
            if (inside.size < max) return 0
            return inside[inside.size - max] + window - now
        }
        return maxOf(waitFor(3600, limits.perHour), waitFor(86_400, limits.perDay))
    }

    /** A random variant, never the same as the previous message's. */
    fun pickVariant(n: Int, last: Int?, rnd: Long): Int = when {
        n <= 1 -> 0
        last != null && last < n -> {
            val k = java.lang.Long.remainderUnsigned(rnd, (n - 1).toLong()).toInt()
            if (k >= last) k + 1 else k
        }
        else -> java.lang.Long.remainderUnsigned(rnd, n.toLong()).toInt()
    }

    fun pauseSecs(limits: Limits, rnd: Long): Long {
        val lo = limits.pauseMinS.toLong()
        val hi = maxOf(limits.pauseMaxS.toLong(), lo)
        return lo + java.lang.Long.remainderUnsigned(rnd, hi - lo + 1)
    }

    /** What a page result means for the person and the account. */
    sealed class Outcome {
        object Sent : Outcome()
        object NotFound : Outcome()
        data class Failed(val why: String) : Outcome()
        data class Unknown(val why: String) : Outcome()
        data class Limited(val why: String, val afterSend: Boolean) : Outcome()
        data class AccountOff(val why: String) : Outcome()
    }

    fun outcome(r: String, text: String, phase: String): Outcome {
        val quote = if (text.isEmpty()) "" else ": «$text»"
        return when (r) {
            "ok" -> Outcome.Sent
            "not_found" -> Outcome.NotFound
            "limited" -> Outcome.Limited("Max пишет об ограничении$quote", false)
            "limited_after_send" -> Outcome.Limited("После отправки Max написал об ограничении$quote", true)
            "logged_out" -> Outcome.AccountOff("аккаунт не вошёл в Max")
            "no_page" -> Outcome.AccountOff("страница аккаунта не загрузилась")
            "no_search" -> Outcome.AccountOff("страница Max не загрузилась (нет связи или Max изменил вид)$quote")
            "no_button" -> Outcome.Failed("Max не открыл чат по номеру")
            "chat_not_opened" -> Outcome.Failed("чат не открылся$quote")
            "no_composer" -> Outcome.Failed("в чате нет поля ввода (человек, вероятно, запретил писать ему)")
            "insert_failed" -> Outcome.Failed("текст не вставился в поле ввода")
            "draft_present" -> Outcome.Failed("в этом чате уже есть недописанный текст, его не трогали")
            "interrupted" -> Outcome.Failed("во время отправки открыли другой чат")
            "recipient_blocked" -> Outcome.Failed("человек не принимает сообщения$quote")
            "send_failed" -> Outcome.Failed("Max не принял сообщение")
            "attach_missing" -> Outcome.Failed("файлы не дошли до страницы аккаунта")
            "attach_failed" -> Outcome.Failed("Max не принял фото или документ$quote")
            "upload_timeout" -> Outcome.Failed("фото или документ не успели загрузиться в Max")
            "timeout" -> Outcome.Unknown("нет ответа от страницы, проверьте чат вручную")
            else -> if (phase == "sent" || phase == "settle") Outcome.Unknown("ошибка после отправки ($r)") else Outcome.Failed("ошибка страницы ($r)")
        }
    }

    /** Numbers Max did not find, «+79991234567; Имя» per line (CRLF): the Telegram broadcast takes this list. */
    fun notFoundLines(recipients: List<Recipient>): String {
        val sb = StringBuilder()
        for (r in recipients.filter { it.status == RStatus.NOT_FOUND }) {
            val name = r.name.split(';', '\r', '\n', '\t').map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" ")
            if (name.isEmpty()) sb.append(r.phone).append("\r\n") else sb.append(r.phone).append("; ").append(name).append("\r\n")
        }
        return sb.toString()
    }

    /** Names and notes come from the imported list: a cell starting with = + - @ would be a formula in Excel. */
    fun csvSafe(s: String): String {
        val digitsOnly = s.startsWith('+') && s.drop(1).all { it in '0'..'9' }
        return if (!digitsOnly && s.isNotEmpty() && s[0] in "=+-@\t\r") "'$s" else s
    }

    fun report(c: Campaign, names: Map<String, String>, stamp: (Long) -> String): String {
        fun cell(s: String) = "\"" + csvSafe(s).replace("\"", "\"\"") + "\""
        val sb = StringBuilder("\uFEFFТелефон;Имя;Статус;Аккаунт;Время;Вариант;Фото;Примечание\r\n")
        for (r in c.recipients) {
            val status = when (r.status) {
                RStatus.PENDING -> "в очереди"
                RStatus.SENT -> "отправлено"
                RStatus.NOT_FOUND -> "нет в Max / скрыт поиск по номеру"
                RStatus.FAILED -> "не отправлено"
                RStatus.UNKNOWN -> "не ясно, проверить вручную"
            }
            sb.append(
                listOf(
                    cell(r.phone), cell(r.name), cell(status), cell(r.account?.let { names[it] } ?: ""),
                    cell(r.at?.let(stamp) ?: ""), r.variant?.let { (it + 1).toString() } ?: "", cell(r.photos.joinToString(", ")), cell(r.note),
                ).joinToString(";"),
            ).append("\r\n")
        }
        return sb.toString()
    }

    fun human(secs: Long): String = when {
        secs < 60 -> "$secs с"
        secs < 3600 -> "${(secs + 59) / 60} мин"
        secs % 3600 / 60 == 0L -> "${secs / 3600} ч"
        else -> "${secs / 3600} ч ${secs % 3600 / 60} мин"
    }

    /** The job for the page script (hivomax/src/broadcast.js): the marks out of the text, files described. */
    fun stepJob(nonce: String, phone: String, text: String, files: List<Triple<String, String, Int>>): JSONObject {
        val total = files.sumOf { it.third }
        val (plain, marks) = parseMarks(text)
        return JSONObject().put("nonce", nonce).put("phone", phone).put("text", plain)
            .put("marks", JSONArray(marks.map { it.toJson() }))
            .put("files", JSONArray(files.map { (n, m, p) -> JSONObject().put("name", n).put("type", m).put("parts", p) }))
            .put("uploadMs", 60_000L + total * 4_000L)
    }
}
