package com.antoniopreprotnik.voiceup.protocol

/** One data-channel message: JSON text, or a binary chunk of the clip. */
sealed interface Frame {
    data class Text(
        val json: String,
    ) : Frame

    class Binary(
        val bytes: ByteArray,
    ) : Frame
}
