package app.hivo.max

import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * «Работать в фоне»: a quiet foreground service keeps the process (and so the accounts' pages) alive while
 * the app's screen is closed, so new messages still raise notifications. Started only while the app is on
 * screen (Android forbids starting it from the background) and stopped when the setting is off.
 */
class KeepAliveService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val hub = (application as HivoApp).hub
        val n = hub.store.accounts.size
        val note = Notification.Builder(this, Hub.CH_SERVICE)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Hivo Max на связи")
            .setContentText(if (n == 1) "1 аккаунт получает сообщения" else "Аккаунтов на связи: $n")
            .setContentIntent(hub.openIntent(null))
            .setOngoing(true)
            .build()
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(ID, note)
            }
        } catch (_: Exception) {
            stopSelf()
        }
        return START_STICKY
    }

    companion object {
        private const val ID = 7

        /** Starts or stops the service to match the setting; call while the app is visible. */
        fun sync(context: Context, hub: Hub) {
            val i = Intent(context, KeepAliveService::class.java)
            if (hub.store.settings.background && hub.store.accounts.isNotEmpty()) {
                try {
                    context.startForegroundService(i)
                } catch (_: Exception) {
                }
            } else {
                context.stopService(i)
            }
        }
    }
}
