package com.antoniopreprotnik.voiceup.rtc

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

/**
 * The signaling messages, with the server's exact rules (server/lib/voiceup/signal.ex, TECH_SPEC
 * §9.2). Checked on the way in and built only from checked values on the way out.
 */
sealed interface Signal {
    val sessionId: String

    data class SessionRequest(
        override val sessionId: String,
    ) : Signal

    data class Offer(
        override val sessionId: String,
        val sdp: String,
    ) : Signal

    data class Answer(
        override val sessionId: String,
        val sdp: String,
    ) : Signal

    /** A null candidate marks the end of candidates. */
    data class Ice(
        override val sessionId: String,
        val candidate: String?,
        val sdpMid: String?,
        val sdpMLineIndex: Int?,
    ) : Signal

    val event: String
        get() =
            when (this) {
                is SessionRequest -> "session:request"
                is Offer -> "sdp:offer"
                is Answer -> "sdp:answer"
                is Ice -> "ice"
            }

    fun payload(): JsonObject =
        JsonObject(
            when (this) {
                is SessionRequest -> {
                    mapOf(SESSION_ID to JsonPrimitive(sessionId))
                }

                is Offer -> {
                    mapOf(SESSION_ID to JsonPrimitive(sessionId), "sdp" to JsonPrimitive(sdp))
                }

                is Answer -> {
                    mapOf(SESSION_ID to JsonPrimitive(sessionId), "sdp" to JsonPrimitive(sdp))
                }

                is Ice -> {
                    mapOf(
                        SESSION_ID to JsonPrimitive(sessionId),
                        "candidate" to (candidate?.let(::JsonPrimitive) ?: JsonNull),
                        "sdp_mid" to (sdpMid?.let(::JsonPrimitive) ?: JsonNull),
                        "sdp_m_line_index" to (sdpMLineIndex?.let(::JsonPrimitive) ?: JsonNull),
                    )
                }
            },
        )

    companion object {
        const val SESSION_ID = "session_id"
        private const val MAX_SDP = 16_384
        private const val MAX_CANDIDATE = 1_024
        private const val MAX_MID = 64
        private const val MAX_M_LINE_INDEX = 63
        private val sessionIdPattern = Regex("[A-Za-z0-9_-]{8,64}")

        fun isSessionId(value: String): Boolean = sessionIdPattern.matches(value)

        /** Null unless the message has exactly the expected keys, types and sizes. */
        fun parse(
            event: String,
            payload: Any?,
        ): Signal? {
            val obj = payload as? JsonObject ?: return null
            val sessionId = text(obj[SESSION_ID])?.takeIf(::isSessionId) ?: return null
            return when (event) {
                "session:request" -> SessionRequest(sessionId).takeIf { obj.keys == setOf(SESSION_ID) }
                "sdp:offer", "sdp:answer" -> parseSdp(event, sessionId, obj)
                "ice" -> parseIce(sessionId, obj)
                else -> null
            }
        }

        private fun parseSdp(
            event: String,
            sessionId: String,
            obj: JsonObject,
        ): Signal? {
            if (obj.keys != setOf(SESSION_ID, "sdp")) return null
            val sdp = text(obj["sdp"])?.takeIf { it.isNotEmpty() && it.toByteArray().size <= MAX_SDP } ?: return null
            return if (event == "sdp:offer") Offer(sessionId, sdp) else Answer(sessionId, sdp)
        }

        private fun parseIce(
            sessionId: String,
            obj: JsonObject,
        ): Signal? {
            if (obj.keys != setOf(SESSION_ID, "candidate", "sdp_mid", "sdp_m_line_index")) return null
            val candidate = nullableText(obj["candidate"])
            val mid = nullableText(obj["sdp_mid"])
            val index = nullableIndex(obj["sdp_m_line_index"])
            if (candidate == null || mid == null || index == null) return null
            val ice = Ice(sessionId, candidate.value, mid.value, index.value)
            return ice.takeIf(::withinLimits)
        }

        private fun withinLimits(ice: Ice): Boolean {
            val sizesOk =
                (ice.candidate?.toByteArray()?.size ?: 0) <= MAX_CANDIDATE &&
                    (ice.sdpMid?.toByteArray()?.size ?: 0) <= MAX_MID
            val indexOk = ice.sdpMLineIndex == null || ice.sdpMLineIndex in 0..MAX_M_LINE_INDEX
            // The end-of-candidates marker has all three null.
            val endOk = ice.candidate != null || (ice.sdpMid == null && ice.sdpMLineIndex == null)
            return sizesOk && indexOk && endOk
        }

        private class NullableIndex(
            val value: Int?,
        )

        private fun nullableIndex(element: Any?): NullableIndex? =
            when {
                element is JsonNull -> NullableIndex(null)
                element is JsonPrimitive && !element.isString -> element.intOrNull?.let(::NullableIndex)
                else -> null
            }

        private class Nullable(
            val value: String?,
        )

        private fun text(element: Any?): String? = (element as? JsonPrimitive)?.takeIf { it.isString }?.content

        private fun nullableText(element: Any?): Nullable? =
            when {
                element is JsonNull -> Nullable(null)
                element is JsonPrimitive && element.isString -> Nullable(element.content)
                else -> null
            }
    }
}
