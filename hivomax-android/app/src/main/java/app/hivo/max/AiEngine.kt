package app.hivo.max

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * «Автоответы» at work: answers people who write to an account first, in private chats, with the AI service the
 * user set ([Ai], [AiNet]); the rules are [AutoReply]. The same design as the desktop's hivomax/src/autoreply.rs:
 *
 * - every enabled account gets a worker thread that runs the desktop's page script (hivomax/src/autoreply.js,
 *   copied into assets/inject/ at build time) in the account's page about every 2.5 s ('scan'): chats with an
 *   unread counter in the list, the chat open now;
 * - a private chat with a new message from the person is opened ('open'), its last ~20 messages are read, the
 *   reply pause is waited out, the rules decide, the AI answers within 45 s, and the desktop's broadcast step
 *   (hivomax/src/broadcast.js, `job.here`) types the reply into that chat's field and presses send, checking the
 *   chat did not change and the field held no draft;
 * - on a phone Max shows the list or one chat, never both: after a chat the bot goes back to the list ('list').
 *
 * Results come back as the page title the script sets (read right after the script by evaluateJavascript);
 * [Hub.onTitle] ignores such titles. Accounts with the bot on are kept awake ([wantsAwake]). An account shown
 * on screen is answered only after the user has not touched its page for 2 minutes and its field is empty.
 * Nothing here logs a key or a message text.
 */
class AiEngine(private val hub: Hub) {
    private val app = hub.app
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private val lock = Any()
    private val file = AtomicFile(File(app.filesDir, "autoreply.json"))
    private val keyFile = AtomicFile(File(app.filesDir, "autoreply-key"))
    private var book = AutoReply.Book()
    private var key: String? = null
    private val workers = HashSet<String>()
    private val status = HashMap<String, String>()
    private val woken = HashMap<String, Long>()
    /** Account → the chat its page shows now (href, name), from the last scan; for the chat bar. */
    private val openChat = HashMap<String, Pair<String, String>>()
    private val rnd = SecureRandom()

    private val watchJs by lazy { asset("inject/autoreply.js") }
    private val stepJs by lazy { asset("inject/broadcast.js") }

    private fun asset(name: String) = app.assets.open(name).bufferedReader().use { it.readText() }

    init {
        load()
        main.postDelayed(::supervise, 3000)
    }

    // ---------- storage ----------

    private fun load() {
        val b = try {
            AutoReply.Book.fromJson(JSONObject(String(file.readFully())))
        } catch (_: Exception) {
            AutoReply.Book()
        }
        val k = try {
            Secret.open(String(keyFile.readFully()).trim())
        } catch (_: Exception) {
            null
        }
        synchronized(lock) {
            book = b
            key = k?.takeIf { it.isNotEmpty() }
        }
    }

    private fun write(f: AtomicFile, data: ByteArray) {
        val out = f.startWrite()
        try {
            out.write(data)
            f.finishWrite(out)
            Saves.ok(f.baseFile.name)
        } catch (_: Exception) {
            f.failWrite(out)
            Saves.failed(f.baseFile.name)
        }
    }

    /** Call with [lock] held. */
    private fun save() = write(file, book.toJson().toString(1).toByteArray())

    private fun saveKey(k: String?) {
        if (k == null) keyFile.delete() else runCatching { write(keyFile, Secret.seal(k).toByteArray()) }
    }

    private fun now() = System.currentTimeMillis() / 1000

    // ---------- state ----------

    private fun hasKey() = !key.isNullOrEmpty() || book.config.provider.keyless

    /** The AI bot is on for this account and may run (not paused). Call with [lock] held. */
    private fun aiOn(id: String) = book.config.enabled && hasKey() && id in book.config.accounts && !book.paused.containsKey(id)

    /** The after-hours text is on for this account (not paused), at any hour. Call with [lock] held. */
    private fun nightOn(id: String) = book.night.enabled && id in book.night.accounts && !book.paused.containsKey(id)

    /** The account needs its watcher now: the AI bot, or the after-hours text in its hours. Call with [lock] held. */
    private fun active(id: String) = aiOn(id) || (nightOn(id) && book.night.keyAt(now()) != null)

    /** The last time someone used Hivo Max on screen (elapsedRealtime); 0 = not since the start. */
    @Volatile
    private var presentAt = 0L
    private val startedAt = SystemClock.elapsedRealtime()

    /** Notes the moment someone uses Hivo Max (the app on screen and touched in the last minute; called every 2 s). */
    private fun markPresent() {
        val here = !hub.demo && hub.visible && SystemClock.elapsedRealtime() - hub.touchedAt < Night.INPUT_MS
        if (here) presentAt = SystemClock.elapsedRealtime()
    }

