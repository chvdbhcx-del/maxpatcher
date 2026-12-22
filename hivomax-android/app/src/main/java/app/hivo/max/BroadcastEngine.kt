package app.hivo.max

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * «Рассылка по базе» at work, the same design as the Windows app's hivomax/src/broadcast.rs (the rules are
 * [Broadcast]): one sender thread, one person at a time. For each message the account's own Max page does what
 * a person does by hand (the shared page script hivomax/src/broadcast.js, copied into assets/inject/): opens
 * web.max.ru/send?phone=<номер>, puts the text in, presses send. Results come back through the page title
 * (`\u2063HVB:<nonce>:<json>`). Photos and documents live in the app's folder (broadcast-files) and reach the page
 * in base64 pieces. It never resumes by itself after a restart, stops on errors and on any sign that Max
 * limits an account, and never writes to one number twice.
 */
class BroadcastEngine(private val hub: Hub) {
    private val app = hub.app
    private val main = Handler(Looper.getMainLooper())
    private val lock = Any()
    private val file = AtomicFile(File(app.filesDir, "broadcast.json"))
    private val filesDir = File(app.filesDir, "broadcast-files")
    private var book = Broadcast.Book()
    private val rnd = SecureRandom()
    private val pageJs by lazy { app.assets.open("inject/broadcast.js").bufferedReader().use { it.readText() } }

    // what only lives while the app runs
    private val nextAt = HashMap<String, Long>()
    private val errors = HashMap<String, Int>()
    private val off = HashMap<String, String>()
    private var notFoundRow = 0
    private var lastVariant: Int? = null
    private var lastPhotos: List<String> = emptyList()
    private var current: Pair<String, String>? = null
    private var doing = ""
    /** Accounts held awake for the broadcast → when their page was woken (elapsedRealtime). */
    private val woken = HashMap<String, Long>()

    init {
        load()
        Thread({
            while (true) {
                try {
                    Thread.sleep(2000)
                    tick()
                } catch (_: InterruptedException) {
                    break
                } catch (_: Exception) {
                }
            }
        }, "hivo-broadcast").apply { isDaemon = true }.start()
    }

    // ---------- storage ----------

    private fun load() {
        val b = try {
            Broadcast.Book.fromJson(JSONObject(String(file.readFully())))
        } catch (_: Exception) {
            Broadcast.Book()
        }
        // a safe start after crashes (CrashGuard): a broadcast that was sending waits for «Продолжить»
        if (hub.safeMode && b.campaign.phase.live) {
            b.campaign.phase = Broadcast.Phase.PAUSED
            b.campaign.stopReason = "Hivo Max несколько раз закрывался с ошибкой: рассылка на паузе."
        }
        synchronized(lock) { book = b }
    }

    /** Call with [lock] held. */
    private fun save() {
        val out = file.startWrite()
        try {
            out.write(book.toJson().toString().toByteArray())
            file.finishWrite(out)
            Saves.ok(file.baseFile.name)
        } catch (_: Exception) {
            file.failWrite(out)
            Saves.failed(file.baseFile.name)
        }
    }

    private fun filePath(id: String): File? =
        if (id.isNotEmpty() && id.length <= 32 && id.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) File(filesDir, id) else null

    private fun nowSecs() = System.currentTimeMillis() / 1000
    private fun rand() = rnd.nextLong()

    // ---------- state ----------

    val live get() = synchronized(lock) { book.campaign.phase.live }

    /** The account's page is held loaded for the broadcast. */
    fun wantsAwake(id: String) = synchronized(lock) { id in woken }

    private fun <T> onMain(block: () -> T): T? {
        var out: T? = null
        val done = CountDownLatch(1)
        main.post {
            try {
                out = block()
            } finally {
                done.countDown()
            }
        }
        done.await(2, TimeUnit.SECONDS)
        return out
    }

    private fun accountsNow(): List<Pair<String, String>> = onMain { hub.store.accounts.map { it.id to it.name } } ?: emptyList()

