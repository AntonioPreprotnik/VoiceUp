package com.antoniopreprotnik.voiceup.audio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.coroutines.coroutineContext

/**
 * Records one voice command (S11.4): 16 kHz mono PCM16 from the microphone, in memory only, until
 * [Endpointer] hears the user stop, [stop] is called, or 60 s pass.
 */
class VoiceRecorder(
    context: Context,
) {
    private val appContext = context.applicationContext

    @Volatile private var stopRequested = false

    /** The second tap: ends the recording and keeps what was heard. */
    fun stop() {
        stopRequested = true
    }

    /** Records until it ends; cancelling the coroutine drops the audio. */
    suspend fun record(onLevel: (Double) -> Unit): Recording =
        withContext(Dispatchers.IO) {
            val granted =
                appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            if (!granted) return@withContext Recording.NoPermission
            stopRequested = false
            val minBuffer = AudioRecord.getMinBufferSize(Endpointer.SAMPLE_RATE, CHANNEL, ENCODING)
            val audio =
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    Endpointer.SAMPLE_RATE,
                    CHANNEL,
                    ENCODING,
                    maxOf(minBuffer, Endpointer.FRAME_SAMPLES * BYTES_PER_SAMPLE * BUFFER_FRAMES),
                )
            if (audio.state != AudioRecord.STATE_INITIALIZED) {
                audio.release()
                return@withContext Recording.MicUnavailable
            }
            try {
                audio.startRecording()
                capture(audio, onLevel)
            } finally {
                audio.stop()
                audio.release()
            }
        }

    private suspend fun capture(
        audio: AudioRecord,
        onLevel: (Double) -> Unit,
    ): Recording {
        val endpointer = Endpointer()
        val frame = ShortArray(Endpointer.FRAME_SAMPLES)
        val pcm = ByteArrayOutputStream()
        val bytes = ByteBuffer.allocate(Endpointer.FRAME_SAMPLES * BYTES_PER_SAMPLE).order(ByteOrder.LITTLE_ENDIAN)
        while (true) {
            coroutineContext.ensureActive()
            val read = audio.read(frame, 0, frame.size)
            if (read < 0) return Recording.MicUnavailable
            if (read < frame.size) continue
            bytes.clear()
            bytes.asShortBuffer().put(frame)
            pcm.write(bytes.array())
            onLevel(Endpointer.rms(frame))
            val decision = endpointer.feed(frame)
            when {
                decision == Endpointer.Decision.STOP_NO_SPEECH -> return Recording.NothingHeard
                decision != Endpointer.Decision.CONTINUE || stopRequested -> return Recording.Clip(pcm.toByteArray())
            }
        }
    }

    sealed interface Recording {
        class Clip(
            val pcm: ByteArray,
        ) : Recording

        data object NothingHeard : Recording

        data object NoPermission : Recording

        data object MicUnavailable : Recording
    }

    private companion object {
        const val CHANNEL = AudioFormat.CHANNEL_IN_MONO
        const val ENCODING = AudioFormat.ENCODING_PCM_16BIT
        const val BYTES_PER_SAMPLE = 2
        const val BUFFER_FRAMES = 10
    }
}
