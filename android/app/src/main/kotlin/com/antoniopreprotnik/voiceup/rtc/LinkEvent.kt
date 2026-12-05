package com.antoniopreprotnik.voiceup.rtc

import com.antoniopreprotnik.voiceup.protocol.Frame
import kotlinx.coroutines.CompletableDeferred
import org.webrtc.PeerConnection

/** Everything the connection loop reacts to, from the socket, the peer and its own timers. */
sealed interface LinkEvent {
    data object Joined : LinkEvent

    data object SocketLost : LinkEvent

    data object Reconnect : LinkEvent

    data object Tick : LinkEvent

    data class Incoming(
        val signal: Signal,
    ) : LinkEvent

    /** From a peer: [generation] tells a current peer from a replaced one. */
    data class Outgoing(
        val generation: Int,
        val signal: Signal,
    ) : LinkEvent

    data class PeerState(
        val generation: Int,
        val state: PeerConnection.PeerConnectionState,
    ) : LinkEvent

    data class Channel(
        val generation: Int,
        val open: Boolean,
    ) : LinkEvent

    /** A text message from the PC, unread (S11.5). */
    data class Message(
        val generation: Int,
        val text: String,
    ) : LinkEvent

    /** Frames to send, such as a voice clip (S11.4); [sent] says whether the channel took them all. */
    class Send(
        val frames: List<Frame>,
        val sent: CompletableDeferred<Boolean>,
    ) : LinkEvent
}
