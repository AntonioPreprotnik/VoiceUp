package com.antoniopreprotnik.voiceup.rtc

import android.util.Log
import com.antoniopreprotnik.voiceup.protocol.Frame
import kotlinx.coroutines.suspendCancellableCoroutine
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack
import java.nio.ByteBuffer
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The phone's WebRTC peer (S11.3, connection only). It never offers: it answers the PC's offers,
 * including the PC's re-offers on an ICE restart, and receives the `voiceup` data channel.
 * Callbacks arrive on WebRTC's threads and go to the connection loop as [LinkEvent]s.
 */
class PhonePeer(
    private val factory: PeerConnectionFactory,
    private val onEvent: (LinkEvent) -> Unit,
    /** The PC's screen (S11.3 video), or null once this peer is gone. View-only: nothing goes back. */
    private val onVideo: (VideoTrack?) -> Unit,
) {
    private var generation = 0
    private var connection: PeerConnection? = null
    private var channel: DataChannel? = null
    private var sessionId: String? = null
    private val pendingIce = mutableListOf<IceCandidate>()

    /** Answers an offer for [session], making the peer first if needed. */
    suspend fun answer(
        session: String,
        sdp: String,
    ) {
        if (sessionId != session) close()
        val peer = connection ?: create(session)
        peer.awaitSet(SessionDescription(SessionDescription.Type.OFFER, sdp))
        pendingIce.forEach { peer.addIceCandidate(it) }
        pendingIce.clear()
        val answer = peer.awaitCreateAnswer()
        peer.awaitSet(answer)
        onEvent(LinkEvent.Outgoing(generation, Signal.Answer(session, answer.description)))
    }

    fun addIce(signal: Signal.Ice) {
        // A null candidate only marks the end of the PC's candidates.
        val candidate = signal.candidate ?: return
        if (signal.sessionId != sessionId) return
        val ice = IceCandidate(signal.sdpMid ?: "", signal.sdpMLineIndex ?: 0, candidate)
        val peer = connection
        if (peer == null || peer.remoteDescription == null) pendingIce.add(ice) else peer.addIceCandidate(ice)
    }

    fun isCurrent(eventGeneration: Int): Boolean = eventGeneration == generation

    /** Sends every frame in order, or returns false if the data channel isn't open. */
    fun send(frames: List<Frame>): Boolean {
        val open = channel?.takeIf { it.state() == DataChannel.State.OPEN } ?: return false
        return frames.all { frame ->
            when (frame) {
                is Frame.Text -> open.send(DataChannel.Buffer(ByteBuffer.wrap(frame.json.toByteArray()), false))
                is Frame.Binary -> open.send(DataChannel.Buffer(ByteBuffer.wrap(frame.bytes), true))
            }
        }
    }

    fun close() {
        // Before the connection disposes the track, so the screen stops drawing from it first.
        onVideo(null)
        generation += 1
        channel?.close()
        channel = null
        connection?.close()
        connection = null
        sessionId = null
        pendingIce.clear()
    }

    private fun create(session: String): PeerConnection {
        close()
        sessionId = session
        val mine = generation
        val config =
            PeerConnection.RTCConfiguration(ICE_SERVERS).apply {
                sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            }
        val peer =
            factory.createPeerConnection(config, Observer(mine, session))
                ?: error("WebRTC could not create a peer connection")
        connection = peer
        return peer
    }

    // PeerConnection.Observer requires every one of these callbacks.
    @Suppress("TooManyFunctions")
    private inner class Observer(
        private val mine: Int,
        private val session: String,
    ) : PeerConnection.Observer {
        override fun onIceCandidate(candidate: IceCandidate) {
            onEvent(
                LinkEvent.Outgoing(
                    mine,
                    Signal.Ice(session, candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex),
                ),
            )
        }

        override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
            onEvent(LinkEvent.PeerState(mine, newState))
        }

        override fun onDataChannel(dataChannel: DataChannel) {
            if (dataChannel.label() != CHANNEL_LABEL) {
                Log.w(TAG, "Closed an unexpected data channel")
                dataChannel.close()
                return
            }
            channel = dataChannel
            dataChannel.registerObserver(
                object : DataChannel.Observer {
                    override fun onBufferedAmountChange(previousAmount: Long) = Unit

                    override fun onStateChange() {
                        val state = dataChannel.state()
                        if (state == DataChannel.State.OPEN || state == DataChannel.State.CLOSED) {
                            onEvent(LinkEvent.Channel(mine, state == DataChannel.State.OPEN))
                        }
                    }

                    // The PC sends only JSON text (TECH_SPEC §9.1); the loop checks it.
                    override fun onMessage(buffer: DataChannel.Buffer) {
                        val size = buffer.data.remaining()
                        if (buffer.binary || size > MAX_MESSAGE) return
                        val bytes = ByteArray(size)
                        buffer.data.get(bytes)
                        onEvent(LinkEvent.Message(mine, bytes.decodeToString()))
                    }
                },
            )
        }

        override fun onSignalingChange(newState: PeerConnection.SignalingState) = Unit

        override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState) = Unit

        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit

        override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState) = Unit

        override fun onIceCandidatesRemoved(candidates: Array<out IceCandidate>) = Unit

        override fun onAddStream(stream: MediaStream) = Unit

        override fun onRemoveStream(stream: MediaStream) = Unit

        override fun onRenegotiationNeeded() = Unit

        override fun onAddTrack(
            receiver: RtpReceiver,
            streams: Array<out MediaStream>,
        ) {
            val track = receiver.track() as? VideoTrack ?: return
            if (mine == generation) onVideo(track)
        }
    }

    private companion object {
        const val TAG = "VoiceUpPeer"
        const val CHANNEL_LABEL = "voiceup"
        const val MAX_MESSAGE = 8_192

        // Home network for now (PLAN.md, 2026-11-30): public STUN only, no relay (decision note S8.1).
        val ICE_SERVERS =
            listOf(
                PeerConnection.IceServer
                    .builder(listOf("stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"))
                    .createIceServer(),
            )
    }
}

private suspend fun PeerConnection.awaitSet(description: SessionDescription) =
    suspendCancellableCoroutine { done ->
        val observer =
            object : SdpObserver {
                override fun onSetSuccess() = done.resume(Unit)

                override fun onSetFailure(error: String?) = done.resumeWithException(IllegalStateException(error))

                override fun onCreateSuccess(description: SessionDescription?) = Unit

                override fun onCreateFailure(error: String?) = Unit
            }
        if (description.type == SessionDescription.Type.OFFER) {
            setRemoteDescription(observer, description)
        } else {
            setLocalDescription(observer, description)
        }
    }

private suspend fun PeerConnection.awaitCreateAnswer(): SessionDescription =
    suspendCancellableCoroutine { done ->
        createAnswer(
            object : SdpObserver {
                override fun onCreateSuccess(description: SessionDescription) = done.resume(description)

                override fun onCreateFailure(error: String?) = done.resumeWithException(IllegalStateException(error))

                override fun onSetSuccess() = Unit

                override fun onSetFailure(error: String?) = Unit
            },
            MediaConstraints(),
        )
    }