    /** The manager is away: nobody used Hivo Max for `awayMin` minutes (0 = always). */
    private fun away(awayMin: Int): Boolean {
        if (awayMin == 0) return true
        val since = if (presentAt == 0L) startedAt else presentAt
        return SystemClock.elapsedRealtime() - since >= awayMin * 60_000L
    }

    /** Minutes since someone last used Hivo Max (for the settings page). */
    private fun awayFor() = (SystemClock.elapsedRealtime() - (if (presentAt == 0L) startedAt else presentAt)) / 60_000

    /** The account should stay loaded for the bot. */
    fun wantsAwake(id: String) = !hub.demo && !hub.safeMode && synchronized(lock) { active(id) }

    /** The account was removed: everything the bot kept about it goes (settings, chats, limits, pause). */
    fun forget(id: String) {
        synchronized(lock) {
            book.config.accounts.remove(id)
            book.night.accounts.remove(id)
            book.chats.remove(id)
            book.sent.remove(id)
            book.paused.remove(id)
            book.limitNoted.remove(id)
            status.remove(id)
            woken.remove(id)
            openChat.remove(id)
            save()
        }
        changed()
    }

    /** For the strip's button: "on", "paused" or "off". */
    fun mark(): String = synchronized(lock) {
        val c = book.config
        when {
            book.night.enabled && book.night.accounts.isNotEmpty() && (!c.enabled || c.accounts.isEmpty()) ->
                if (book.night.accounts.all { book.paused.containsKey(it) }) "paused" else "on"
            !c.enabled || c.accounts.isEmpty() -> "off"
            !hasKey() || c.accounts.all { book.paused.containsKey(it) } -> "paused"
            else -> "on"
        }
    }

    /** What the chat bar shows for the open account's open chat, or null. */
    data class Bar(val quiet: Boolean, val title: String, val sub: String, val action: String, val account: String, val key: String)

    fun bar(accountId: String?): Bar? {
        val id = accountId ?: return null
        if (hub.demo) return null
        synchronized(lock) {
            if (!book.config.enabled || id !in book.config.accounts) return null
            val (href, name) = openChat[id] ?: return null
            val n = now()
            val recs = book.chats[id]
            val rec = AutoReply.findRec(recs, href, name)
            if (rec?.group == true) return null
            val k = AutoReply.chatKey(href, name)
            val sent = AutoReply.sentInDay(book.sent[id], n)
            val paused = book.paused[id]
            return when {
                paused != null -> Bar(true, "Автоответы на паузе в этом аккаунте", paused, "", id, k)
                rec != null && AutoReply.isQuiet(rec, n) -> Bar(
                    true, "Бот молчит в этом чате",
                    (rec.stopped ?: "пауза до ${hm(rec.pausedUntil)}${if (rec.pauseReason.isNotEmpty()) " · " + rec.pauseReason else ""}")
                        .replaceFirstChar { it.uppercase() },
                    "Вернуть боту", id, k,
                )
                else -> Bar(false, "Бот отвечает в этом чате", "Автоответы · сегодня ответов: $sent из ${book.config.dailyLimit}", "Пауза", id, k)
            }
        }
    }

    private fun hm(sec: Long): String {
        val c = java.util.Calendar.getInstance().apply { timeInMillis = sec * 1000 }
        return "%02d:%02d".format(java.util.Locale.ROOT, c.get(java.util.Calendar.HOUR_OF_DAY), c.get(java.util.Calendar.MINUTE))
    }

    /** The bar's button: «Пауза» stops the bot in that chat, «Вернуть боту» resumes it. */
    fun barAction(b: Bar) {
        synchronized(lock) {
            val recs = book.recs(b.account)
            val (href, name) = openChat[b.account] ?: (b.key to "")
            val rec = AutoReply.findRec(recs, href, name) ?: AutoReply.ChatRec(name = name, href = href).also { recs[b.key] = it }
            if (b.quiet) {
                rec.stopped = null
                rec.pausedUntil = 0
                rec.pauseReason = ""
                book.log(now(), b.account, rec.name, "", "resumed", "Бот снова отвечает в этом чате")
            } else {
                rec.stopped = "остановлено вами"
                book.log(now(), b.account, rec.name, "", "paused", "Бот не отвечает в этом чате")
            }
            save()
        }
        changed()
    }

