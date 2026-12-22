package app.hivo.max

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Draws the real account strip with the demo accounts (light and dark) and checks that the tiles are painted.
 * With -Phivo.shots=<dir> it also saves the pictures, which tools/preview/shoot.cjs puts under the demo page.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w393dp-h851dp-xxhdpi")
class AccountBarRenderTest {
    private val noop = object : AccountBar.Listener {
        override fun onOpen(id: String) {}
        override fun onMenu(id: String, anchor: View) {}
        override fun onAdd() {}
        override fun onSettings() {}
    }

    private fun tiles(): List<AccountBar.TileState> {
        val demo = Store.demo(Settings())
        return demo.accounts.mapIndexed { i, a ->
            AccountBar.TileState(
                id = a.id, name = a.name, color = a.color,
                unread = listOf(2, 1, 12, 2, 0)[i],
                selected = i == 0, asleep = i >= 3, keep = a.keepAwake,
            )
        }
    }

    private fun render(name: String, group: Group? = null) {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setTheme(R.style.Theme_HivoMax)
        val bar = AccountBar(activity, noop)
        bar.render(tiles(), settingsOpen = false, updateReady = true)
        bar.renderGroups(group != null, group, rest = true)
        val dp = activity.resources.displayMetrics.density
        val w = (393 * dp).toInt()
        val h = (60 * dp).toInt()
        bar.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        bar.layout(0, 0, w, h)
        bar.render(tiles(), settingsOpen = false, updateReady = true) // again, now that the tiles have a size
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        bar.draw(Canvas(bmp))
        // the first tile's circle is the demo account's blue
        val c = bmp.getPixel(((if (group != null) 76 else 32) * dp).toInt(), (30 * dp).toInt() + (8 * dp).toInt())
        assertTrue("tile not drawn: ${Integer.toHexString(c)}", (c and 0xff) > 0xc0 && ((c shr 16) and 0xff) < 0x40)
        System.getProperty("hivo.shots")?.let { dir ->
            File(dir).mkdirs()
            File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    @Test
    fun light() = render("bar-light")

    @Test
    fun withAGroup() = render("bar-group-light", Group("g1", "Работа", "#7B61FF"))

    @Test
    @Config(qualifiers = "+night")
    fun dark() = render("bar-dark")
}
