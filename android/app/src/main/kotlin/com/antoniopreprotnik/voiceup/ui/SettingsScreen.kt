package com.antoniopreprotnik.voiceup.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.antoniopreprotnik.voiceup.rtc.ConnectionStatus
import com.antoniopreprotnik.voiceup.settings.ConnectionSettings
import com.antoniopreprotnik.voiceup.settings.ConnectionSettingsValidator
import com.antoniopreprotnik.voiceup.settings.SettingsError

/**
 * The connection status, then [voice] (the mic button, S11.4) once set up, then the one-time setup:
 * the server address and the PC's ID, shown in VoiceUp on the PC.
 */
@Composable
fun SettingsScreen(
    saved: ConnectionSettings?,
    connection: ConnectionStatus,
    onSave: (ConnectionSettings) -> Unit,
    modifier: Modifier = Modifier,
    voice: @Composable () -> Unit = {},
) {
    var serverUrl by remember { mutableStateOf("") }
    var pcId by remember { mutableStateOf("") }
    var errors by remember { mutableStateOf(emptySet<SettingsError>()) }
    var justSaved by remember { mutableStateOf(false) }

    LaunchedEffect(saved) {
        if (saved != null) {
            serverUrl = saved.serverUrl
            pcId = saved.pcId
        }
    }

    Column(
        modifier = modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("VoiceUp", style = MaterialTheme.typography.headlineMedium)
        Text(
            if (saved == null) "Not set up yet: enter the details from VoiceUp on the PC." else statusText(connection),
            style = MaterialTheme.typography.titleMedium,
        )
        if (saved != null) voice()
        SettingField(
            value = serverUrl,
            onValueChange = {
                serverUrl = it
                justSaved = false
            },
            label = "Server address",
            placeholder = "ws://192.168.1.20:4000",
            error =
                "Use ws://<PC address>:<port>, nothing after the port".takeIf {
                    SettingsError.SERVER_URL in errors
                },
            keyboardType = KeyboardType.Uri,
        )
        SettingField(
            value = pcId,
            onValueChange = {
                pcId = it
                justSaved = false
            },
            label = "PC ID",
            placeholder = null,
            error =
                "22 letters, digits, - or _, as shown in VoiceUp on the PC".takeIf {
                    SettingsError.PC_ID in errors
                },
            keyboardType = KeyboardType.Ascii,
        )
        Button(onClick = {
            when (val result = ConnectionSettingsValidator.validate(serverUrl, pcId)) {
                is ConnectionSettingsValidator.Result.Valid -> {
                    errors = emptySet()
                    onSave(result.settings)
                    justSaved = true
                }

                is ConnectionSettingsValidator.Result.Invalid -> {
                    errors = result.errors
                    justSaved = false
                }
            }
        }) { Text("Save") }
        if (justSaved) Text("Saved.")
    }
}

@Composable
private fun SettingField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    placeholder: String?,
    error: String?,
    keyboardType: KeyboardType,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        isError = error != null,
        supportingText = error?.let { { Text(it) } },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        modifier = Modifier.fillMaxWidth(),
    )
}

private fun statusText(status: ConnectionStatus): String =
    when (status) {
        ConnectionStatus.NO_SERVER -> "Can’t reach the VoiceUp server. Is it running on the PC, on this Wi-Fi?"
        ConnectionStatus.WAITING_FOR_PC -> "Waiting for the PC. Turn on Phone connection in VoiceUp’s settings."
        ConnectionStatus.CONNECTING -> "Connecting…"
        ConnectionStatus.CONNECTED -> "Connected to your PC."
    }
