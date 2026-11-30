package com.antoniopreprotnik.voiceup.rtc

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/** A Phoenix Channels V2 frame: `[join_ref, ref, topic, event, payload]` (TECH_SPEC §9.2). */
data class PhoenixFrame(
    val joinRef: String?,
    val ref: String?,
    val topic: String,
    val event: String,
    val payload: JsonElement,
) {
    fun encode(): String =
        JsonArray(
            listOf(
                joinRef?.let(::JsonPrimitive) ?: JsonNull,
                ref?.let(::JsonPrimitive) ?: JsonNull,
                JsonPrimitive(topic),
                JsonPrimitive(event),
                payload,
            ),
        ).toString()

    /** `ok` or `error` when this is a reply to a push, else null. */
    fun replyStatus(): String? {
        if (event != "phx_reply") return null
        val status = (payload as? JsonObject)?.get("status") as? JsonPrimitive
        return status?.contentOrNull?.takeIf { it == "ok" || it == "error" }
    }

    companion object {
        private const val FIELDS = 5
        private const val MAX_NAME = 64

        /** Null for anything that isn't a well-formed frame. */
        fun decode(text: String): PhoenixFrame? {
            val array =
                try {
                    Json.parseToJsonElement(text) as? JsonArray
                } catch (_: SerializationException) {
                    null
                } ?: return null
            if (array.size != FIELDS) return null
            val parts = array.iterator()
            val joinRef = optionalString(parts.next()) ?: return null
            val ref = optionalString(parts.next()) ?: return null
            val topic = string(parts.next())?.takeIf { it.length <= MAX_NAME } ?: return null
            val event = string(parts.next())?.takeIf { it.length <= MAX_NAME } ?: return null
            val payload = parts.next()
            return PhoenixFrame(joinRef.value, ref.value, topic, event, payload)
        }

        private class Optional(
            val value: String?,
        )

        private fun optionalString(element: JsonElement): Optional? =
            when {
                element is JsonNull -> Optional(null)
                element is JsonPrimitive && element.isString -> Optional(element.content)
                else -> null
            }

        private fun string(element: JsonElement): String? =
            (element as? JsonPrimitive)?.takeIf { it.isString }?.jsonPrimitive?.content
    }
}
