package com.antoniopreprotnik.voiceup.rtc

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SignalTest {
    private val sid = "session_01"

    private fun parse(
        event: String,
        json: String,
    ): Signal? = Signal.parse(event, Json.parseToJsonElement(json))

    @Test
    fun `parses each message the server forwards`() {
        assertEquals(Signal.SessionRequest(sid), parse("session:request", """{"session_id":"$sid"}"""))
        assertEquals(Signal.Offer(sid, "v=0"), parse("sdp:offer", """{"session_id":"$sid","sdp":"v=0"}"""))
        assertEquals(Signal.Answer(sid, "v=0"), parse("sdp:answer", """{"session_id":"$sid","sdp":"v=0"}"""))
        assertEquals(
            Signal.Ice(sid, "candidate:1", "0", 0),
            parse("ice", """{"session_id":"$sid","candidate":"candidate:1","sdp_mid":"0","sdp_m_line_index":0}"""),
        )
        assertEquals(
            Signal.Ice(sid, null, null, null),
            parse("ice", """{"session_id":"$sid","candidate":null,"sdp_mid":null,"sdp_m_line_index":null}"""),
        )
    }

    @Test
    fun `rejects what the server would reject`() {
        val big = "a".repeat(16_385)
        val bad =
            listOf(
                "input:click" to """{"session_id":"$sid"}""",
                "session:request" to """{"session_id":"short"}""",
                "session:request" to """{"session_id":"$sid","x":1}""",
                "sdp:offer" to """{"session_id":"$sid","sdp":""}""",
                "sdp:offer" to """{"session_id":"$sid","sdp":"$big"}""",
                "sdp:offer" to """{"session_id":"$sid","sdp":5}""",
                "ice" to """{"session_id":"$sid","candidate":"c","sdp_mid":"0","sdp_m_line_index":64}""",
                "ice" to """{"session_id":"$sid","candidate":"c","sdp_mid":"0","sdp_m_line_index":"0"}""",
                "ice" to """{"session_id":"$sid","candidate":null,"sdp_mid":"0","sdp_m_line_index":0}""",
                "ice" to """{"session_id":"$sid","candidate":"c"}""",
                "sdp:answer" to """["not","an","object"]""",
            )
        for ((event, json) in bad) assertNull("$event $json", parse(event, json))
    }

    @Test
    fun `payloads round-trip through parse`() {
        val signals =
            listOf(
                Signal.SessionRequest(sid),
                Signal.Offer(sid, "v=0\r\n"),
                Signal.Answer(sid, "v=0\r\n"),
                Signal.Ice(sid, "candidate:1 1 udp 1 10.0.0.2 5 typ host", "0", 0),
                Signal.Ice(sid, null, null, null),
            )
        for (signal in signals) {
            val payload: JsonElement = signal.payload()
            assertEquals(signal, Signal.parse(signal.event, Json.parseToJsonElement(payload.toString())))
        }
    }
}