    /** broadcast::View, the same shape as on Windows: the module page (hivomax/ui/broadcast.js) paints it. */
    fun view(): JSONObject = synchronized(lock) {
        val now = nowSecs()
        val t = SystemClock.elapsedRealtime()
        val c = book.campaign
        val accounts = JSONArray()
        for (id in c.accounts) {
            val log = book.log[id] ?: emptyList<Long>()
            val pause = ((nextAt[id] ?: 0L) - t).coerceAtLeast(0) / 1000
            accounts.put(
                JSONObject().put("id", id)
                    .put("sent_hour", log.count { it + 3600 > now }).put("sent_day", log.count { it + 86_400 > now })
                    .put("off", off[id] ?: JSONObject.NULL)
                    .put("next_in", maxOf(pause, Broadcast.limitWait(log, now, c.limits)))
                    .put("cooldown", ((book.cooldown[id] ?: 0L) - now).coerceAtLeast(0)),
            )
        }
        JSONObject().put("campaign", c.toJson()).put("history", book.donePhones.size).put("accounts", accounts)
            .put("doing", doing).put("current", current?.second ?: JSONObject.NULL)
    }

    /** Tells the module page and the strip; wakes or lets sleep the accounts. */
    private fun changed() = main.post {
        hub.reconcile()
        hub.changed()
    }

    private fun setDoing(text: String) {
        val was = synchronized(lock) { doing.also { doing = text } }
        if (was != text) changed()
    }

    // ---------- the module page (SettingsPanel → «bc» commands) ----------

    fun command(cmd: String, a: JSONObject, reply: (Boolean, Any?) -> Unit) {
        try {
            val v: Any? = when (cmd) {
                "bc_get" -> view()
                "bc_import" -> import(a.optString("text")).toJson()
                "bc_configure" -> configure(a.optString("text"), strings(a.optJSONArray("accounts")), Broadcast.Limits.fromJson(a.optJSONObject("limits")))
                "bc_attach_add" -> attachAdd(a.optString("name"), a.optString("type"), Base64.getDecoder().decode(a.optString("b64")), emptyList()).toJson()
                "bc_attach_remove" -> attachRemove(a.optString("id")).let { null }
                "bc_attach_variants" -> attachVariants(strings(a.optJSONArray("ids")), ints(a.optJSONArray("variants"))).let { null }
                "bc_attach_data" -> attachData(a.optString("id"))
                "bc_clear" -> clear(a.optBoolean("pendingOnly")).let { null }
                "bc_start" -> start(a.optBoolean("trial")).let { null }
                "bc_stop" -> stop("Остановлено вами.").let { null }
                "bc_not_found_txt" -> notFoundTxt()
                "bc_report" -> report()
                else -> throw IllegalArgumentException("unknown command")
            }
            reply(true, v)
        } catch (e: Exception) {
            reply(false, e.message ?: e.toString())
        }
        changed()
    }

    private fun strings(arr: JSONArray?) = (0 until (arr?.length() ?: 0)).map { arr!!.optString(it) }
    private fun ints(arr: JSONArray?) = (0 until (arr?.length() ?: 0)).map { arr!!.optInt(it) }

    private fun editable() {
        if (book.campaign.phase.live) throw IllegalStateException("Сначала остановите рассылку.")
        if (current != null) throw IllegalStateException("Дождитесь, пока закончится отправка текущего сообщения (до минуты).")
    }

    private fun import(text: String): Broadcast.Imported = synchronized(lock) {
        editable()
        val (new, info) = Broadcast.parseList(text, book.campaign.recipients, book.donePhones)
        book.campaign.recipients.addAll(new)
        save()
        info
    }

    private fun configure(text: String, accounts: List<String>, limits: Broadcast.Limits): Int {
        val known = accountsNow().map { it.first }
        val variants = Broadcast.splitVariants(text)
        synchronized(lock) {
            editable()
            val c = book.campaign
            c.variants = variants
            c.accounts = accounts.filter { it in known }.distinct()
            c.limits = limits.clamp()
            save()
        }
        return variants.size
    }

