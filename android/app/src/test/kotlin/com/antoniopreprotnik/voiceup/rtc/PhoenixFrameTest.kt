package com.antoniopreprotnik.voiceup.rtc

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoenixFrameTest {
    @Test
    fun `round-trips a frame and encodes the V2 array`() {
        val frame = PhoenixFrame("1", "2", "pc:abc", "ice", JsonObject(mapOf("a" to JsonPrimitive(1))))
        assertEquals("""["1","2","pc:abc","ice",{"a":1}]""", frame.encode())
        assertEquals(frame, PhoenixFrame.decode(frame.encode()))
        assertEquals(
            """[null,"3","phoenix","heartbeat",{}]""",
            PhoenixFrame(null, "3", "phoenix", "heartbeat", JsonObject(emptyMap())).encode(),
        )
    }

    @Test
    fun `rejects malformed frames`() {
        for (text in listOf("", "nope", "{}", "[1,2,3]", """["1","2","t"]""", """[1,"2","t","e",{}]""")) {
            assertNull(text, PhoenixFrame.decode(text))
        }
        val long = "x".repeat(65)
        assertNull(PhoenixFrame.decode("""[null,null,"$long","e",{}]"""))
    }

    @Test
    fun `reads reply status`() {
        fun status(payload: String) = PhoenixFrame.decode("""["1","1","t","phx_reply",$payload]""")?.replyStatus()
        assertEquals("ok", status("""{"status":"ok","response":{}}"""))
        assertEquals("error", status("""{"status":"error","response":{"reason":"role_taken"}}"""))
        assertNull(status("""{"status":"odd"}"""))
        assertNull(PhoenixFrame.decode("""[null,null,"t","ice",{}]""")?.replyStatus())
    }
}