    fun view(): JSONObject {
        val ids = hub.store.accounts.map { it.id }
        synchronized(lock) {
            val n = now()
            fun pick(keep: (AutoReply.ChatRec) -> Boolean) = book.chats.filterKeys { it in ids }.flatMap { (acc, m) ->
                m.filter { keep(it.value) }.map { (k, r) -> Triple(acc, k, r) }
            }
            fun chatJson(t: Triple<String, String, AutoReply.ChatRec>) = JSONObject().put("account", t.first).put("key", t.second)
                .put("name", t.third.name).put("stopped", t.third.stopped ?: JSONObject.NULL).put("paused_until", t.third.pausedUntil)
                .put("reason", t.third.pauseReason).put("replied_at", t.third.repliedAt)
            val quiet = pick { AutoReply.isQuiet(it, n) }.sortedBy { it.third.name }
            val answering = pick { AutoReply.isAnswering(it, n) }.sortedWith(compareByDescending<Triple<String, String, AutoReply.ChatRec>> { it.third.repliedAt }.thenBy { it.third.name })
            val accounts = JSONArray()
            ids.forEach { id ->
                accounts.put(
                    JSONObject().put("id", id).put("on", id in book.config.accounts).put("paused", book.paused[id] ?: JSONObject.NULL)
                        .put("status", status[id] ?: "").put("sent_day", AutoReply.sentInDay(book.sent[id], n)),
                )
            }
            return JSONObject()
                .put("config", book.config.toJson())
                .put("has_key", !key.isNullOrEmpty())
                .put("accounts", accounts)
                .put("chats", JSONArray().also { a -> quiet.forEach { a.put(chatJson(it)) } })
                .put("answering", JSONArray().also { a -> answering.forEach { a.put(chatJson(it)) } })
                .put("journal", JSONArray().also { a -> book.journal.reversed().take(80).forEach { a.put(it.toJson()) } })
                .put("idle_min", AutoReply.IDLE_MS / 60_000)
                .put("operator_pause_min", book.config.operatorPauseMin)
                .put("providers", Ai.catalog())
                .put("night", book.night.toJson())
                .put("night_now", book.night.keyAt(n) != null)
                .put("away_for", awayFor())
                .put("night_log", JSONArray().also { a -> book.journal.reversed().filter { it.result == "night" }.take(30).forEach { a.put(it.toJson()) } })
        }
    }

    /** Tells the settings page, the strip and the chat bar; wakes or lets sleep the accounts. */
    private fun changed() = main.post {
        hub.reconcile()
        hub.changed()
    }

    // ---------- the settings page (SettingsPanel → «ai» commands) ----------

    /** Runs one command of the module page; [reply] gets (ok, value) on the main thread. */
    fun command(cmd: String, a: JSONObject, reply: (Boolean, Any?) -> Unit) {
        fun done(ok: Boolean, v: Any?) = main.post { reply(ok, v) }
        fun later(block: () -> Any?) = io.execute {
            try {
                done(true, block())
            } catch (e: Ai.AiError) {
                done(false, e.message ?: "ошибка")
            } catch (e: Exception) {
                done(false, "Ошибка: ${e.javaClass.simpleName}")
            }
        }
        when (cmd) {
            "ai_get" -> done(true, view())
            "ai_set" -> later {
                set(a.optJSONObject("config") ?: JSONObject(), if (a.isNull("key") || !a.has("key")) null else a.optString("key"))
                view()
            }
            "ai_account" -> {
                synchronized(lock) {
                    val id = a.optString("id")
                    if (a.optBoolean("on")) book.config.accounts.add(id) else book.config.accounts.remove(id)
                    save()
                }
                changed()
                done(true, null)
            }
            "ai_pause" -> {
                synchronized(lock) {
                    val id = a.optString("id")
                    if (a.optBoolean("paused")) {
                        book.paused[id] = "поставлено вами"
                        book.log(now(), id, "", "", "paused", "Автоответы поставлены на паузу вручную")
                    } else if (book.paused.remove(id) != null) {
                        book.log(now(), id, "", "", "resumed", "Автоответы снова отвечают")
                    }
                    save()
                }
                changed()
                done(true, null)
            }
            "ai_chat" -> {
                val err = synchronized(lock) {
                    val account = a.optString("account")
                    val rec = book.chats[account]?.get(a.optString("key")) ?: return@synchronized "Чат не найден"
                    when (a.optString("action")) {
                        "resume" -> {
                            rec.stopped = null
                            rec.pausedUntil = 0
                            rec.pauseReason = ""
                            book.log(now(), account, rec.name, "", "resumed", "Бот снова отвечает в этом чате")
                        }
                        "stop" -> {
                            rec.stopped = "остановлено вами"
                            book.log(now(), account, rec.name, "", "paused", "Бот не отвечает в этом чате")
                        }
                        else -> return@synchronized "unknown action"
                    }
                    save()
                    null
                }
                changed()
                done(err == null, err)
            }
            // «Автоответ в нерабочее время» (hivomax/ui/night.js): the whole setting at once
            "night_set" -> {
                val err = try {
                    val c = Night.Config.fromJson(a.optJSONObject("config")).clean()
                    synchronized(lock) {
                        book.night = c
                        save()
                    }
                    null
                } catch (e: IllegalArgumentException) {
                    e.message ?: "ошибка"
                }
                changed()
                if (err == null) done(true, view()) else done(false, err)
            }
            "ai_journal_clear" -> {
                synchronized(lock) {
                    book.journal.clear()
                    save()
                }
                changed()
                done(true, null)
            }
            "ai_detect" -> {
                val c = Ai.detect(a.optString("key"))
                done(true, JSONObject().put("provider", c.firstOrNull()?.id ?: JSONObject.NULL).put("sure", c.size == 1))
            }
            "ai_models" -> later {
                models(
                    Ai.Provider.of(if (a.isNull("provider")) null else a.optString("provider")),
                    a.optString("baseUrl"),
                    if (a.isNull("key")) null else a.optString("key"),
                )
            }
            "ai_test" -> later { test() }
            else -> done(false, "unknown command")
        }
    }