    private fun attachAdd(name0: String, mime: String, data: ByteArray, variants: List<Int>): Broadcast.Attachment {
        val name = Rules.safeFileName(name0)
        val size = data.size.toLong()
        if (size == 0L) throw IllegalArgumentException("Файл «$name» пустой.")
        if (size > Broadcast.MAX_FILE_BYTES) throw IllegalArgumentException("Файл «$name» больше ${Broadcast.MAX_FILE_BYTES / 1024 / 1024} МБ.")
        synchronized(lock) {
            editable()
            val c = book.campaign
            if (c.attachments.size >= Broadcast.MAX_ATTACHMENTS) throw IllegalArgumentException("Не больше ${Broadcast.MAX_ATTACHMENTS} вложений.")
            if (c.attachments.sumOf { it.size } + size > Broadcast.MAX_FILES_BYTES) {
                throw IllegalArgumentException("Все вложения вместе — не больше ${Broadcast.MAX_FILES_BYTES / 1024 / 1024} МБ.")
            }
            val a = Broadcast.Attachment("%016x".format(rand()), name, Broadcast.mimeOf(name, mime), size, Broadcast.cleanVariants(variants))
            filesDir.mkdirs()
            try {
                filePath(a.id)!!.writeBytes(data)
            } catch (e: Exception) {
                throw IllegalStateException("Не удалось сохранить файл: ${e.message}")
            }
            c.attachments += a
            save()
            return a
        }
    }

    private fun attachRemove(id: String) {
        synchronized(lock) {
            editable()
            book.campaign.attachments.removeAll { it.id == id }
            save()
        }
        filePath(id)?.delete()
    }

    private fun attachVariants(ids: List<String>, variants: List<Int>) = synchronized(lock) {
        editable()
        val vs = Broadcast.cleanVariants(variants)
        book.campaign.attachments.filter { it.id in ids }.forEach { it.variants = vs }
        save()
    }

    /** The bytes of an attachment for its preview, in base64 (the page turns it back into bytes). */
    private fun attachData(id: String): String {
        val known = synchronized(lock) { book.campaign.attachments.any { it.id == id } }
        val f = filePath(id)?.takeIf { known } ?: throw IllegalArgumentException("Нет такого файла.")
        return Base64.getEncoder().encodeToString(f.readBytes())
    }

    private fun clear(pendingOnly: Boolean) = synchronized(lock) {
        editable()
        val c = book.campaign
        if (pendingOnly) {
            c.recipients.removeAll { it.status == Broadcast.RStatus.PENDING }
        } else {
            // a new campaign: the text and accounts stay, the sent history stays
            c.recipients.clear()
            c.phase = Broadcast.Phase.DRAFT
            c.stopReason = ""
            c.createdAt = nowSecs()
        }
        save()
    }

    private fun start(trial: Boolean) {
        val known = accountsNow().map { it.first }
        synchronized(lock) {
            editable()
            val c = book.campaign
            if (c.variants.isEmpty()) throw IllegalStateException("Напишите текст сообщения.")
            if (c.accounts.none { it in known }) throw IllegalStateException("Выберите хотя бы один аккаунт для отправки.")
            if (c.recipients.none { it.status == Broadcast.RStatus.PENDING }) throw IllegalStateException("В очереди никого нет: загрузите список номеров.")
            c.attachments.firstOrNull { filePath(it.id)?.isFile != true }?.let {
                throw IllegalStateException("Файл «${it.name}» пропал из папки приложения: удалите его из рассылки и прикрепите снова.")
            }
            c.attachments.firstOrNull { a -> a.variants.any { it >= c.variants.size } }?.let { a ->
                throw IllegalStateException("«${a.name}» прикреплён к варианту ${(a.variants.maxOrNull() ?: 0) + 1}, а вариантов текста ${c.variants.size}: выберите для него другие варианты.")
            }
            for (v in c.variants.indices) {
                val n = Broadcast.photosPerMessage(Broadcast.photoPool(c.attachments, v).size, c.limits.photos) + Broadcast.docsFor(c.attachments, v).size
                if (n > Broadcast.MAX_PER_MESSAGE) {
                    throw IllegalStateException(
                        "С вариантом ${v + 1} уходит $n ${if (n < 5) "файла" else "файлов"} — больше ${Broadcast.MAX_PER_MESSAGE} в одном сообщении: уменьшите число фото в сообщении или уберите документы.",
                    )
                }
            }
            if (!trial && c.phase == Broadcast.Phase.DRAFT) throw IllegalStateException("Сначала отправьте пробную партию и проверьте, как дошли сообщения.")
            c.phase = if (trial) Broadcast.Phase.TRIAL else Broadcast.Phase.RUNNING
            c.trialLeft = if (trial) c.limits.trial else 0
            c.stopReason = ""
            if (c.createdAt == 0L) c.createdAt = nowSecs()
            save()
            off.clear()
            errors.clear()
            notFoundRow = 0
            doing = "Запуск…"
        }
    }

