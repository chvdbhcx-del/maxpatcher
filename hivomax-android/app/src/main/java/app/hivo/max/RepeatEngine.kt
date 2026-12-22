package app.hivo.max

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom
import java.util.Calendar
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * «Автоповтор» at work, the same design as the Windows app's hivomax/src/repeat.rs (the rules are [Repeat]):
 *
 * - every account with it on gets a worker that runs the shared page script (hivomax/src/repeat.js, copied into
 *   assets/inject/) in the account's page once a minute ('scan'): Max's own chat data, private chats where
 *   all messages are ours, written after the feature was switched on, plus the state of the chats already tracked;
 *   the script also draws the «Повтор через …» strip over a waiting chat and reports its buttons back (`cmds`);
 * - a chat with exactly one message of ours waits; it leaves when the client answers, when we write there again,
 *   on «Не повторять», or after the repeat went: each chat at most once;
 * - when due, repeat.js opens the chat, checks again, types the text, presses send and checks it appeared.
 *
 * Results come back through the page title (`\u2063HVR:<nonce>:<json>`). Accounts with it on are kept awake and,
 * with «Работать в фоне», keep running while the app is closed. An account shown on screen gets its repeat only
 * after 2 minutes without the user's hands and with an empty message field. The AI bot and the broadcast never
 * share the page with it ([Hub.pageClaim]).
 */
class RepeatEngine(private val hub: Hub) {
    private val app = hub.app
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newCachedThreadPool()
    private val lock = Any()
    private val file = AtomicFile(File(app.filesDir, "repeat.json"))
    private var book = Repeat.Book()
    private val workers = HashSet<String>()
    private val status = HashMap<String, String>()
    private val woken = HashMap<String, Long>()
    /** «Повторить сейчас» pressed: account → keys */
    private val now = HashMap<String, MutableSet<String>>()
    private val rnd = SecureRandom()
    private val pageJs by lazy { app.assets.open("inject/repeat.js").bufferedReader().use { it.readText() } }

    init {
        load()
        main.postDelayed(::supervise, 3000)
    }

    // ---------- storage ----------

    private fun load() {
        val b = try {
            Repeat.Book.fromJson(JSONObject(String(file.readFully())))
        } catch (_: Exception) {
            Repeat.Book()
        }
        synchronized(lock) { book = b }
    }

    /** Call with [lock] held. */
    private fun save() {
        val out = file.startWrite()
        try {
            out.write(book.toJson().toString(1).toByteArray())
            file.finishWrite(out)
            Saves.ok(file.baseFile.name)
        } catch (_: Exception) {
            file.failWrite(out)
            Saves.failed(file.baseFile.name)
        }
    }

    private fun nowSecs() = System.currentTimeMillis() / 1000

    // ---------- state ----------

    private fun on(id: String) = book.config.enabled && id in book.config.accounts

    /** The account should stay loaded for the repeats. */
    fun wantsAwake(id: String) = !hub.demo && !hub.safeMode && synchronized(lock) { on(id) }

    /** The account was removed: its tracks, settled chats and limits go. */
    fun forget(id: String) {
        synchronized(lock) {
            book.config.accounts.remove(id)
            book.waiting.remove(id)
            book.done.remove(id)
            book.sent.remove(id)
            status.remove(id)
            woken.remove(id)
            now.remove(id)
            save()
        }
        changed()
    }

    /** For the strip's button: on, and how many chats wait. */
    fun summary(): Pair<Boolean, Int> = synchronized(lock) {
        val c = book.config
        c.enabled to if (c.enabled) book.waiting.filterKeys { it in c.accounts }.values.sumOf { it.size } else 0
    }

    private val avatar = listOf("#00a7b5", "#7b61ff", "#d1499b", "#f7891f", "#2a9df4", "#22b07d", "#8a6a4f")

