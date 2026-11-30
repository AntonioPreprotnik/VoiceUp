package com.antoniopreprotnik.voiceup.settings

import java.net.URI
import java.net.URISyntaxException

/** Where the phone finds the PC: the signaling server and the PC's ID (TECH_SPEC §9.2). */
data class ConnectionSettings(
    val serverUrl: String,
    val pcId: String,
)

enum class SettingsError {
    SERVER_URL,
    PC_ID,
}

/** Pure validation, the same rules as the server's `VoiceUp.Signal`. */
object ConnectionSettingsValidator {
    private val pcIdPattern = Regex("[A-Za-z0-9_-]{22}")
    private const val MAX_PORT = 65_535

    /** Trims both fields and returns the cleaned settings, or every field that is wrong. */
    fun validate(
        serverUrl: String,
        pcId: String,
    ): Result {
        val url = serverUrl.trim().trimEnd('/')
        val id = pcId.trim()
        val errors =
            buildSet {
                if (!isServerUrl(url)) add(SettingsError.SERVER_URL)
                if (!pcIdPattern.matches(id)) add(SettingsError.PC_ID)
            }
        return if (errors.isEmpty()) Result.Valid(ConnectionSettings(url, id)) else Result.Invalid(errors)
    }

    private fun isServerUrl(url: String): Boolean {
        val uri =
            try {
                URI(url)
            } catch (_: URISyntaxException) {
                return false
            }
        val schemeOk = uri.scheme == "ws" || uri.scheme == "wss"
        val hostOk = !uri.host.isNullOrBlank()
        val portOk = uri.port == -1 || uri.port in 1..MAX_PORT
        val bare =
            uri.rawPath.isNullOrEmpty() &&
                uri.rawQuery == null &&
                uri.rawFragment == null &&
                uri.userInfo == null
        return schemeOk && hostOk && portOk && bare
    }

    sealed interface Result {
        data class Valid(
            val settings: ConnectionSettings,
        ) : Result

        data class Invalid(
            val errors: Set<SettingsError>,
        ) : Result
    }
}
