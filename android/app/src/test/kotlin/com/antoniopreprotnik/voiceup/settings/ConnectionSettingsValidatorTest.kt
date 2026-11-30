package com.antoniopreprotnik.voiceup.settings

import org.junit.Assert.assertEquals
import org.junit.Test

class ConnectionSettingsValidatorTest {
    private val pcId = "AbCdEfGhIjKlMnOpQr-_01"

    private fun errors(
        url: String,
        id: String = pcId,
    ): Set<SettingsError> =
        when (val r = ConnectionSettingsValidator.validate(url, id)) {
            is ConnectionSettingsValidator.Result.Valid -> emptySet()
            is ConnectionSettingsValidator.Result.Invalid -> r.errors
        }

    @Test
    fun `accepts ws and wss addresses with or without a port`() {
        val good = listOf("ws://10.46.152.116:4000", "ws://pc.local", "wss://example.org:443", "ws://[fe80::1]:4000")
        for (url in good) {
            assertEquals(url, emptySet<SettingsError>(), errors(url))
        }
    }

    @Test
    fun `trims spaces and a trailing slash`() {
        val result = ConnectionSettingsValidator.validate("  ws://10.0.0.2:4000/ ", " $pcId ")
        assertEquals(
            ConnectionSettingsValidator.Result.Valid(ConnectionSettings("ws://10.0.0.2:4000", pcId)),
            result,
        )
    }

    @Test
    fun `rejects other schemes, missing hosts, paths and bad ports`() {
        val bad =
            listOf(
                "",
                "10.0.0.2:4000",
                "http://10.0.0.2:4000",
                "ws://",
                "ws://10.0.0.2:4000/socket",
                "ws://10.0.0.2:4000?x=1",
                "ws://user@10.0.0.2:4000",
                "ws://10.0.0.2:99999",
                "ws://has space",
            )
        for (url in bad) {
            assertEquals(url, setOf(SettingsError.SERVER_URL), errors(url))
        }
    }

    @Test
    fun `rejects a PC ID that is not 22 base64url characters`() {
        for (id in listOf("", "short", "AbCdEfGhIjKlMnOpQr+/01", "AbCdEfGhIjKlMnOpQr-_012")) {
            assertEquals(id, setOf(SettingsError.PC_ID), errors("ws://10.0.0.2:4000", id))
        }
    }

    @Test
    fun `reports both fields when both are wrong`() {
        assertEquals(setOf(SettingsError.SERVER_URL, SettingsError.PC_ID), errors("nope", "nope"))
    }
}
