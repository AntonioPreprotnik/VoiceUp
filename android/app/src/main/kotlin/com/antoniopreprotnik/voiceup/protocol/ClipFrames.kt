package com.antoniopreprotnik.voiceup.protocol

import java.security.MessageDigest

/** The chunk size the PC accepts at most (TECH_SPEC §9.1). */
const val CHUNK_BYTES = 16_384

/**
 * A recorded clip as the PC expects it (S11.4, TECH_SPEC §9.1): `voiceClip.begin`, the PCM16 in
 * 16 KB chunks, then `voiceClip.end` with the SHA-256 of the whole clip. [newId] makes message ids.
 */
fun clipFrames(
    pcm: ByteArray,
    clipId: String,
    newId: () -> String,
    now: () -> Long,
): List<Frame> {
    require(pcm.isNotEmpty() && pcm.size % 2 == 0 && pcm.size <= MAX_CLIP_BYTES) { "pcm" }
    val begin = VoiceClipBegin(id = newId(), ts = now(), clipId = clipId, bytes = pcm.size)
    val chunks =
        (pcm.indices step CHUNK_BYTES).map {
            Frame.Binary(
                pcm.copyOfRange(it, minOf(it + CHUNK_BYTES, pcm.size)),
            )
        }
    val end = VoiceClipEnd(id = newId(), ts = now(), clipId = clipId, sha256 = sha256Hex(pcm))
    return listOf(Frame.Text(encode(begin))) + chunks + Frame.Text(encode(end))
}

fun sha256Hex(bytes: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
