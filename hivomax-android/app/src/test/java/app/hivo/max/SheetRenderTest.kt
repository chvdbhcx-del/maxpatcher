package app.hivo.max

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.File
import java.time.Duration

/** Draws the account menu and the remove question as the phone shows them; pictures with -Phivo.shots=<dir>. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-xxhdpi")
class SheetRenderTest {
    private fun shoot(name: String, build: (Activity) -> Sheet) {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        build(activity).show()
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        val root = ShadowDialog.getLatestDialog().window!!.decorView
        val dm = activity.resources.displayMetrics
        val w = (393 * dm.density).toInt()
        val h = (851 * dm.density).toInt()
        root.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        root.layout(0, 0, w, h)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(2))
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        root.draw(Canvas(bmp))
        // the card is painted at the bottom
        val c = bmp.getPixel(w / 2, h - (40 * dm.density).toInt())
        assertTrue("sheet not drawn: ${Integer.toHexString(c)}", (c ushr 24) == 0xff)
        System.getProperty("hivo.shots")?.let { dir ->
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    private fun menu(a: Activity) = Sheet(a).header("Магазин «Ромашка»", "#22B07D", "Загружен · 12 непрочитанных сообщений")
        .item("edit", "Переименовать") {}
        .item("reload", "Перезагрузить") {}
        .item("bolt", "Не усыплять", on = false) {}
        .item("moon", "Усыпить сейчас") {}
        .item("phone", "Звонки и микрофон") {}
        .divider()
        .item("trash", "Удалить аккаунт", isDanger = true) {}

    @Test
    fun menuLight() = shoot("sheet-menu-light", ::menu)

    @Test
    @Config(qualifiers = "+night")
    fun menuDark() = shoot("sheet-menu-dark", ::menu)

    private fun profiles(a: Activity) = Sheet(a).header("Профиль в Max", null, "Чей профиль открыть")
        .account("Работа", "#007AFF", "В Max: Андрей Смирнов", true) {}
        .account("Личный", "#F7891F", "В Max: Нина", false) {}
        .account("Магазин «Ромашка»", "#22B07D", "+79990001003", false) {}
        .account("Доставка", "#8E44AD", "", false) {}

    @Test
    fun profilesLight() = shoot("sheet-profiles-light", ::profiles)

    @Test
    @Config(qualifiers = "+night")
    fun profilesDark() = shoot("sheet-profiles-dark", ::profiles)

    @Test
    fun remove() = shoot("sheet-remove-light") { a ->
        Sheet(a).header("Удалить «Личный»?", "#F7891F", null, avatarOf = "Личный")
            .message("Вход в Max на этом телефоне для него будет удалён (куки и данные профиля). Сам аккаунт Max не удаляется.")
            .buttons(Triple("Удалить", "danger") {}, Triple("Отмена", "ghost") {})
    }

    @Test
    fun mic() = shoot("sheet-mic-light") { a ->
        Sheet(a).header("Работа", "#007AFF", "Max просит доступ к микрофону")
            .message("Для звонка или голосового сообщения. Изменить выбор можно в настройках → «Звонки и микрофон».")
            .buttons(Triple("Разрешить", "primary") {}, Triple("Разрешать всегда", "ghost") {}, Triple("Запретить", "ghost") {})
    }
}