    /** repeat::View, the same shape as on Windows: the module page (hivomax/ui/repeat.js) paints it. */
    fun view(): JSONObject {
        val ids = hub.store.accounts.map { it.id }
        synchronized(lock) {
            val t = nowSecs()
            val waiting = JSONArray()
            for ((id, w) in book.waiting) {
                if (id !in ids) continue
                for ((key, tr) in w) {
                    val h = key.fold(0) { a, b -> a * 31 + b.code }
                    waiting.put(
                        JSONObject().put("account", id).put("key", key).put("name", tr.name)
                            .put("color", avatar[Math.floorMod(h, avatar.size)])
                            .put("text", Repeat.textFor(tr, book.config))
                            .put("media", if (book.config.what == "same") tr.media else "")
                            .put("sent_at", tr.sentAt).put("due_at", Repeat.dueAt(tr, book.config)),
                    )
                }
            }
            val accounts = JSONArray()
            for (id in ids) {
                accounts.put(
                    JSONObject().put("id", id).put("on", id in book.config.accounts)
                        .put("sent_day", Repeat.sentInDay(book.sent[id] ?: emptyList(), t))
                        .put("status", status[id] ?: ""),
                )
            }
            return JSONObject().put("config", book.config.toJson()).put("accounts", accounts).put("waiting", waiting)
                .put("journal", JSONArray(book.journal.reversed().map { it.toJson() }))
        }
    }

    /** Tells the settings page and the strip; wakes or lets sleep the accounts. */
    private fun changed() = main.post {
        hub.reconcile()
        hub.changed()
    }

    // ---------- the module page (SettingsPanel → «rp» commands) ----------

    fun command(cmd: String, a: JSONObject, reply: (Boolean, Any?) -> Unit) {
        when (cmd) {
            "rp_get" -> reply(true, view())
            "rp_set" -> {
                set(Repeat.Config.fromJson(a.optJSONObject("config")))
                reply(true, view())
            }
            "rp_account" -> {
                setAccount(a.optString("id"), a.optBoolean("on"))
                reply(true, null)
            }
            "rp_chat" -> {
                val err = chatAction(a.optString("key"), a.optString("action"))
                reply(err == null, err)
            }
            else -> reply(false, "unknown command")
        }
    }

    private fun set(config: Repeat.Config) {
        config.check()
        synchronized(lock) {
            config.accounts.clear()
            config.accounts.addAll(book.config.accounts)
            config.enabledAt = if (config.enabled && !book.config.enabled) nowSecs() else book.config.enabledAt
            // switched off: nothing waits any more
            if (!config.enabled) book.waiting.clear()
            book.config = config
            save()
        }
        changed()
    }

    private fun setAccount(id: String, on: Boolean) {
        synchronized(lock) {
            if (on) {
                book.config.accounts.add(id)
            } else {
                book.config.accounts.remove(id)
                book.waiting.remove(id)
            }
            save()
        }
        changed()
    }

    /** «Повторить сейчас» / «Не повторять» (the panel or the strip in the chat); an error text or null. */
    fun chatAction(key: String, action: String): String? {
        synchronized(lock) {
            val id = book.waiting.entries.firstOrNull { key in it.value }?.key ?: return "Этот чат уже не ждёт повтора"
            when (action) {
                "cancel" -> {
                    val t = book.waiting[id]?.remove(key)
                    book.done.getOrPut(id) { sortedMapOf() }[key] = nowSecs()
                    book.log(nowSecs(), id, t?.name ?: "", "", "cancel", "")
                    save()
                }
                "now" -> now.getOrPut(id) { HashSet() }.add(key)
                else -> return "unknown action"
            }
        }
        changed()
        return null
    }

    // ---------- the page ----------

    private fun nonce() = ByteArray(8).also(rnd::nextBytes).joinToString("") { "%02x".format(it) }

    /** Runs a script in the account's page on the main thread; returns the page title if it is a report. */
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

