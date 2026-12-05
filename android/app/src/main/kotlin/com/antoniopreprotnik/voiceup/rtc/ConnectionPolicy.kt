package com.antoniopreprotnik.voiceup.rtc

/** What the screen shows about the connection. */
enum class ConnectionStatus {
    NO_SERVER,
    WAITING_FOR_PC,
    CONNECTING,
    CONNECTED,
}

/** What the connection should do next. */
sealed interface Action {
    /** Ask the PC to connect. The PC creates the peer and sends the offer. */
    data class Request(
        val sessionId: String,
    ) : Action

    /** Drop the current peer; a new one starts with the PC's next offer. */
    data object ResetPeer : Action
}

/**
 * The phone's side of S10.2's rules, pure. The PC offers and restarts ICE; the phone answers, and
 * asks again when nothing comes. A dropped connection gets RECOVER_MS for the PC's ICE restart;
 * after that the phone starts a new session. A connected peer survives the server going away.
 */
class ConnectionPolicy(
    private val newSessionId: () -> String,
) {
    var status: ConnectionStatus = ConnectionStatus.NO_SERVER
        private set
    var sessionId: String? = null
        private set
    private var joined = false
    private var lastRequest = 0L
    private var downSince: Long? = null

    fun onJoined(now: Long): List<Action> {
        joined = true
        if (status == ConnectionStatus.CONNECTED) return emptyList()
        return startSession(now)
    }

    fun onSocketLost() {
        joined = false
        if (status != ConnectionStatus.CONNECTED && downSince == null) status = ConnectionStatus.NO_SERVER
    }

    /** The PC sent an offer: a first one or an ICE restart. */
    fun onOffer() {
        if (status == ConnectionStatus.WAITING_FOR_PC) status = ConnectionStatus.CONNECTING
    }

    fun onPeerConnected() {
        status = ConnectionStatus.CONNECTED
        downSince = null
    }

    /** Disconnected, failed, closed, or the data channel closed. */
    fun onPeerDown(now: Long) {
        if (downSince == null) downSince = now
        status = if (joined) ConnectionStatus.CONNECTING else ConnectionStatus.NO_SERVER
    }

    fun onTick(now: Long): List<Action> {
        if (!joined) return emptyList()
        val down = downSince
        if (down != null) {
            return if (now - down >= RECOVER_MS) listOf(Action.ResetPeer) + startSession(now) else emptyList()
        }
        // The PC may have started after the first request, or given up on it: ask again.
        if (status == ConnectionStatus.CONNECTED || now - lastRequest < ASK_AGAIN_MS) return emptyList()
        return listOfNotNull(sessionId?.let { request(it, now) })
    }

    private fun startSession(now: Long): List<Action> {
        val id = newSessionId()
        sessionId = id
        downSince = null
        status = ConnectionStatus.WAITING_FOR_PC
        return listOf(request(id, now))
    }

    private fun request(
        id: String,
        now: Long,
    ): Action {
        lastRequest = now
        return Action.Request(id)
    }

    companion object {
        const val RECOVER_MS = 10_000L
        const val ASK_AGAIN_MS = 5_000L

        /** 1 s, 2 s, 4 s, then every 8 s, as on the PC. */
        private const val FIRST_RETRY_MS = 1_000L
        private const val MAX_DOUBLINGS = 3

        fun reconnectDelayMs(attempt: Int): Long = FIRST_RETRY_MS shl attempt.coerceIn(0, MAX_DOUBLINGS)
    }
}
