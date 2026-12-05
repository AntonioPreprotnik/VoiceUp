package com.antoniopreprotnik.voiceup.ui

import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.antoniopreprotnik.voiceup.feedback.Command
import com.antoniopreprotnik.voiceup.feedback.PcFeed
import com.antoniopreprotnik.voiceup.protocol.ClaudeState
import com.antoniopreprotnik.voiceup.protocol.Outcome
import kotlinx.coroutines.delay

/** Claude's state on the PC, and what happened to the last command (S11.5). */
@Composable
fun FeedbackPanel(
    feed: PcFeed,
    onCancel: (clipId: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        feed.claude?.let { Text(claudeText(it, feed.queueLength), style = MaterialTheme.typography.titleMedium) }
        feed.command?.let { CommandCard(it, onCancel) }
    }
}

@Composable
private fun CommandCard(
    command: Command,
    onCancel: (String) -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (command) {
                is Command.Transcribing -> Text("The PC is transcribing your command…")
                is Command.Preview -> PreviewContent(command, onCancel)
                is Command.Done -> Text(doneText(command))
                is Command.Failed -> Text(failedText(command.code))
            }
        }
    }
}

@Composable
private fun PreviewContent(
    preview: Command.Preview,
    onCancel: (String) -> Unit,
) {
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(preview) {
        while (true) {
            now = SystemClock.elapsedRealtime()
            delay(TICK_MS)
        }
    }
    Text("“${preview.text}”", style = MaterialTheme.typography.titleMedium)
    val deadline = preview.deadline
    Text(
        if (deadline == null) {
            "Waiting for you to confirm on the PC."
        } else {
            val seconds = ((deadline - now).coerceAtLeast(0) + MS_PER_S - 1) / MS_PER_S
            "Sends to Claude in $seconds s."
        },
    )
    OutlinedButton(onClick = { onCancel(preview.clipId) }) { Text("Cancel") }
}

internal fun claudeText(
    state: ClaudeState,
    queueLength: Int,
): String {
    val text =
        when (state) {
            ClaudeState.STARTING -> "Claude is starting."
            ClaudeState.IDLE -> "Claude is ready."
            ClaudeState.BUSY -> "Claude is working."
            ClaudeState.AWAITING_PERMISSION -> "Claude is asking for permission. Answer it on the PC."
            ClaudeState.AWAITING_INPUT -> "Claude is waiting for your answer on the PC."
            ClaudeState.EXITED -> "Claude’s session has ended. Restart it on the PC."
            ClaudeState.UNKNOWN -> "Can’t tell if Claude is ready. Check the PC."
        }
    return if (queueLength > 0) "$text $queueLength waiting in the queue." else text
}

private fun doneText(done: Command.Done): String =
    when (done.outcome) {
        Outcome.SENT -> "Sent to Claude."
        Outcome.QUEUED -> "Queued: it goes to Claude when Claude is ready."
        Outcome.BLOCKED -> "Not sent: ${done.reason ?: "Claude isn’t ready"}"
        Outcome.CANCELLED -> "Cancelled. Nothing was sent."
    }

private fun failedText(code: String): String =
    when (code) {
        "BUSY" -> "Not sent: the PC is handling another voice command. Try again in a moment."
        "NO_SPEECH" -> "Not sent: the PC didn’t hear any speech."
        "TRANSCRIPT_DROPPED" -> "Not sent: nothing usable was heard."
        "TRANSCRIPT_TOO_LONG" -> "Not sent: that was too long to send safely. Say it in shorter parts."
        "TRANSCRIBE_TIMEOUT" -> "Not sent: transcription took too long. Try again."
        else -> "Not sent: the PC couldn’t use it ($code)."
    }

private const val TICK_MS = 250L
private const val MS_PER_S = 1_000L