    private fun watch(id: String, job: JSONObject, timeoutMs: Long): JSONObject? {
        val n = nonce()
        job.put("nonce", n)
        val script = pageJs.replace("__JOB__", job.toString())
        val started = SystemClock.elapsedRealtime()
        val prefix = "$TAG$n:"
        var res: JSONObject? = null
        while (SystemClock.elapsedRealtime() - started < timeoutMs) {
            val t = eval(id, script) ?: break
            if (t.startsWith(prefix)) {
                res = runCatching { JSONObject(t.substring(prefix.length)) }.getOrNull()
                break
            }
            Thread.sleep(STEP_MS)
        }
        eval(id, CLEANUP)
        return res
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

    private fun shown(id: String) = onMain { hub.visible && !hub.panelOpen && hub.store.active == id } ?: true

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

    // ---------- the worker ----------

    private fun wanted(): List<String> {
        if (hub.demo || hub.safeMode) return emptyList()
        val ids = onMain { hub.store.accounts.map { it.id } } ?: return emptyList()
        return synchronized(lock) { ids.filter(::on) }
    }

    private fun supervise() {
        main.postDelayed(::supervise, 3000)
        io.execute {
            for (id in wanted()) {
                if (!synchronized(lock) { workers.add(id) }) continue
                Thread({
                    var last = SystemClock.elapsedRealtime() - SCAN_MS
                    try {
                        while (true) {
                            Thread.sleep(2000)
                            if (id !in wanted()) break
                            val pressed = synchronized(lock) { now.containsKey(id) }
                            if (pressed || SystemClock.elapsedRealtime() - last >= SCAN_MS) {
                                last = SystemClock.elapsedRealtime()
                                try {
                                    turn(id)
                                } catch (_: InterruptedException) {
                                    break
                                } catch (_: Exception) {
                                    setStatus(id, "ошибка, пробует снова")
                                }
                            }
                        }
                    } finally {
                        synchronized(lock) {
                            workers.remove(id)
                            status.remove(id)
                        }
                        changed()
                    }
                }, "hivo-repeat").apply { isDaemon = true }.start()
            }
        }
    }

    private fun clockNow(): Int {
        val c = Calendar.getInstance()
        return c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE)
    }

