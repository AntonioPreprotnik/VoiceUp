package com.antoniopreprotnik.voiceup.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ClipFramesTest {
    private var next = 0

    private fun frames(pcm: ByteArray) = clipFrames(pcm, "clip_00000001", { "msg_%08d".format(++next) }, { 5L })

    @Test
    fun `begin, chunks of at most 16 KB, then end with the clip's SHA-256`() {
        val pcm = ByteArray(40_000) { (it % 251).toByte() }
        val frames = frames(pcm)
        val begin = parsePhoneMessage((frames.first() as Frame.Text).json) as VoiceClipBegin
        val end = parsePhoneMessage((frames.last() as Frame.Text).json) as VoiceClipEnd
        val chunks = frames.drop(1).dropLast(1).map { (it as Frame.Binary).bytes }
        assertEquals("clip_00000001", begin.clipId)
        assertEquals(40_000, begin.bytes)
        assertEquals(listOf(16_384, 16_384, 7_232), chunks.map { it.size })
        assertArrayEquals(pcm, chunks.reduce { a, b -> a + b })
        assertEquals("clip_00000001", end.clipId)
        assertEquals(sha256Hex(pcm), end.sha256)
        assertTrue(begin.id != end.id)
    }

    @Test
    fun `an exact multiple of the chunk size has no empty chunk`() {
        val frames = frames(ByteArray(CHUNK_BYTES * 2))
        assertEquals(4, frames.size)
    }

    @Test
    fun `refuses what the PC would refuse`() {
        assertThrows(IllegalArgumentException::class.java) { frames(ByteArray(0)) }
        assertThrows(IllegalArgumentException::class.java) { frames(ByteArray(3)) }
        assertThrows(IllegalArgumentException::class.java) { frames(ByteArray(MAX_CLIP_BYTES + 2)) }
    }

    @Test
    fun `sha256 matches a known value`() {
        assertEquals(
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            sha256Hex("abc".toByteArray()),
        )
    }
}
