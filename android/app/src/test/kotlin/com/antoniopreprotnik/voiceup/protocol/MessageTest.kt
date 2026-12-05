package com.antoniopreprotnik.voiceup.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The same fixtures the PC tests its zod schemas against (protocol/fixtures). */
class MessageTest {
    private val fixtures = File("../../protocol/fixtures")
    private val phoneTypes = setOf("voiceClip.begin", "voiceClip.end", "cancel")

    private fun files(
        type: String,
        kind: String,
    ): List<File> = File(fixtures, "$type/$kind").listFiles().orEmpty().filter { it.extension == "json" }

    private fun parse(
        type: String,
        file: File,
    ): Message? = if (type in phoneTypes) parsePhoneMessage(file.readText()) else parsePcMessage(file.readText())

    private val types: List<String>
        get() =
            fixtures
                .listFiles()
                .orEmpty()
                .filter { it.isDirectory }
                .map { it.name }

    @Test
    fun `finds every message type`() {
        assertEquals(
            setOf("voiceClip.begin", "voiceClip.end", "cancel", "state", "transcriptPreview", "result", "error"),
            types.toSet(),
        )
    }

    @Test
    fun `accepts every valid fixture`() {
        for (type in types) {
            val valid = files(type, "valid")
            assertTrue(type, valid.isNotEmpty())
            for (file in valid) assertNotNull("$type/${file.name}", parse(type, file))
        }
    }

    @Test
    fun `rejects every invalid fixture`() {
        for (type in types) {
            val invalid = files(type, "invalid")
            assertTrue(type, invalid.isNotEmpty())
            for (file in invalid) assertNull("$type/${file.name}", parse(type, file))
        }
    }

    @Test
    fun `keeps the two directions apart`() {
        for (file in files("state", "valid")) assertNull(parsePhoneMessage(file.readText()))
        for (file in files("cancel", "valid")) assertNull(parsePcMessage(file.readText()))
    }

    @Test
    fun `writes what the PC reads back`() {
        val begin = VoiceClipBegin(id = "msg_0001", ts = 1L, clipId = "clip_7f3a9c21", bytes = 64_000)
        val text = encode(begin)
        assertTrue(text, text.contains("\"type\":\"voiceClip.begin\""))
        assertTrue(text, text.contains("\"v\":1"))
        assertEquals(begin, parsePhoneMessage(text))
    }
}