    private fun turn(id: String) {
        if (!pageReady(id)) return setStatus(id, "загружается")
        if (hub.pageBusyFor(id, WHO)) return setStatus(id, "ждёт: страницу занял другой модуль")
        val t = nowSecs()
        val job = synchronized(lock) {
            val w = book.waiting[id] ?: emptyMap()
            val bar = JSONObject()
            for ((k, tr) in w) bar.put(k, "Автоповтор через ${Repeat.left(Repeat.dueAt(tr, book.config) - t)}, если клиент не ответит")
            JSONObject().put("mode", "scan").put("since", book.config.enabledAt).put("keys", JSONArray(w.keys.toList())).put("bar", bar)
        }
        val scan = watch(id, job, 8000) ?: return setStatus(id, "страница Max не отвечает")
        when (scan.optString("r")) {
            "logged_out" -> return setStatus(id, "аккаунт не вошёл в Max")
            "loading" -> return setStatus(id, "Max загружается")
            "no_store" -> return setStatus(id, "не видит чаты Max (Max изменил страницу?)")
            "scan" -> {}
            else -> return setStatus(id, "страница Max не ответила")
        }
        scan.optJSONArray("cmds")?.let { cmds ->
            for (i in 0 until cmds.length()) cmds.optJSONObject(i)?.let { chatAction(it.optString("key"), it.optString("action")) }
        }
        synchronized(lock) {
            val lines = Repeat.fold(book, id, Repeat.Cand.list(scan.optJSONArray("chats")), Repeat.Tracked.map(scan.optJSONObject("tracked")), t)
            for ((chat, result, note) in lines) book.log(t, id, chat, "", result, note)
            save()
        }
        // what is due now
        val urgent = synchronized(lock) { now.remove(id) ?: emptySet<String>() }
        val due = ArrayList<Due>()
        val (config, limitHit, late) = synchronized(lock) {
            val cfg = book.config.copy()
            val sent = Repeat.sentInDay(book.sent[id] ?: emptyList(), t)
            val lateKeys = ArrayList<Pair<String, String>>()
            book.waiting[id]?.forEach { (k, tr) ->
                when {
                    k in urgent -> due.add(0, Due(k, tr))
                    t >= Repeat.dueAt(tr, cfg) ->
                        if (t - tr.sentAt > Repeat.LATE_SECS) lateKeys += k to tr.name else due += Due(k, tr)
                }
            }
            for ((k, name) in lateKeys) {
                book.waiting[id]?.remove(k)
                book.done.getOrPut(id) { sortedMapOf() }[k] = t
                book.log(t, id, name, "", "late", "Время повтора прошло, пока телефон или Hivo Max были выключены, а с сообщения прошло больше 3 суток.")
            }
            if (lateKeys.isNotEmpty()) save()
            Triple(cfg, sent >= cfg.dailyLimit, lateKeys.isNotEmpty())
        }
        if (late) changed()
        val waitingN = synchronized(lock) { book.waiting[id]?.size ?: 0 }
        val idleStatus = if (waitingN > 0) "ждут повтора: $waitingN" else "следит за новыми чатами"
        val first = due.firstOrNull() ?: return setStatus(id, idleStatus)
        val forced = first.key in urgent
        if (limitHit && !forced) return setStatus(id, "лимит повторов за сутки, остальные ждут")
        val clock = if (scan.has("clock") && !scan.isNull("clock")) scan.optInt("clock") else clockNow()
        if (config.night && !forced && Repeat.isNight(clock)) return setStatus(id, "ночь: повторы уйдут в 09:00")
        if (shown(id) && (scan.optLong("idle") < Repeat.IDLE_MS || scan.optBoolean("draft"))) {
            return setStatus(id, "ждёт: вы работаете в этом аккаунте")
        }
        val text = Repeat.textFor(first.track, config)
        if (text.isEmpty()) return setStatus(id, "нет текста для повтора")
        if (!hub.pageClaim(id, WHO)) return
        setStatus(id, "отправляет повтор: ${first.track.name}")
        val res = try {
            watch(id, JSONObject().put("mode", "send").put("key", first.key).put("text", text).put("out", 1), 40_000)
        } finally {
            hub.pageRelease(id)
        }
        val r = res?.optString("r")?.takeIf { it.isNotEmpty() } ?: "timeout"
        synchronized(lock) {
            fun settle() {
                book.waiting[id]?.remove(first.key)
                book.done.getOrPut(id) { sortedMapOf() }[first.key] = nowSecs()
            }
            val how = if (config.what == "own" || first.track.text.isBlank()) "отправлен текст напоминания." else "отправлено то же сообщение."
            val name = first.track.name
            when (r) {
                "ok" -> {
                    settle()
                    book.sent.getOrPut(id) { ArrayList() }.add(nowSecs())
                    book.log(nowSecs(), id, name, text, "sent", if (forced) "Отправлено по кнопке «Повторить сейчас»." else "Без ответа ${config.afterH} ч: $how")
                }
                "replied" -> {
                    settle()
                    book.log(nowSecs(), id, name, "", "replied", "Клиент ответил — повтор не нужен.")
                }
                "changed" -> {
                    settle()
                    book.log(nowSecs(), id, name, "", "own", "В чате уже больше одного вашего сообщения — повтор отменён.")
                }
                "old" -> {
                    settle()
                    book.log(nowSecs(), id, name, "", "own", "Переписка началась до включения автоповтора — повтор отменён.")
                }
                // the chat was busy or the user is typing: try again at the next scan
                "draft_present", "interrupted" -> {}
                "limit" -> {
                    book.config.accounts.remove(id)
                    book.log(nowSecs(), id, name, "", "error", "Max пишет об ограничении: «${res?.optString("text") ?: ""}». Автоповтор в этом аккаунте выключен.")
                }
                "unclear", "timeout" -> {
                    // never twice: it may have gone
                    settle()
                    book.log(nowSecs(), id, name, text, "error", "Не удалось убедиться, что повтор ушёл: проверьте чат вручную. Повторно не отправляется.")
                }
                else -> {
                    settle()
                    book.log(nowSecs(), id, name, "", "error", "Не отправлено ($r). Повторно не отправляется.")
                }
            }
            save()
        }
        setStatus(id, idleStatus)
        changed()
    }

    private class Due(val key: String, val track: Repeat.Track)

    companion object {
        const val WHO = "repeat"
        private const val TAG = "\u2063HVR:"
        private const val CLEANUP = "(() => { const s = window.__hvr; if (s && document.title.startsWith('\\u2063HVR:')) document.title = s.oldTitle || ''; delete window.__hvr; })();"
        private const val STEP_MS = 700L
        private const val SCAN_MS = 60_000L
        private const val WAKE_GRACE_MS = 25_000L
    }
}
