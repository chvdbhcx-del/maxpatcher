package app.hivo.max

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Напоминания по чату, the same cases as the desktop's remind.rs tests. */
class RemindTest {
    private fun meta(at: Long?) = mapOf(
        "a" to JSONObject().put(
            "chats",
            JSONObject().put("c1", JSONObject().put("name", "Иван").apply { if (at != null) put("remind", JSONObject().put("at", at).put("text", "позвонить")) }),
        ),
    )

    @Test fun dueOnceAtItsTime() {
        assertTrue(Remind.due(meta(2000), emptyMap(), 1999).isEmpty())
        val d = Remind.due(meta(2000), emptyMap(), 2000)
        assertEquals(listOf(Remind.Due("a|c1|2000", "a", "Иван", "позвонить")), d)
        assertTrue(Remind.due(meta(2000), mapOf("a|c1|2000" to 2000L), 3000).isEmpty())
        assertTrue(Remind.due(meta(null), emptyMap(), 3000).isEmpty())
    }

    @Test fun staleOnesAreDropped() {
        assertTrue(Remind.due(meta(1000), emptyMap(), 1000 + Remind.STALE_MS + 1).isEmpty())
        val told = mutableMapOf("x" to 0L, "y" to Remind.STALE_MS)
        Remind.prune(told, Remind.STALE_MS + 1)
        assertEquals(setOf("y"), told.keys)
    }
}