    /** Saves the settings. `newKey`: null keeps the stored key, "" removes it, anything else replaces it. */
    private fun set(o: JSONObject, newKey: String?) {
        val cfg = AutoReply.Config.fromJson(o).clean()
        synchronized(lock) {
            if (newKey == null && !AutoReply.keyFits(key, book.config.provider, cfg.provider)) {
                key = null
                saveKey(null)
            }
            val k = newKey?.trim()
            when {
                k == null -> {}
                k.isEmpty() -> {
                    key = null
                    saveKey(null)
                }
                k.any { it.isISOControl() } || k.length > 400 -> throw Ai.AiError("Ключ API выглядит неправильно")
                else -> {
                    key = k
                    saveKey(k)
                }
            }
            // the per-account switches have their own command
            cfg.accounts.clear()
            cfg.accounts.addAll(book.config.accounts)
            book.config = cfg
            save()
        }
        changed()
    }

    private fun models(provider: Ai.Provider?, baseUrl: String, typedKey: String?): JSONObject {
        val (saved, savedFor, savedBase) = synchronized(lock) { Triple(key ?: "", book.config.provider, book.config.baseUrl) }
        val typed = typedKey?.trim()?.takeIf { it.isNotEmpty() }
        val candidates = provider?.let { listOf(it) } ?: Ai.detect(typed ?: saved)
        if (candidates.isEmpty()) throw Ai.AiError("Не удалось определить сервис по ключу — выберите его в списке")
        var firstErr: String? = null
        for (p in candidates) {
            val k = typed ?: if (AutoReply.keyFits(saved, savedFor, p) && (!p.ownBase || baseUrl.trim() == savedBase.trim())) saved else ""
            try {
                val list = AiNet.listModels(p, baseUrl, k)
                return JSONObject().put("provider", p.id)
                    .put("models", JSONArray().also { arr -> list.forEach { arr.put(it.toJson()) } })
                    .put("recommended", list.firstOrNull { it.recommended }?.id ?: "")
            } catch (e: Ai.AiError) {
                if (firstErr == null) firstErr = e.message
            }
        }
        throw Ai.AiError(Ai.explain(firstErr ?: ""))
    }

    /** «Проверить»: one question to the AI with the saved settings. */
    private fun test(): String {
        val (cfg, k) = synchronized(lock) { book.config.copy() to (key ?: "") }
        val started = SystemClock.elapsedRealtime()
        val r = try {
            AiNet.ask(Ai.Target(cfg.provider, cfg.baseUrl, cfg.model, k), cfg.persona, cfg.knowledge, listOf(Ai.ChatMsg(false, "Здравствуйте! Вы кто?")))
        } catch (e: Ai.AiError) {
            throw Ai.AiError(Ai.explain(e.message ?: ""))
        }
        val secs = "%.1f".format(java.util.Locale.ROOT, (SystemClock.elapsedRealtime() - started) / 1000.0).replace('.', ',')
        var out = "Работает: ${cfg.model}, ответ за $secs с. «${r.reply.take(200)}»"
        if (r.handoff) out += " (ИИ передал бы этот диалог человеку)"
        return out
    }

    /** Accounts whose page waits for an answer of the AI ([help]). */
    private val helping = java.util.Collections.synchronizedSet(mutableSetOf<String>())

    /** The last question: WebView may tell one title twice. */
    private var helpNonce = ""

    /** «ИИ» in a chat (labels.js): the page asks, the answer returns into the page. One at a time per account. */
    fun help(id: String, report: String) {
        val (nonce, job) = AiHelp.parseReport(report) ?: return
        if (nonce == helpNonce) return
        helpNonce = nonce
        fun tell(ok: Boolean, text: String) = main.post {
            hub.pages[id]?.web?.evaluateJavascript("window.__hvAiDone && window.__hvAiDone('$nonce', $ok, ${JSONObject.quote(text)})", null)
        }
        if (job == null) {
            tell(false, "Не удалось прочитать сообщения чата")
            return
        }
        if (!helping.add(id)) {
            tell(false, "ИИ ещё отвечает на прошлый вопрос. Подождите немного")
            return
        }
        io.execute {
            try {
                val (cfg, k) = synchronized(lock) { book.config.copy() to (key ?: "") }
                tell(true, AiHelp.run(Ai.Target(cfg.provider, cfg.baseUrl, cfg.model, k), cfg.persona, cfg.knowledge, job))
            } catch (e: Ai.AiError) {
                tell(false, Ai.explain(e.message ?: ""))
            } catch (_: Exception) {
                tell(false, "ИИ не ответил. Попробуйте ещё раз")
            } finally {
                helping.remove(id)
            }
        }
    }

