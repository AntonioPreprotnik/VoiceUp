package com.antoniopreprotnik.voiceup.rtc

import android.util.Log
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * The phone's connection to the signaling server on the PC (S8.2): joins `pc:<pcId>` as the
 * phone. Every message is checked against the server's rules; nothing it carries is logged.
 */
class SignalingSocket(
    http: OkHttpClient,
    serverUrl: String,
    pcId: String,
    private val onEvent: (LinkEvent) -> Unit,
) {
    private val topic = "pc:$pcId"
    private val ref = AtomicInteger()
    private val lost = AtomicBoolean(false)

    @Volatile private var joinRef: String? = null

    @Volatile private var pendingJoin: String? = null
    private val socket: WebSocket

    init {
        val request = Request.Builder().url("$serverUrl/socket/websocket?vsn=2.0.0&role=phone").build()
        socket = http.newWebSocket(request, Listener())
    }

    fun push(signal: Signal) {
        val join = joinRef ?: return
        socket.send(PhoenixFrame(join, nextRef(), topic, signal.event, signal.payload()).encode())
    }

    /** Phoenix closes a socket that sends nothing for 60 s. */
    fun heartbeat() {
        socket.send(PhoenixFrame(null, nextRef(), "phoenix", "heartbeat", JsonObject(emptyMap())).encode())
    }

    fun close() {
        lost.set(true)
        socket.close(NORMAL_CLOSURE, null)
    }

    private fun nextRef(): String = ref.incrementAndGet().toString()

    private fun reportLost() {
        joinRef = null
        if (lost.compareAndSet(false, true)) onEvent(LinkEvent.SocketLost)
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(
            webSocket: WebSocket,
            response: Response,
        ) {
            val join = nextRef()
            pendingJoin = join
            webSocket.send(PhoenixFrame(join, join, topic, "phx_join", JsonObject(emptyMap())).encode())
        }

        override fun onMessage(
            webSocket: WebSocket,
            text: String,
        ) {
            val frame = PhoenixFrame.decode(text)
            if (frame == null) {
                Log.w(TAG, "Dropped a malformed frame")
                return
            }
            if (frame.topic != topic) return
            when {
                frame.event == "phx_reply" && frame.ref == pendingJoin -> {
                    joined(webSocket, frame)
                }

                frame.event == "phx_reply" -> {
                    if (frame.replyStatus() == "error") Log.w(TAG, "The server refused a message: ${reason(frame)}")
                }

                frame.event == "phx_error" || frame.event == "phx_close" -> {
                    webSocket.close(NORMAL_CLOSURE, null)
                }

                else -> {
                    val signal = Signal.parse(frame.event, frame.payload)
                    if (signal == null) {
                        Log.w(TAG, "Dropped an invalid message: ${frame.event.take(MAX_LOGGED)}")
                    } else {
                        onEvent(LinkEvent.Incoming(signal))
                    }
                }
            }
        }

        private fun joined(
            webSocket: WebSocket,
            frame: PhoenixFrame,
        ) {
            pendingJoin = null
            if (frame.replyStatus() == "ok") {
                joinRef = frame.ref
                onEvent(LinkEvent.Joined)
            } else {
                // role_taken: another phone holds this PC's channel.
                Log.w(TAG, "The server refused the join: ${reason(frame)}")
                webSocket.close(NORMAL_CLOSURE, null)
            }
        }

        override fun onClosing(
            webSocket: WebSocket,
            code: Int,
            reason: String,
        ) {
            webSocket.close(NORMAL_CLOSURE, null)
        }

        override fun onClosed(
            webSocket: WebSocket,
            code: Int,
            reason: String,
        ) {
            reportLost()
        }

        override fun onFailure(
            webSocket: WebSocket,
            t: Throwable,
            response: Response?,
        ) {
            Log.i(TAG, "Signaling connection failed: ${t.javaClass.simpleName}")
            reportLost()
        }
    }

    private fun reason(frame: PhoenixFrame): String {
        val response = (frame.payload as? JsonObject)?.get("response") as? JsonObject
        return ((response?.get("reason") as? JsonPrimitive)?.content ?: "unknown").take(MAX_LOGGED)
    }

    private companion object {
        const val TAG = "VoiceUpSignaling"
        const val NORMAL_CLOSURE = 1000
        const val MAX_LOGGED = 32
    }
}
