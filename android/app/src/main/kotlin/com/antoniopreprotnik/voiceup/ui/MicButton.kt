package com.antoniopreprotnik.voiceup.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Button
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.antoniopreprotnik.voiceup.audio.Note
import com.antoniopreprotnik.voiceup.audio.VoiceState
import kotlin.math.log10

/** Tap to speak a command to Claude on the PC; tap again, or stop talking, to send it (S11.4). */
@Composable
fun MicButton(
    state: VoiceState,
    connected: Boolean,
    onTap: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var denied by remember { mutableStateOf(false) }
    val askForMic =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            denied = !granted
            if (granted) onTap()
        }
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
            onClick = {
                val permission = Manifest.permission.RECORD_AUDIO
                val granted = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
                if (granted || state !is VoiceState.Idle) onTap() else askForMic.launch(permission)
            },
            enabled = connected || state !is VoiceState.Idle,
            modifier = Modifier.fillMaxWidth().height(BUTTON_HEIGHT.dp),
        ) {
            Text(
                when (state) {
                    is VoiceState.Idle -> "Speak a command"
                    is VoiceState.Listening -> "Listening… tap to send"
                    VoiceState.Sending -> "Sending…"
                },
                style = MaterialTheme.typography.titleLarge,
            )
        }
        if (state is VoiceState.Listening) {
            LinearProgressIndicator(progress = { loudness(state.level) }, modifier = Modifier.fillMaxWidth())
        }
        val note =
            when {
                denied -> MIC_RATIONALE
                state is VoiceState.Idle -> state.note?.let(::noteText)
                else -> null
            }
        if (note != null) Text(note)
    }
}

/** RMS of PCM16 to 0..1, on a decibel scale from -60 dBFS. */
private fun loudness(rms: Double): Float {
    if (rms <= 0) return 0f
    val dbfs = DB_PER_DECADE * log10(rms / FULL_SCALE)
    return ((dbfs + DB_RANGE) / DB_RANGE).coerceIn(0.0, 1.0).toFloat()
}

private fun noteText(note: Note): String =
    when (note) {
        Note.SENT -> "Sent to your PC."
        Note.NOTHING_HEARD -> "Didn’t hear anything, so nothing was sent."
        Note.NO_PERMISSION -> MIC_RATIONALE
        Note.MIC_UNAVAILABLE -> "Couldn’t use the microphone. Is another app using it?"
        Note.NOT_CONNECTED -> "Not connected to your PC, so nothing was sent."
    }

private const val MIC_RATIONALE =
    "VoiceUp needs the microphone to hear your commands. The audio goes only to your PC. " +
        "Allow it in Android’s settings for VoiceUp."
private const val BUTTON_HEIGHT = 96
private const val FULL_SCALE = 32_768.0
private const val DB_RANGE = 60.0
private const val DB_PER_DECADE = 20