    // ---------- the page ----------

    /** Runs a script in the account's page on the main thread; returns the page title it leaves if it is a report. */
    private fun eval(id: String, script: String): String? {
        var out: String? = null
        val done = CountDownLatch(1)
        main.post {
            val w = hub.pages[id]?.web
            if (w == null) {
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
        done.await(4, TimeUnit.SECONDS)
        return out
    }

    private fun nonce() = ByteArray(8).also(rnd::nextBytes).joinToString("") { "%02x".format(it) }

    /** Runs a page script with `job` until it reports or `timeoutMs`. */
    private fun runJob(id: String, js: String, tag: String, cleanup: String, job: JSONObject, timeoutMs: Long): JSONObject? {
        val n = nonce()
        job.put("nonce", n)
        val script = js.replace("__JOB__", job.toString())
        val started = SystemClock.elapsedRealtime()
        val prefix = "$tag$n:"
        var res: JSONObject? = null
        while (SystemClock.elapsedRealtime() - started < timeoutMs) {
            val t = eval(id, script) ?: break
            if (t.startsWith(prefix)) {
                res = runCatching { JSONObject(t.substring(prefix.length)) }.getOrNull()
                break
            }
            Thread.sleep(STEP_MS)
        }
        eval(id, cleanup)
        return res
    }

    private fun watch(id: String, job: JSONObject, timeoutMs: Long) = runJob(id, watchJs, WATCH_TAG, WATCH_CLEANUP, job, timeoutMs)

    private fun read(id: String): JSONObject? = watch(id, JSONObject().put("mode", "read"), 6000)?.takeIf { it.optString("r") == "chat" }

    /** Types `text` into the chat open in the account's page and sends it (the desktop's broadcast step). */
    private fun sendHere(id: String, text: String): JSONObject {
        val job = JSONObject().put("here", true).put("phone", "").put("text", text).put("marks", JSONArray())
            .put("files", JSONArray()).put("uploadMs", 60000)
        return runJob(id, stepJs, STEP_TAG, STEP_CLEANUP, job, 40_000) ?: JSONObject().put("r", "timeout")
    }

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

    /** The account is on screen now (the app open on it, settings closed). */
    private fun shown(id: String) = onMain { hub.visible && !hub.panelOpen && hub.store.active == id } ?: true

    /** The page is loaded and has had time to load if it was woken for the bot. */
    private fun pageReady(id: String): Boolean {
        val loaded = onMain { hub.pages[id]?.web != null } ?: false
        val t = SystemClock.elapsedRealtime()
        synchronized(lock) {
            if (!loaded) {
                woken[id] = t
                return false
            }
            val since = woken.getOrPut(id) { t - WAKE_GRACE_MS }
            return t - since >= WAKE_GRACE_MS
        }
    }

    private fun setStatus(id: String, text: String) {
        val was = synchronized(lock) { status.put(id, text) }
        if (was != text) changed()
    }

    private fun pauseAccount(id: String, chat: String, why: String) {
        synchronized(lock) {
            book.paused[id] = why.take(200)
            book.log(now(), id, chat, "", "error", "$why. Аккаунт на паузе — нажмите «Продолжить», когда проверите.")
            save()
        }
        changed()
    }

    // ---------- the worker ----------

    private fun wanted(): List<String> {
        if (hub.demo || hub.safeMode) return emptyList()
        val ids = onMain { hub.store.accounts.map { it.id } } ?: return emptyList()
        return synchronized(lock) { ids.filter(::active) }
    }

    /** Keeps one worker per account with the bot on (checked every 2 s on the main thread, run on their own). */
    private fun supervise() {
        main.postDelayed(::supervise, 2000)
        markPresent()
        io.execute {
            for (id in wanted()) {
                if (!synchronized(lock) { workers.add(id) }) continue
                Thread({
                    try {
                        while (true) {
                            Thread.sleep(SCAN_MS)
                            if (id !in wanted()) break
                            try {
                                turn(id)
                            } catch (_: InterruptedException) {
                                break
                            } catch (_: Exception) {
                                setStatus(id, "ошибка, пробует снова")
                            }
                        }
                    } finally {
                        synchronized(lock) {
                            workers.remove(id)
                            status.remove(id)
                            openChat.remove(id)
                        }
                        changed()
                    }
                }, "hivo-ai").apply { isDaemon = true }.start()
            }
        }
    }

    /** One look at the account; answers one chat if one is due. */
    private fun turn(id: String) {
        // one module at a time drives the page (the repeat sends, the broadcast types)
        if (!hub.pageClaim(id, "ai")) return setStatus(id, "ждёт: страницу занял другой модуль")
        try {
            turnClaimed(id)
        } finally {
            hub.pageRelease(id)
        }
    }

    private fun turnClaimed(id: String) {
        val (paused, ai, nightCfg) = synchronized(lock) { Triple(book.paused.containsKey(id), aiOn(id), if (nightOn(id)) book.night else null) }
        if (paused) return
        // The AI bot answers at any hour; without it, the after-hours text in its hours when the manager is away.
        val nightKey: Long? = if (ai) {
            null
        } else {
            val cfg = nightCfg ?: return
            val k = cfg.keyAt(now()) ?: return setStatus(id, "автоответ ждёт ${cfg.from}")
            if (!away(cfg.awayMin)) return setStatus(id, "автоответ молчит: вы в Hivo Max")
            k
        }
        if (!pageReady(id)) return setStatus(id, "загружается")
        val scan = watch(id, JSONObject().put("mode", "scan"), 8000) ?: return setStatus(id, "страница Max не отвечает")
        if (scan.optString("r") == "logged_out") return setStatus(id, "аккаунт не вошёл в Max")
        val open = scan.optJSONObject("open")
        synchronized(lock) {
            if (open != null) openChat[id] = open.optString("href") to open.optString("name") else openChat.remove(id)
        }
        main.post { hub.changed() }
        if (scan.optInt("list") == 0 && open == null) return setStatus(id, "не нашёл список чатов (Max изменил вид?)")
        val isShown = shown(id)
        if (isShown && (scan.optLong("idle") < AutoReply.IDLE_MS || scan.optBoolean("draft"))) {
            return setStatus(id, "ждёт: вы работаете в этом аккаунте")
        }
        val narrow = scan.optBoolean("narrow")
        val n = now()
        val (openDue, pick) = synchronized(lock) {
            val recs = book.chats[id]
            val due = open != null && run {
                val r = AutoReply.findRec(recs, open.optString("href"), open.optString("name"))
                val last = open.optJSONObject("last")?.let(Ai.ChatMsg::fromJson)
                last != null && !last.out && (r == null || r.lastIn != AutoReply.hash(last.text)) && !AutoReply.blocked(r, n)
            }
            val chats = scan.optJSONArray("chats")?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } } ?: emptyList()
            due to if (due) null else AutoReply.listPick(chats, recs, n, book.config.skipMuted)
        }
        setStatus(id, "следит за новыми сообщениями")
        if (!openDue && pick == null) {
            // a phone left on a chat sees no list: back to it, so new chats show up
            if (narrow && open != null) watch(id, JSONObject().put("mode", "list"), 8000)
            return
        }
        if (nightKey != null) answerNight(id, if (openDue) null else pick, nightKey) else answer(id, if (openDue) null else pick)
        if (narrow) watch(id, JSONObject().put("mode", "list"), 8000)
        setStatus(id, "следит за новыми сообщениями")
    }