    fun stop(reason: String) {
        synchronized(lock) {
            val c = book.campaign
            if (c.phase.live) {
                c.phase = Broadcast.Phase.PAUSED
                c.stopReason = reason
                save()
            }
        }
        release()
        changed()
    }

    /** The account was removed: it leaves the campaign, and its send log and rest go. */
    fun forget(id: String) {
        synchronized(lock) {
            book.campaign.accounts = book.campaign.accounts.filter { it != id }
            book.log.remove(id)
            book.cooldown.remove(id)
            woken.remove(id)
            nextAt.remove(id)
            errors.remove(id)
            off.remove(id)
            save()
        }
        changed()
    }

    /** Lets the accounts used by the broadcast fall asleep again (the one in the middle of a send stays). */
    private fun release() {
        synchronized(lock) {
            val busy = current?.first
            woken.keys.retainAll { it == busy }
        }
        changed()
    }

    private fun stamp(secs: Long): String =
        java.text.SimpleDateFormat("yyyy-MM-dd HH-mm", java.util.Locale.ROOT).format(java.util.Date(secs * 1000))

    private fun notFoundTxt(): String {
        val text = synchronized(lock) { Broadcast.notFoundLines(book.campaign.recipients) }
        if (text.isEmpty()) throw IllegalStateException("Нет номеров, которых не нашёл Max.")
        return hub.downloads.saveBytes("Нет в Max ${stamp(nowSecs())}.txt", "text/plain", text.toByteArray())
            ?: throw IllegalStateException("Не удалось сохранить файл.")
    }

    private fun report(): String {
        val names = accountsNow().toMap()
        val text = synchronized(lock) { Broadcast.report(book.campaign, names, ::stamp) }
        return hub.downloads.saveBytes("Рассылка ${stamp(nowSecs())}.csv", "text/csv", text.toByteArray())
            ?: throw IllegalStateException("Не удалось сохранить отчёт.")
    }

    // ---------- the page ----------

    private fun nonce() = "%016x".format(rand())

    /** Runs a script in the account's page on the main thread; returns the page title if it is a report, null = no page. */
    private fun eval(id: String, script: String, wantTitle: Boolean = true): String? {
        var out: String? = null
        val done = CountDownLatch(1)
        main.post {
            val w = hub.pages[id]?.web
            if (w == null) {
                done.countDown()
                return@post
            }
            if (!wantTitle) {
                w.evaluateJavascript(script, null)
                out = ""
                done.countDown()
                return@post
            }
            w.evaluateJavascript("$script\n;(function(){var t=document.title||'';return t.indexOf('\\u2063HV')===0?t:''})()") { v ->
                out = try {
                    JSONArray("[$v]").optString(0, "")
                } catch (_: Exception) {
                    ""
                }
                done.countDown()
            }
        }
        done.await(6, TimeUnit.SECONDS)
        return out
    }

