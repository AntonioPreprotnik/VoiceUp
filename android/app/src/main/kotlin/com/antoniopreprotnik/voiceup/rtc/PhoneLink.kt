package com.antoniopreprotnik.voiceup.rtc

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.antoniopreprotnik.voiceup.protocol.Frame
import com.antoniopreprotnik.voiceup.settings.ConnectionSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import org.webrtc.PeerConnection.PeerConnectionState
import org.webrtc.PeerConnectionFactory
import java.security.SecureRandom
import java.util.Base64

/**
 * The phone's connection to the PC (S11.3, connection only): signaling socket, WebRTC peer and the
 * rules in [ConnectionPolicy], run as one loop so nothing races. Runs while the app is on screen.
 */
class PhoneLink(
    context: Context,
) {
    private val appContext = context.applicationContext
    private val http = OkHttpClient()
    private val factory: PeerConnectionFactory by lazy {
        PeerConnectionFactory.initialize(
            PeerConnectionFactory.InitializationOptions.builder(appContext).createInitializationOptions(),
        )
        PeerConnectionFactory.builder().createPeerConnectionFactory()
    }
    private val random = SecureRandom()
    private val mutableStatus = MutableStateFlow(ConnectionStatus.NO_SERVER)
    val status: StateFlow<ConnectionStatus> = mutableStatus.asStateFlow()

    @Volatile private var events: Channel<LinkEvent>? = null

    /** Sends a clip's frames through the loop; false if not connected or the channel refused it. */
    suspend fun sendClip(frames: List<Frame>): Boolean {
        val loop = events ?: return false
        val sent = CompletableDeferred<Boolean>()
        if (loop.trySend(LinkEvent.SendClip(frames, sent)).isFailure) return false
        return sent.await()
    }

    /** A message id or clip id: 16 random hex digits after [prefix], as the protocol allows. */
    fun newId(prefix: String): String {
        val bytes = ByteArray(ID_BYTES)
        random.nextBytes(bytes)
        return prefix + "_" + bytes.joinToString("") { "%02x".format(it) }
    }

    /** Connects and keeps connecting until cancelled. */
    suspend fun run(settings: ConnectionSettings): Unit =
        coroutineScope {
            val events = Channel<LinkEvent>(Channel.UNLIMITED)
            this@PhoneLink.events = events
            val loop = Loop(this, settings, events)
            val ticker =
                launch {
                    while (true) {
                        delay(TICK_MS)
                        events.send(LinkEvent.Tick)
                    }
                }
            try {
                mutableStatus.value = loop.policy.status
                for (event in events) {
                    loop.handle(event, SystemClock.elapsedRealtime())
                    mutableStatus.value = loop.policy.status
                }
            } finally {
                this@PhoneLink.events = null
                // A clip still waiting will never be sent.
                while (true) {
                    val left = events.tryReceive().getOrNull() ?: break
                    if (left is LinkEvent.SendClip) left.sent.complete(false)
                }
                ticker.cancel()
                loop.close()
                mutableStatus.value = ConnectionStatus.NO_SERVER
            }
        }

    /** 128 random bits, unpadded base64url: 22 characters. */
    private fun newSessionId(): String {
        val bytes = ByteArray(SESSION_ID_BYTES)
        random.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    /** One run's state. Only the loop coroutine touches it. */
    private inner class Loop(
        private val scope: CoroutineScope,
        private val settings: ConnectionSettings,
        private val events: Channel<LinkEvent>,
    ) {
        private val send: (LinkEvent) -> Unit = { events.trySend(it) }
        val policy = ConnectionPolicy(::newSessionId)
        private val peer = PhonePeer(factory, send)
        private var socket: SignalingSocket? = connect()
        private var attempt = 0
        private var sinceHeartbeat = 0L

        private fun connect() = SignalingSocket(http, settings.serverUrl, settings.pcId, send)

        suspend fun handle(
            event: LinkEvent,
            now: Long,
        ) {
            when (event) {
                LinkEvent.Joined -> {
                    attempt = 0
                    act(policy.onJoined(now))
                }

                LinkEvent.SocketLost -> {
                    socketLost()
                }

                LinkEvent.Reconnect -> {
                    if (socket == null) socket = connect()
                }

                LinkEvent.Tick -> {
                    tick(now)
                }

                is LinkEvent.Incoming -> {
                    incoming(event.signal)
                }

                is LinkEvent.Outgoing, is LinkEvent.PeerState, is LinkEvent.Channel, is LinkEvent.SendClip -> {
                    fromPeer(event, now)
                }
            }
        }

        private fun fromPeer(
            event: LinkEvent,
            now: Long,
        ) {
            when (event) {
                is LinkEvent.Outgoing -> {
                    if (peer.isCurrent(event.generation)) socket?.push(event.signal)
                }

                is LinkEvent.PeerState -> {
                    if (peer.isCurrent(event.generation)) peerState(event.state, now)
                }

                is LinkEvent.Channel -> {
                    if (peer.isCurrent(event.generation) && !event.open) policy.onPeerDown(now)
                }

                is LinkEvent.SendClip -> {
                    event.sent.complete(peer.send(event.frames))
                }

                else -> {}
            }
        }

        fun close() {
            socket?.close()
            peer.close()
        }

        private fun socketLost() {
            socket = null
            policy.onSocketLost()
            val wait = ConnectionPolicy.reconnectDelayMs(attempt++)
            scope.launch {
                delay(wait)
                events.send(LinkEvent.Reconnect)
            }
        }

        private fun tick(now: Long) {
            sinceHeartbeat += TICK_MS
            if (sinceHeartbeat >= HEARTBEAT_MS) {
                sinceHeartbeat = 0
                socket?.heartbeat()
            }
            act(policy.onTick(now))
        }

        private fun act(actions: List<Action>) {
            for (action in actions) {
                when (action) {
                    is Action.Request -> socket?.push(Signal.SessionRequest(action.sessionId))
                    Action.ResetPeer -> peer.close()
                }
            }
        }

        private suspend fun incoming(signal: Signal) {
            if (signal.sessionId != policy.sessionId) return
            when (signal) {
                is Signal.Offer -> answer(signal)

                is Signal.Ice -> peer.addIce(signal)

                // The phone only asks and answers; it never receives these.
                is Signal.SessionRequest, is Signal.Answer -> Unit
            }
        }

        private suspend fun answer(offer: Signal.Offer) {
            policy.onOffer()
            try {
                peer.answer(offer.sessionId, offer.sdp)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: IllegalStateException) {
                Log.w(TAG, "Could not answer the PC's offer: ${error.message?.take(MAX_LOGGED)}")
            }
        }

        private fun peerState(
            state: PeerConnectionState,
            now: Long,
        ) {
            when (state) {
                PeerConnectionState.CONNECTED -> {
                    policy.onPeerConnected()
                }

                PeerConnectionState.DISCONNECTED, PeerConnectionState.FAILED, PeerConnectionState.CLOSED -> {
                    policy.onPeerDown(now)
                }

                // Nothing to do until it connects or fails.
                PeerConnectionState.NEW, PeerConnectionState.CONNECTING -> {}
            }
        }
    }

    private companion object {
        const val TAG = "VoiceUpLink"
        const val TICK_MS = 1_000L
        const val HEARTBEAT_MS = 30_000L
        const val SESSION_ID_BYTES = 16
        const val ID_BYTES = 8
        const val MAX_LOGGED = 64
    }
}
