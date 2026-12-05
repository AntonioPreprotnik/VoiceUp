package com.antoniopreprotnik.voiceup.protocol

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator

/**
 * The data-channel messages (TECH_SPEC §9.1, protocol/). Flat JSON: the envelope `{ v, type, id,
 * ts }` plus the type's own fields. The same rules as the PC's zod schemas: anything else fails to
 * decode. Phone → PC carries voice only.
 */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("type")
sealed interface Message {
    val v: Int
    val id: String
    val ts: Long
}

/** What the phone sends. */
@Serializable
sealed interface PhoneMessage : Message

/** What the PC sends. */
@Serializable
sealed interface PcMessage : Message

@Serializable
@SerialName("voiceClip.begin")
data class VoiceClipBegin(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String,
    val sampleRate: Int = SAMPLE_RATE,
    val format: String = FORMAT,
    val bytes: Int,
) : PhoneMessage {
    init {
        checkEnvelope(v, id, ts)
        requireId(clipId)
        require(sampleRate == SAMPLE_RATE) { "sampleRate" }
        require(format == FORMAT) { "format" }
        require(bytes in 1..MAX_CLIP_BYTES) { "bytes" }
    }
}

@Serializable
@SerialName("voiceClip.end")
data class VoiceClipEnd(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String,
    val sha256: String,
) : PhoneMessage {
    init {
        checkEnvelope(v, id, ts)
        requireId(clipId)
        require(SHA256.matches(sha256)) { "sha256" }
    }
}

@Serializable
@SerialName("cancel")
data class Cancel(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String,
) : PhoneMessage {
    init {
        checkEnvelope(v, id, ts)
        requireId(clipId)
    }
}

/** Claude's state as the PC's reducer names it. */
@Serializable
enum class ClaudeState {
    @SerialName("starting")
    STARTING,

    @SerialName("idle")
    IDLE,

    @SerialName("busy")
    BUSY,

    @SerialName("awaitingPermission")
    AWAITING_PERMISSION,

    @SerialName("awaitingInput")
    AWAITING_INPUT,

    @SerialName("exited")
    EXITED,

    @SerialName("unknown")
    UNKNOWN,
}

@Serializable
@SerialName("state")
data class StateMessage(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val state: ClaudeState,
    val queueLength: Int,
) : PcMessage {
    init {
        checkEnvelope(v, id, ts)
        require(queueLength in 0..MAX_QUEUE) { "queueLength" }
    }
}

@Serializable
@SerialName("transcriptPreview")
data class TranscriptPreview(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String,
    val text: String,
    /** Null: the preview waits for the user to confirm on the PC. */
    val countdownMs: Int? = null,
) : PcMessage {
    init {
        checkEnvelope(v, id, ts)
        requireId(clipId)
        require(text.length <= MAX_TEXT) { "text" }
        require(countdownMs == null || countdownMs in 0..MAX_COUNTDOWN_MS) { "countdownMs" }
    }
}

@Serializable
enum class Outcome {
    @SerialName("sent")
    SENT,

    @SerialName("queued")
    QUEUED,

    @SerialName("blocked")
    BLOCKED,

    @SerialName("cancelled")
    CANCELLED,
}

@Serializable
@SerialName("result")
data class ResultMessage(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String,
    val outcome: Outcome,
    val reason: String? = null,
) : PcMessage {
    init {
        checkEnvelope(v, id, ts)
        requireId(clipId)
        require(reason == null || reason.length <= MAX_REASON) { "reason" }
    }
}

@Serializable
@SerialName("error")
data class ErrorMessage(
    override val v: Int = VERSION,
    override val id: String,
    override val ts: Long,
    val clipId: String? = null,
    val code: String,
) : PcMessage {
    init {
        checkEnvelope(v, id, ts)
        if (clipId != null) requireId(clipId)
        require(CODE.matches(code)) { "code" }
    }
}

const val VERSION = 1
const val SAMPLE_RATE = 16_000
const val FORMAT = "pcm_s16le"

/** 60 s of 16 kHz mono 16-bit PCM. */
const val MAX_CLIP_BYTES = 1_920_000
private const val MAX_QUEUE = 10
private const val MAX_TEXT = 4000
private const val MAX_COUNTDOWN_MS = 15_000
private const val MAX_REASON = 200
private val ID = Regex("^[A-Za-z0-9_-]{8,64}$")
private val SHA256 = Regex("^[0-9a-f]{64}$")
private val CODE = Regex("^[A-Z][A-Z0-9_]{1,47}$")

private fun requireId(value: String) = require(ID.matches(value)) { "id" }

private fun checkEnvelope(
    v: Int,
    id: String,
    ts: Long,
) {
    require(v == VERSION) { "v" }
    requireId(id)
    require(ts >= 0) { "ts" }
}

/** Strict: unknown keys and types fail; `v` and the defaults are always written. */
val ProtocolJson =
    Json {
        ignoreUnknownKeys = false
        encodeDefaults = true
        explicitNulls = false
    }

/** Reads one message from the PC, or null if it breaks any rule (the caller closes the channel). */
fun parsePcMessage(text: String): PcMessage? = decodeOrNull { ProtocolJson.decodeFromString<PcMessage>(text) }

/** Reads one phone message; the PC does this, the phone uses it only in tests. */
fun parsePhoneMessage(text: String): PhoneMessage? = decodeOrNull { ProtocolJson.decodeFromString<PhoneMessage>(text) }

fun encode(message: PhoneMessage): String = ProtocolJson.encodeToString(PhoneMessage.serializer(), message)

private inline fun <T> decodeOrNull(block: () -> T): T? =
    try {
        block()
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