    private class Step(val r: String, val text: String = "", val phase: String = "", val fmt: String = "")

    /** Sends one message through the account's page; blocks up to the job's timeout. */
    private fun runJob(account: String, phone: String, text: String, files: List<Broadcast.Attachment>): Step {
        val n = nonce()
        val meta = ArrayList<Triple<String, String, Int>>()
        val parts = ArrayList<String>()
        for ((i, a) in files.withIndex()) {
            val bytes = filePath(a.id)?.takeIf { it.isFile }?.readBytes() ?: return Step("attach_missing", a.name)
            val b64 = Base64.getEncoder().encodeToString(bytes)
            val pieces = b64.chunked(CHUNK)
            pieces.forEachIndexed { j, p ->
                parts += "(() => { const P = window.__hvbParts || (window.__hvbParts = {}); const f = P['$n'] || (P['$n'] = {}); f['$i:$j'] = '$p'; })();"
            }
            meta += Triple(a.name, a.mime, pieces.size)
        }
        val script = pageJs.replace("__JOB__", Broadcast.stepJob(n, phone, text, meta).toString())
        val timeout = JOB_TIMEOUT_MS + 60_000L + parts.size * 4_000L
        val started = SystemClock.elapsedRealtime()
        for (p in parts) if (eval(account, p, wantTitle = false) == null) return Step("no_page")
        parts.clear()
        val res = poll(account, script, "$TAG$n:", started, timeout)
        eval(account, CLEANUP, wantTitle = false)
        return res
    }

    private fun poll(account: String, script: String, prefix: String, started: Long, timeout: Long): Step {
        while (true) {
            val el = SystemClock.elapsedRealtime() - started
            if (el > timeout) return Step("timeout")
            if (!live && el < 2000) return Step("cancelled")
            val t = eval(account, script) ?: return Step("no_page")
            if (t.startsWith(prefix)) {
                val o = runCatching { JSONObject(t.substring(prefix.length)) }.getOrNull() ?: return Step("error")
                return Step(o.optString("r", "error"), o.optString("text"), o.optString("phase"), o.optString("fmt"))
            }
            Thread.sleep(STEP_MS)
        }
    }

    /** Wakes the account page and keeps it loaded while the broadcast uses it; true once it had time to load. */
    private fun holdAwake(id: String): Boolean {
        val t = SystemClock.elapsedRealtime()
        val loaded = onMain { hub.pages[id]?.let { it.web != null && !it.asleep } } ?: false
        var wake = false
        val ok = synchronized(lock) {
            if (!loaded) {
                wake = true
                woken[id] = t
                false
            } else {
                wake = id !in woken
                // loaded before the broadcast needed it: no wait
                val since = woken.getOrPut(id) { t - WAKE_GRACE_MS }
                t - since >= WAKE_GRACE_MS
            }
        }
        if (wake) changed()
        return ok
    }

