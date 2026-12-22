package app.hivo.max

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GroupsTest {
    private val known = setOf("a", "b", "c")

    private fun groups(json: String) = Groups().also { it.set(JSONArray(json), known) }

    @Test
    fun anAccountIsInOneGroupAndUnknownOnesGo() {
        val g = groups("""[{"id":"g1","name":"Работа","accounts":["a","gone"]},{"id":"g2","name":" ","color":"red","accounts":["b","a"],"quiet_from":"7:5"},{"id":"g1"},{"id":"<b>"}]""")
        assertEquals(listOf("g1", "g2"), g.list.map { it.id })
        assertEquals(listOf(listOf("a"), listOf("b")), g.list.map { it.accounts.toList() })
        assertEquals("Группа 2", g.list[1].name)
        assertEquals(Store.COLORS[1], g.list[1].color)
        assertEquals("07:05", g.list[1].quietFrom)
        assertEquals(g.toJson().toString(), groups(g.toJson().getJSONArray("list").toString()).toJson().toString())
    }

    @Test
    fun thePickedGroupFiltersAndGivesWayToAnAccountOutsideIt() {
        val g = groups("""[{"id":"g1","accounts":["a"]},{"id":"g2","accounts":["b"]}]""")
        assertEquals(true, g.shows("c"))
        g.current = "g1"
        assertEquals(listOf(true, false, false), listOf("a", "b", "c").map(g::shows))
        g.put("c", "g1")
        assertEquals(true, g.shows("c"))
        g.put("a", "")
        assertNull(g.of("a"))
        g.reveal("c")
        assertEquals("g1", g.current)
        g.reveal("b")
        assertEquals("", g.current)
    }

    @Test
    fun aGroupCanBeSilentOrHaveHoursOfItsOwn() {
        val common = Settings(quiet = true, quietFrom = "01:00", quietTo = "02:00")
        val at = listOf(90L, 23 * 60L)
        fun silent(g: Group?) = at.map { Groups.silent(g, common, it) }
        assertEquals(listOf(true, false), silent(null))
        assertEquals(listOf(true, false), silent(Group("g", "Г", "#7B61FF")))
        assertEquals(listOf(false, true), silent(Group("g", "Г", "#7B61FF", quiet = true, quietTo = "00:30")))
        assertEquals(listOf(true, true), silent(Group("g", "Г", "#7B61FF", notify = false)))
    }
}
