package app.hivo.max

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * The phone screen as on the iPhone sites: the account strip on top, a chat list, the floating glass capsule and,
 * opened, the «Функции» menu over it. Checks the capsule is drawn; with -Phivo.shots=<dir> saves the pictures.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-xxhdpi")
class DockRenderTest {
    private val noop = object : AccountBar.Listener {
        override fun onOpen(id: String) {}
        override fun onMenu(id: String, anchor: View) {}
        override fun onAdd() {}
        override fun onSettings() {}
    }

    private fun lay(v: View, w: Int, h: Int, exactH: Boolean = true) {
        v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY),
            if (exactH) View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY) else View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.AT_MOST))
        v.layout(0, 0, v.measuredWidth, v.measuredHeight)
    }

    private fun render(name: String, menu: Boolean) {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_HivoMax)
        val dp = activity.resources.displayMetrics.density
        val w = (393 * dp).toInt()
        val h = (851 * dp).toInt()
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.drawColor(activity.getColor(R.color.bg))

        // a chat list under everything, so the glass has something to show through
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 16 * dp; color = activity.getColor(R.color.fg) }
        val sub = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 14 * dp; color = activity.getColor(R.color.fg2) }
        val colors = listOf(0xFFE0533D, 0xFF2F9E6E, 0xFF7B61FF, 0xFFF7891F, 0xFF2A9DF4, 0xFFD1499B, 0xFF00A7B5, 0xFF8A6A4F, 0xFF22B07D, 0xFFE0533D)
        val names = listOf("Денис Карпов", "Ирина Морозова", "Опт: заявки", "Светлана", "Ольга", "Склад", "Курьер", "Анна К.", "Магазин", "Поддержка")
        val lines = listOf("Добрый вечер! Счёт пришёл", "Счёт оплачен, спасибо", "Нужно 40 коробок к пятнице", "Не приходит код подтверждения",
            "Оставлю у двери", "Отгрузка завтра в 10", "Буду через 15 минут", "Хорошо, договорились", "Новый заказ №1043", "Проверьте, пожалуйста")
        var y = 60 * dp + 8 * dp
        for (i in names.indices) {
            p.color = colors[i].toInt()
            c.drawCircle(16 * dp + 26 * dp, y + 36 * dp, 26 * dp, p)
            c.drawText(names[i], 84 * dp, y + 30 * dp, text)
            c.drawText(lines[i], 84 * dp, y + 52 * dp, sub)
            y += 74 * dp
        }

        val bar = AccountBar(activity, noop)
        val demo = Store.demo(Settings())
        val tiles = demo.accounts.mapIndexed { i, a ->
            AccountBar.TileState(a.id, a.name, a.color, listOf(2, 1, 12, 2, 0)[i], i == 0, i >= 3, a.keepAwake)
        }
        bar.render(tiles, settingsOpen = false, updateReady = false)
        lay(bar, w, (60 * dp).toInt())
        bar.render(tiles, settingsOpen = false, updateReady = false)
        bar.draw(c)

        // the fade under the capsule, down to a 24dp gesture bar in the page colour
        val fadeH = (MainActivity.FADE_H * dp).toInt()
        val fd = MainActivity.fadeDrawable(activity)
        fd.setBounds(0, h - (24 * dp).toInt() - fadeH, w, h - (24 * dp).toInt())
        fd.draw(c)
        p.color = activity.getColor(R.color.bg)
        c.drawRect(0f, h - 24 * dp, w.toFloat(), h.toFloat(), p)
        val dock = Dock(activity) { _, _ -> }
        val dw = w - (24 * dp).toInt()
        val dh = (MainActivity.DOCK_H * dp).toInt()
        lay(dock, dw, dh)
        dock.render(if (menu) "features" else "chats", 3, false)
        val dx = 12 * dp
        val dy = h - dh - 6 * dp - 24 * dp // over a 24dp gesture bar
        // as on the phone: what lies under the capsule, copied and frosted (DockWindow)
        dock.backdrop = FeatureMenu.frosted(activity, Bitmap.createBitmap(bmp, dx.toInt(), dy.toInt(), dw, dh), 32f)
        val under = bmp.copy(Bitmap.Config.ARGB_8888, false) // the menu's copy does not hold the capsule (its own window)
        c.save(); c.translate(dx, dy); dock.draw(c); c.restore()

        if (menu) {
            val items = listOf(
                FeatureMenu.Item("fam.inbox", "Входящие", "новых: 17", 17) {},
                FeatureMenu.Item("fam.broadcast", "Рассылка", "одно сообщение многим", 0) {},
                FeatureMenu.Item("fam.autoreply", "Автоответы", "включено", 0) {},
                FeatureMenu.Item("fam.repeat", "Автоповтор", "ждут повтора: 3", 3) {},
                FeatureMenu.Item("fam.profile", "Мой номер", "профиль и настройки Max", 0) {},
            )
            val card = FeatureMenu.card(activity, items) {}
            val cw = (300 * dp).toInt()
            lay(card, cw, h, exactH = false)
            val cx = (dx + dock.centerOf("features") - cw / 2f).coerceIn(12 * dp, w - cw - 12 * dp)
            val cy = dy - 10 * dp - card.measuredHeight
            card.background = FeatureMenu.frosted(activity, Bitmap.createBitmap(under, cx.toInt(), cy.toInt(), cw, card.measuredHeight))
            lay(card, cw, h, exactH = false)
            c.save(); c.translate(cx, cy); card.draw(c); c.restore()
        }

        // the capsule is there: the pill under the open button is not the page's colour
        val px = bmp.getPixel((dx + dock.centerOf(if (menu) "features" else "chats") + 30 * dp).toInt(), (dy + dh / 2f).toInt())
        assertTrue("capsule not drawn", px != activity.getColor(R.color.bg))
        System.getProperty("hivo.shots")?.let { dir ->
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test
    fun light() = render("dock-light", menu = false)

    @Test
    fun lightMenu() = render("dock-menu-light", menu = true)

    @Test
    @Config(qualifiers = "+night")
    fun dark() = render("dock-dark", menu = false)

    @Test
    @Config(qualifiers = "+night")
    fun darkMenu() = render("dock-menu-dark", menu = true)

    /** TalkBack meets three buttons with their state, and each one opens its own page. */
    @Test
    @Config(sdk = [34])
    fun capsuleIsThreeButtonsForTalkBack() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val tapped = mutableListOf<String>()
        val dock = Dock(activity) { key, _ -> tapped += key }
        activity.setContentView(dock)
        dock.measure(View.MeasureSpec.makeMeasureSpec(900, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(160, View.MeasureSpec.EXACTLY))
        dock.layout(0, 0, 900, 160)
        dock.render("features", 3, true)
        assertEquals(listOf("Чаты", "Функции, ждут повтора: 3, открыто", "Настройки, есть обновление"), dock.keys.indices.map(dock::describe))
        val nodes = dock.accessibilityNodeProvider
        for (i in dock.keys.indices) {
            val n = nodes.createAccessibilityNodeInfo(i)!!
            assertEquals(dock.describe(i), n.contentDescription.toString())
            assertTrue(nodes.performAction(i, android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, null))
        }
        assertEquals(dock.keys, tapped)
    }
}
