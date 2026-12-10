package app.hivo.max

import android.app.Application

class HivoApp : Application() {
    val hub by lazy { Hub(this) }
}