    private fun answer(id: String, pick: JSONObject?) {
        val cfg = synchronized(lock) { book.config.copy() }
        var chat = (
            if (pick == null) {
                read(id)
            } else {
                watch(id, JSONObject().put("mode", "open").put("name", pick.optString("name")).put("href", pick.optString("href")), 14_000)
                    ?.takeIf { it.optString("r") == "chat" }
            }
            ) ?: return
        // the reply pause: more messages may follow; wait while the person keeps writing
        if (cfg.pauseS > 0 && chat.optString("kind") == "private") {
            for (i in 0 until 3) {
                setStatus(id, "ждёт, допишет ли собеседник")
                Thread.sleep(cfg.pauseS * 1000L)
                val again = read(id) ?: return
                if (again.optString("href") != chat.optString("href")) return
                val more = AutoReply.tailIn(msgs(again)) != AutoReply.tailIn(msgs(chat))
                chat = again
                if (!more) break
            }
        }
        if (shown(id) && (chat.optLong("idle") < AutoReply.IDLE_MS || chat.optBoolean("draft"))) return
        val href = chat.optString("href")
        val name = chat.optString("name")
        val messages = msgs(chat)
        val ck = AutoReply.chatKey(href, name)
        val n = now()
        val lastIn = messages.lastOrNull { !it.out }?.text ?: ""
        val clock = if (chat.has("clock") && !chat.isNull("clock")) chat.optInt("clock") else null
        val (decision, recName) = synchronized(lock) {
            val sentToday = AutoReply.sentInDay(book.sent[id], n)
            val limit = book.config.dailyLimit
            val recs = book.recs(id)
            // a chat first met by name in the list now has its link
            if (!recs.containsKey(ck)) recs.remove(AutoReply.chatKey("", name))?.let { recs[ck] = it }
            val d = AutoReply.decide(recs[ck], chat.optString("kind"), messages, n, clock, sentToday, limit)
            val rec = recs.getOrPut(ck) { AutoReply.ChatRec() }
            AutoReply.remember(rec, name, href, messages, n)
            val nm = rec.name
            when (d) {
                AutoReply.Decision.Group -> rec.group = true
                AutoReply.Decision.OperatorPause -> {
                    rec.pausedUntil = n + book.config.operatorPauseMin * 60L
                    rec.pauseReason = "вы написали в чат сами"
                    book.log(n, id, nm, "", "operator", "Вы ответили в этом чате сами — бот молчит здесь ${book.config.operatorPauseMin} мин")
                }
                AutoReply.Decision.Limit -> {
                    val noted = book.limitNoted[id] ?: 0
                    if (noted + 86_400 <= n) {
                        book.limitNoted[id] = n
                        book.log(n, id, nm, "", "limit", "Дневной лимит ответов ($limit) исчерпан: бот молчит, пока не освободится")
                    }
                }
                else -> {}
            }
            save()
            d to nm
        }
        if (decision != AutoReply.Decision.Reply) return

        // the AI: one reply in flight for this account (this thread), 45 s at most
        setStatus(id, "готовит ответ: $recName")
        val k = synchronized(lock) { key ?: "" }
        val reply = try {
            AiNet.ask(Ai.Target(cfg.provider, cfg.baseUrl, cfg.model, k), cfg.persona, cfg.knowledge, messages)
        } catch (e: Ai.AiError) {
            return pauseAccount(id, recName, "Ошибка ИИ: ${e.message}")
        }
        val handoff = reply.handoff || reply.reply.isBlank()
        val text = if (handoff) cfg.handoffText else reply.reply

        // before sending: still on, still the same chat, nobody answered, no draft, the user not back
        if (!synchronized(lock) { active(id) }) return
        val fresh = read(id) ?: return
        fun skip(why: String) {
            synchronized(lock) {
                book.log(now(), id, recName, text, "skip", why)
                save()
            }
            changed()
        }
        val freshMsgs = msgs(fresh)
        if (fresh.optString("href") != href) return skip("Ответ не отправлен: в аккаунте открыли другой чат")
        if (freshMsgs.lastOrNull()?.out == true) return skip("Ответ не отправлен: в чате уже ответили")
        if (fresh.optBoolean("draft")) return skip("Ответ не отправлен: в поле ввода есть недописанный текст")
        if (shown(id) && fresh.optLong("idle") < AutoReply.IDLE_MS) return skip("Ответ не отправлен: вы начали работать в этом аккаунте")
        setStatus(id, "отправляет: $recName")
        val res = sendHere(id, text)
        val r = res.optString("r")
        val sentAt = now()
        when (r) {
            "ok", "limited_after_send" -> {
                synchronized(lock) {
                    val log = book.sent.getOrPut(id) { mutableListOf() }
                    log.add(sentAt)
                    log.removeAll { it + 86_400 <= sentAt }
                    val rec = book.recs(id).getOrPut(ck) { AutoReply.ChatRec() }
                    rec.bot.add(AutoReply.botMark(text))
                    while (rec.bot.size > 40) rec.bot.removeAt(0)
                    rec.repliedAt = sentAt
                    rec.lastIn = AutoReply.hash(lastIn)
                    val why = if (reply.reason.isEmpty()) "" else ": ${reply.reason}"
                    if (handoff) rec.stopped = "передан человеку$why"
                    val note = when {
                        handoff -> "Передано человеку$why. Бот больше не отвечает в этом чате, пока вы его не вернёте."
                        res.optBoolean("appeared") -> ""
                        else -> "Отправлено, но ответ не нашёлся в чате — проверьте вручную"
                    }
                    book.log(sentAt, id, recName, text, if (handoff) "handoff" else "sent", note)
                    save()
                }
                if (r == "limited_after_send") {
                    return pauseAccount(id, recName, "После отправки Max написал об ограничении: «${res.optString("text")}»")
                }
                changed()
            }
            "limited" -> pauseAccount(id, recName, "Max пишет об ограничении: «${res.optString("text")}»")
            "draft_present" -> skip("Ответ не отправлен: в поле ввода появился текст")
            "interrupted" -> skip("Ответ не отправлен: во время отправки открыли другой чат")
            "recipient_blocked" -> skip("Человек не принимает сообщения")
            else -> pauseAccount(id, recName, "Не удалось отправить ответ ($r)")
        }
    }

