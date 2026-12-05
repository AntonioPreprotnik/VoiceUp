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

    /** A voice clip to send (S11.4); [sent] says whether the data channel took every frame. */
    class SendClip(
        val frames: List<Frame>,
        val sent: CompletableDeferred<Boolean>,
    ) : LinkEvent
}
