package com.antoniopreprotnik.voiceup.audio

import com.antoniopreprotnik.voiceup.audio.VoiceRecorder.Recording
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VoiceControllerTest {
    private val recording = CompletableDeferred<Recording>()
    private var stops = 0
    private val sent = mutableListOf<ByteArray>()
    private var channelOpen = true

    private fun TestScope.controller() =
        VoiceController(
            scope = backgroundScope,
            record = { onLevel ->
                onLevel(LEVEL)
                recording.await()
            },
            stopRecording = { stops += 1 },
            send = { pcm ->
                sent += pcm
                channelOpen
            },
        )

    @Test
    fun `a tap listens, the clip is sent, and the note says so`() =
        runTest(UnconfinedTestDispatcher()) {
            val voice = controller()
            voice.tap()
            assertEquals(VoiceState.Listening(LEVEL), voice.state.value)
            recording.complete(Recording.Clip(ByteArray(4)))
            assertEquals(VoiceState.Idle(Note.SENT), voice.state.value)
            assertEquals(1, sent.size)
        }

    @Test
    fun `a second tap ends the recording`() =
        runTest(UnconfinedTestDispatcher()) {
            val voice = controller()
            voice.tap()
            voice.tap()
            assertEquals(1, stops)
        }

    @Test
    fun `says when nothing could be sent`() =
        runTest(UnconfinedTestDispatcher()) {
            channelOpen = false
            val voice = controller()
            voice.tap()
            recording.complete(Recording.Clip(ByteArray(4)))
            assertEquals(VoiceState.Idle(Note.NOT_CONNECTED), voice.state.value)
        }

    @Test
    fun `sends nothing when nothing was heard or the mic is unavailable`() =
        runTest(UnconfinedTestDispatcher()) {
            val voice = controller()
            voice.tap()
            recording.complete(Recording.NothingHeard)
            assertEquals(VoiceState.Idle(Note.NOTHING_HEARD), voice.state.value)
            assertTrue(sent.isEmpty())
        }

    @Test
    fun `leaving the screen drops the recording`() =
        runTest(UnconfinedTestDispatcher()) {
            val voice = controller()
            voice.tap()
            voice.cancel()
            recording.complete(Recording.Clip(ByteArray(4)))
            assertEquals(VoiceState.Idle(), voice.state.value)
            assertTrue(sent.isEmpty())
        }

    private companion object {
        const val LEVEL = 500.0
    }
}
