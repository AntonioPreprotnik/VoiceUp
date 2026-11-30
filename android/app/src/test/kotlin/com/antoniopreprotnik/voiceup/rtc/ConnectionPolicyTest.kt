package com.antoniopreprotnik.voiceup.rtc

import com.antoniopreprotnik.voiceup.rtc.ConnectionPolicy.Companion.ASK_AGAIN_MS
import com.antoniopreprotnik.voiceup.rtc.ConnectionPolicy.Companion.RECOVER_MS
import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionPolicyTest {
    private var next = 0

    private fun policy() = ConnectionPolicy { "session_${++next}" }

    @Test
    fun `asks the PC to connect once joined`() {
        val p = policy()
        assertEquals(ConnectionStatus.NO_SERVER, p.status)
        assertEquals(listOf(Action.Request("session_1")), p.onJoined(0))
        assertEquals(ConnectionStatus.WAITING_FOR_PC, p.status)
    }

    @Test
    fun `asks again with the same session while nothing comes`() {
        val p = policy()
        p.onJoined(0)
        assertEquals(emptyList<Action>(), p.onTick(ASK_AGAIN_MS - 1))
        assertEquals(listOf(Action.Request("session_1")), p.onTick(ASK_AGAIN_MS))
    }

    @Test
    fun `stops asking once connected`() {
        val p = policy()
        p.onJoined(0)
        p.onOffer()
        assertEquals(ConnectionStatus.CONNECTING, p.status)
        p.onPeerConnected()
        assertEquals(ConnectionStatus.CONNECTED, p.status)
        assertEquals(emptyList<Action>(), p.onTick(60_000))
    }

    @Test
    fun `gives the PC time to recover a dropped connection`() {
        val p = policy()
        p.onJoined(0)
        p.onPeerConnected()
        p.onPeerDown(1_000)
        assertEquals(ConnectionStatus.CONNECTING, p.status)
        assertEquals(emptyList<Action>(), p.onTick(1_000 + RECOVER_MS - 1))
        p.onPeerConnected()
        assertEquals(ConnectionStatus.CONNECTED, p.status)
        assertEquals(emptyList<Action>(), p.onTick(1_000 + RECOVER_MS))
    }

    @Test
    fun `starts a new session when recovery takes too long`() {
        val p = policy()
        p.onJoined(0)
        p.onPeerConnected()
        p.onPeerDown(1_000)
        assertEquals(
            listOf(Action.ResetPeer, Action.Request("session_2")),
            p.onTick(1_000 + RECOVER_MS),
        )
        assertEquals(ConnectionStatus.WAITING_FOR_PC, p.status)
    }

    @Test
    fun `keeps a connected peer when the server goes away`() {
        val p = policy()
        p.onJoined(0)
        p.onPeerConnected()
        p.onSocketLost()
        assertEquals(ConnectionStatus.CONNECTED, p.status)
        assertEquals(emptyList<Action>(), p.onTick(100_000))
        // Back on the server while still connected: no new session.
        assertEquals(emptyList<Action>(), p.onJoined(100_000))
    }

    @Test
    fun `shows no server while waiting and the socket drops, and does nothing until rejoined`() {
        val p = policy()
        p.onJoined(0)
        p.onSocketLost()
        assertEquals(ConnectionStatus.NO_SERVER, p.status)
        assertEquals(emptyList<Action>(), p.onTick(ASK_AGAIN_MS * 3))
        assertEquals(listOf(Action.Request("session_2")), p.onJoined(ASK_AGAIN_MS * 3))
    }

    @Test
    fun `backs off to 8 seconds`() {
        assertEquals(
            listOf(1_000L, 2_000L, 4_000L, 8_000L, 8_000L),
            listOf(0, 1, 2, 3, 10).map(ConnectionPolicy::reconnectDelayMs),
        )
    }
}