    /** One turn of the sender: picks the next person and a free account, sends, records. */
    private fun tick() {
        if (hub.demo) return
        val known = accountsNow()
        val knownIds = known.map { it.first }
        data class Next(val phone: String, val name: String, val variants: List<String>, val atts: List<Broadcast.Attachment>, val accounts: List<String>, val limits: Broadcast.Limits)
        val next = synchronized(lock) {
            val c = book.campaign
            if (!c.phase.live) return
            if (c.phase == Broadcast.Phase.TRIAL && c.trialLeft <= 0) {
                c.phase = Broadcast.Phase.TRIAL_DONE
                save()
                doing = ""
                null
            } else {
                val r = c.recipients.firstOrNull { it.status == Broadcast.RStatus.PENDING }
                if (r == null) {
                    c.phase = Broadcast.Phase.DONE
                    save()
                    doing = ""
                    null
                } else {
                    Next(r.phone, r.name, c.variants.toList(), c.attachments.toList(), c.accounts.toList(), c.limits)
                }
            }
        }
        if (next == null) {
            release()
            return
        }

        // a free account: in the campaign, not switched off, pause over, under the limits; the least used today
        val now = nowSecs()
        val t = SystemClock.elapsedRealtime()
        val shownId = onMain { if (hub.visible && !hub.panelOpen) hub.store.active else null }
        var busyShown = false
        var soonest: Long? = null
        var best: Pair<String, Int>? = null
        synchronized(lock) {
            for (id in next.accounts.filter { it in knownIds }) {
                if (id in off) continue
                if (id == shownId) {
                    busyShown = true
                    continue
                }
                val rest = ((book.cooldown[id] ?: 0L) - now).coerceAtLeast(0)
                val log = book.log[id] ?: emptyList<Long>()
                val pause = ((nextAt[id] ?: 0L) - t).coerceAtLeast(0) / 1000
                val wait = maxOf(pause, Broadcast.limitWait(log, now, next.limits), rest)
                if (wait > 0) {
                    soonest = soonest?.let { minOf(it, wait) } ?: wait
                    continue
                }
                val day = log.count { it + 86_400 > now }
                if (best == null || day < best!!.second) best = id to day
            }
        }
        val account = best?.first
        if (account == null) {
            when {
                busyShown && soonest == null ->
                    setDoing("Ждём: аккаунт для отправки сейчас открыт у вас на экране. Переключитесь на другой аккаунт или в настройки.")
                soonest != null -> setDoing("Пауза: следующее сообщение через ${Broadcast.human(soonest!!)}")
                else -> {
                    stop(noSendersReason(next.accounts, known.toMap()))
                    setDoing("")
                }
            }
            return
        }
        if (!holdAwake(account)) return setDoing("Загружается аккаунт для отправки…")
        if (!hub.pageClaim(account, WHO)) return setDoing("Ждём: в этом аккаунте сейчас работают автоответы или автоповтор")

        val (variant, files) = synchronized(lock) {
            val v = Broadcast.pickVariant(next.variants.size, lastVariant, rand())
            val f = Broadcast.pickFiles(next.atts, v, next.limits.photos, lastPhotos, ::rand)
            lastVariant = v
            lastPhotos = f.filter { it.isMedia }.map { it.id }
            v to f
        }
        val text = Broadcast.render(next.variants[variant], next.name)
        val photos = files.filter { it.isMedia }.map { it.name }
        synchronized(lock) {
            // marked before the page acts: if the app dies mid-send, this person is never written to a second time
            book.campaign.recipients.firstOrNull { it.phone == next.phone }?.let { r ->
                r.status = Broadcast.RStatus.UNKNOWN
                r.account = account
                r.at = nowSecs()
                r.variant = variant
                r.photos = photos.toMutableList()
                r.note = "отправка была прервана"
            }
            book.donePhones += next.phone
            save()
            current = account to next.phone
            doing = "Отправляется: ${next.phone}"
        }
        changed()

        val res = try {
            runJob(account, next.phone, text, files)
        } finally {
            hub.pageRelease(account)
        }
        if (res.r == "cancelled") {
            synchronized(lock) {
                current = null
                book.donePhones.remove(next.phone)
                book.campaign.recipients.firstOrNull { it.phone == next.phone }?.reset()
                save()
            }
            changed()
            return
        }
        val out = Broadcast.outcome(res.r, res.text, res.phase)
        var stopReason: String? = null
        synchronized(lock) {
            current = null
            nextAt[account] = SystemClock.elapsedRealtime() + Broadcast.pauseSecs(next.limits, rand()) * 1000
            // looked up again by number: the list may have changed while the page worked
            val r = book.campaign.recipients.firstOrNull { it.phone == next.phone } ?: Broadcast.Recipient(next.phone)
            r.account = account
            r.at = nowSecs()
            r.variant = variant
            r.photos = photos.toMutableList()
            var counted = false
            var cool = false
            when (out) {
                Broadcast.Outcome.Sent -> {
                    r.status = Broadcast.RStatus.SENT
                    r.note = if (res.fmt == "lost") "ушло без выделения: Max не принял жирный/курсив" else ""
                    counted = true
                    errors[account] = 0
                    notFoundRow = 0
                }
                Broadcast.Outcome.NotFound -> {
                    r.status = Broadcast.RStatus.NOT_FOUND
                    r.note = "Max не нашёл номер (нет в Max или скрыт поиск по номеру)"
                    notFoundRow++
                    if (notFoundRow >= Broadcast.NOT_FOUND_STOP) {
                        stopReason = "${Broadcast.NOT_FOUND_STOP} номеров подряд не нашлись в Max. Проверьте список: частые поиски несуществующих номеров Max считает подозрительными."
                    }
                }
                is Broadcast.Outcome.Failed -> {
                    r.status = Broadcast.RStatus.FAILED
                    r.note = out.why
                    val n = (errors[account] ?: 0) + 1
                    errors[account] = n
                    if (n >= next.limits.stopErrors) off[account] = "$n ошибки подряд, последняя: ${out.why}"
                }
                is Broadcast.Outcome.Unknown -> {
                    r.status = Broadcast.RStatus.UNKNOWN
                    r.note = out.why
                    counted = true
                    val n = (errors[account] ?: 0) + 1
                    errors[account] = n
                    if (n >= next.limits.stopErrors) off[account] = "ошибки подряд: ${out.why}"
                }
                is Broadcast.Outcome.Limited -> {
                    if (out.afterSend) {
                        r.status = Broadcast.RStatus.UNKNOWN
                        counted = true
                    } else {
                        r.reset()
                    }
                    r.note = out.why
                    off[account] = out.why
                    cool = true
                    stopReason = "${out.why}. Рассылка остановлена, чтобы аккаунт не заблокировали. Сделайте перерыв хотя бы на сутки и уменьшите лимиты."
                }
                is Broadcast.Outcome.AccountOff -> {
                    r.reset()
                    off[account] = out.why
                }
            }
            if (cool) book.cooldown[account] = nowSecs() + Broadcast.COOLDOWN_SECS
            if (!counted) book.donePhones.remove(next.phone)
            if (counted) {
                val log = book.log.getOrPut(account) { mutableListOf() }
                log += nowSecs()
                val cutoff = nowSecs() - 86_400
                log.removeAll { it <= cutoff }
                if (book.campaign.phase == Broadcast.Phase.TRIAL) book.campaign.trialLeft = (book.campaign.trialLeft - 1).coerceAtLeast(0)
            } else if (book.campaign.phase == Broadcast.Phase.TRIAL && (out == Broadcast.Outcome.NotFound || out is Broadcast.Outcome.Failed)) {
                book.campaign.trialLeft = (book.campaign.trialLeft - 1).coerceAtLeast(0)
            }
            doing = ""
            save()
        }
        stopReason?.let(::stop)
        if (!live) release()
        changed()
    }

    private fun noSendersReason(accounts: List<String>, names: Map<String, String>): String {
        val lines = synchronized(lock) {
            accounts.mapNotNull { id -> names[id]?.let { name -> off[id]?.let { "«$name» — $it" } } }
        }
        if (lines.isEmpty()) return "Не осталось аккаунтов, которые могут отправлять: отмеченных аккаунтов больше нет в приложении. Отметьте аккаунт ниже."
        return "Не осталось аккаунтов, которые могут отправлять. ${lines.joinToString("; ")}. Исправьте и нажмите «Продолжить рассылку»: номера, которым не отправлено, остались в очереди."
    }

    companion object {
        const val TAG = "\u2063HVB:"
        private const val WHO = "broadcast"
        private const val STEP_MS = 800L
        private const val JOB_TIMEOUT_MS = 90_000L
        private const val WAKE_GRACE_MS = 25_000L
        private const val CHUNK = 512 * 1024
        private const val CLEANUP =
            "(() => { const s = window.__hvb; if (s && document.title.startsWith('\\u2063HVB:')) document.title = s.oldTitle || ''; delete window.__hvb; delete window.__hvbParts; })();"
    }
}