    /** The after-hours text: once per night per chat, no AI (night.rs: answer_night). */
    private fun answerNight(id: String, pick: JSONObject?, nightKey: Long) {
        val chat = (
            if (pick == null) {
                read(id)
            } else {
                watch(id, JSONObject().put("mode", "open").put("name", pick.optString("name")).put("href", pick.optString("href")), 14_000)
                    ?.takeIf { it.optString("r") == "chat" }
            }
            ) ?: return
        if (shown(id) && (chat.optLong("idle") < AutoReply.IDLE_MS || chat.optBoolean("draft"))) return
        val href = chat.optString("href")
        val name = chat.optString("name")
        val messages = msgs(chat)
        val ck = AutoReply.chatKey(href, name)
        val n = now()
        val lastIn = messages.lastOrNull { !it.out }?.text ?: ""
        val clock = if (chat.has("clock") && !chat.isNull("clock")) chat.optInt("clock") else null
        val (decision, recName, text) = synchronized(lock) {
            val text = book.night.textFor(id)
            val recs = book.recs(id)
            if (!recs.containsKey(ck)) recs.remove(AutoReply.chatKey("", name))?.let { recs[ck] = it }
            val d = Night.decide(recs[ck], chat.optString("kind"), messages, n, clock, nightKey)
            val rec = recs.getOrPut(ck) { AutoReply.ChatRec() }
            AutoReply.remember(rec, name, href, messages, n)
            val nm = rec.name
            when (d) {
                Night.Decision.Group -> rec.group = true
                is Night.Decision.Done -> rec.lastIn = AutoReply.hash(lastIn)
                Night.Decision.OperatorPause -> {
                    rec.pausedUntil = n + 60 * 60L
                    rec.pauseReason = "вы написали в чат сами"
                    book.log(n, id, nm, "", "operator", "Вы ответили в этом чате сами — автоответ молчит здесь 60 мин")
                }
                else -> {}
            }
            save()
            Triple(d, nm, text)
        }
        if (decision != Night.Decision.Reply) return
        // before sending: still on, still its hours, the same chat, nobody answered, no draft
        if (!synchronized(lock) { nightOn(id) && !aiOn(id) && book.night.keyAt(now()) == nightKey }) return
        val fresh = read(id) ?: return
        fun skip(why: String) {
            synchronized(lock) {
                book.log(now(), id, recName, text, "skip", why)
                save()
            }
            changed()
        }
        val freshMsgs = msgs(fresh)
        if (fresh.optString("href") != href) return skip("Автоответ не отправлен: в аккаунте открыли другой чат")
        if (freshMsgs.lastOrNull()?.out == true) return skip("Автоответ не отправлен: в чате уже ответили")
        if (fresh.optBoolean("draft")) return skip("Автоответ не отправлен: в поле ввода есть недописанный текст")
        if (shown(id) && fresh.optLong("idle") < AutoReply.IDLE_MS) return skip("Автоответ не отправлен: вы начали работать в этом аккаунте")
        setStatus(id, "отправляет автоответ: $recName")
        val res = sendHere(id, text)
        when (val r = res.optString("r")) {
            "ok", "limited_after_send" -> {
                synchronized(lock) {
                    val rec = book.recs(id).getOrPut(ck) { AutoReply.ChatRec() }
                    rec.bot.add(AutoReply.botMark(text))
                    while (rec.bot.size > 40) rec.bot.removeAt(0)
                    rec.lastIn = AutoReply.hash(lastIn)
                    rec.night = nightKey
                    book.log(now(), id, recName, text, "night", if (res.optBoolean("appeared")) "" else "Отправлено, но сообщение не нашлось в чате — проверьте вручную")
                    save()
                }
                if (r == "limited_after_send") {
                    return pauseAccount(id, recName, "После отправки Max написал об ограничении: «${res.optString("text")}»")
                }
                changed()
            }
            "limited" -> pauseAccount(id, recName, "Max пишет об ограничении: «${res.optString("text")}»")
            "draft_present" -> skip("Автоответ не отправлен: в поле ввода появился текст")
            "interrupted" -> skip("Автоответ не отправлен: во время отправки открыли другой чат")
            "recipient_blocked" -> skip("Человек не принимает сообщения")
            else -> pauseAccount(id, recName, "Не удалось отправить автоответ ($r)")
        }
    }

    private fun msgs(chat: JSONObject) = Ai.ChatMsg.list(chat.optJSONArray("messages"))

    companion object {
        /** Marks a page title that carries a script's report (an invisible separator first). */
        const val TITLE_MARK = "\u2063HV"
        private const val WATCH_TAG = "\u2063HVA:"
        private const val STEP_TAG = "\u2063HVB:"
        private const val WATCH_CLEANUP = "(() => { const s = window.__hva; if (s && document.title.startsWith('\\u2063HVA:')) document.title = s.oldTitle || ''; delete window.__hva; })();"
        private const val STEP_CLEANUP = "(() => { const s = window.__hvb; if (s && document.title.startsWith('\\u2063HVB:')) document.title = s.oldTitle || ''; delete window.__hvb; delete window.__hvbParts; })();"
        private const val STEP_MS = 700L
        private const val SCAN_MS = 2500L
        private const val WAKE_GRACE_MS = 20_000L
    }
}
