package com.antoniopreprotnik.voiceup.audio

import com.antoniopreprotnik.voiceup.audio.VoiceRecorder.Recording
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** What the mic button shows (S11.4). */
sealed interface VoiceState {
    /** Ready; [note] says how the last command went, if there was one. */
    data class Idle(
        val note: Note? = null,
    ) : VoiceState

    data class Listening(
        val level: Double,
    ) : VoiceState

    data object Sending : VoiceState
}

enum class Note { SENT, NOTHING_HEARD, NO_PERMISSION, MIC_UNAVAILABLE, NOT_CONNECTED }

/**
 * One tap starts a recording, a second ends it; the [Endpointer] can end it first. The clip goes to
 * [send], which says whether it reached the data channel. Plain Kotlin, so it's unit-tested.
 */
class VoiceController(
    private val scope: CoroutineScope,
    private val record: suspend (onLevel: (Double) -> Unit) -> Recording,
    private val stopRecording: () -> Unit,
    private val send: suspend (ByteArray) -> Boolean,
) {
    private val mutableState = MutableStateFlow<VoiceState>(VoiceState.Idle())
    val state: StateFlow<VoiceState> = mutableState.asStateFlow()
    private var job: Job? = null

    fun tap() {
        when (mutableState.value) {
            is VoiceState.Idle -> start()

            is VoiceState.Listening -> stopRecording()

            // Already on its way; a tap can't take it back.
            VoiceState.Sending -> Unit
        }
    }

    /** The app left the screen: drop whatever was being recorded. */
    fun cancel() {
        job?.cancel()
        job = null
        if (mutableState.value !is VoiceState.Idle) mutableState.value = VoiceState.Idle()
    }

    private fun start() {
        mutableState.value = VoiceState.Listening(0.0)
        job =
            scope.launch {
                val recording = record { level -> mutableState.value = VoiceState.Listening(level) }
                mutableState.value =
                    when (recording) {
                        is Recording.Clip -> {
                            mutableState.value = VoiceState.Sending
                            VoiceState.Idle(if (send(recording.pcm)) Note.SENT else Note.NOT_CONNECTED)
                        }

                        Recording.NothingHeard -> {
                            VoiceState.Idle(Note.NOTHING_HEARD)
                        }

                        Recording.NoPermission -> {
                            VoiceState.Idle(Note.NO_PERMISSION)
                        }

                        Recording.MicUnavailable -> {
                            VoiceState.Idle(Note.MIC_UNAVAILABLE)
                        }
                    }
            }
    }
}
