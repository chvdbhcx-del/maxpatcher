package app.hivo.max

import android.app.Application
import android.content.ComponentCallbacks2

class HivoApp : Application() {
    val hub by lazy { Hub(this) }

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
