package app.hivo.max

import android.app.Application
import android.content.ComponentCallbacks2
import android.content.Context
import java.io.File

class HivoApp : Application() {
    /** The last starts crashed again and again ([CrashGuard]): this run is a safe one (see [Hub.safeMode]). */
    var safeMode = false
        private set

    val hub by lazy { Hub(this) }

    override fun onCreate() {
        super.onCreate()
        CrashGuard.install(this)
        safeMode = CrashGuard.inLoop(this)
    }

    /** Android is short of memory: accounts not opened for longest go to sleep first, so the app is not killed. */
    @Suppress("DEPRECATION")
    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        when {
            level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL && level < ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> hub.trimMemory(all = true)
            level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW && level < ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> hub.trimMemory(all = false)
            level >= ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> hub.trimMemory(all = true)
        }
    }
}

/**
 * Crashes (as in Hivo Space). An uncaught exception is written to crash.log in the app's files and its time is kept;
 * the previous handler (Android's) still runs after it. Three crashes within ten minutes are a crash loop: the next
 * start is a safe one, with only the open account awake and «Автоответы», «Автоповтор» and «Рассылка» paused for
 * that run, so whatever crashed the app is not started again at once.
 */
object CrashGuard {
    private const val PREFS = "crash_guard"
    private const val KEY = "times"
    const val LOOP_COUNT = 3
    const val LOOP_WINDOW_MS = 10 * 60_000L
    private const val LOG_MAX = 256 * 1024L

    fun install(context: Context) {
        val app = context.applicationContext
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, e ->
            try {
                record(app, thread, e)
            } catch (_: Throwable) {
            }
            if (previous != null) {
                previous.uncaughtException(thread, e)
            } else {
                android.os.Process.killProcess(android.os.Process.myPid())
                kotlin.system.exitProcess(10)
            }
        }
    }

    private fun record(app: Context, thread: Thread, e: Throwable) {
        val now = System.currentTimeMillis()
        val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val times = recent(prefs.getString(KEY, null), now) + now
        // commit, not apply: the process ends right after this
        prefs.edit().putString(KEY, times.joinToString(",")).commit()
        val log = File(app.filesDir, "crash.log")
        if (log.length() > LOG_MAX) log.renameTo(File(app.filesDir, "crash.old.log"))
        log.appendText("[$now] v${BuildConfig.VERSION_NAME} thread ${thread.name}: ${android.util.Log.getStackTraceString(e).take(8000)}\n")
    }

    /** The crash times of [saved] ("t1,t2,...") within the last [LOOP_WINDOW_MS] before [now]. */
    fun recent(saved: String?, now: Long): List<Long> =
        saved.orEmpty().split(',').mapNotNull { it.trim().toLongOrNull() }.filter { now - it in 0 until LOOP_WINDOW_MS }

    fun isLoop(saved: String?, now: Long): Boolean = recent(saved, now).size >= LOOP_COUNT

    /** Whether the app crashed [LOOP_COUNT] times within the last ten minutes. */
    fun inLoop(context: Context): Boolean =
        isLoop(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null), System.currentTimeMillis())
}
