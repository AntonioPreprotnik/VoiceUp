package com.antoniopreprotnik.voiceup.audio

import kotlin.math.sqrt

/**
 * Decides when a recording ends (S11.4, decision note S11.4-endpointing): a loudness threshold
 * above a tracked noise floor. The PC runs Silero VAD on every clip anyway, so the phone only has
 * to notice that the user stopped talking. Feed it 20 ms frames of 16 kHz PCM16; pure, no Android.
 */
class Endpointer {
    private var floor = INITIAL_FLOOR
    private var loudFrames = 0
    private var heardSpeech = false
    private var quietMs = 0
    private var elapsedMs = 0

    /** Whether speech was heard so far. */
    val speech: Boolean get() = heardSpeech

    fun feed(frame: ShortArray): Decision {
        elapsedMs += frame.size * MS_PER_SECOND / SAMPLE_RATE
        val level = rms(frame)
        val loud = level > maxOf(MIN_SPEECH_RMS, floor * SPEECH_OVER_FLOOR)
        if (loud) {
            loudFrames += 1
            quietMs = 0
            if (loudFrames >= START_FRAMES) heardSpeech = true
        } else {
            loudFrames = 0
            quietMs += frame.size * MS_PER_SECOND / SAMPLE_RATE
        }
        // The floor follows the quietest level at once and anything louder slowly: a word said
        // straight after the tap counts, a long sentence isn't cut, and a steady noise stops
        // counting as speech after about 16 s.
        val rise = if (loud) LOUD_FLOOR_RISE else FLOOR_RISE
        floor = if (level < floor) level else floor + (level - floor) * rise
        return when {
            elapsedMs >= MAX_MS -> Decision.STOP_MAX
            heardSpeech && quietMs >= END_SILENCE_MS -> Decision.STOP_SILENCE
            !heardSpeech && elapsedMs >= NO_SPEECH_MS -> Decision.STOP_NO_SPEECH
            else -> Decision.CONTINUE
        }
    }

    enum class Decision { CONTINUE, STOP_SILENCE, STOP_MAX, STOP_NO_SPEECH }

    companion object {
        const val SAMPLE_RATE = 16_000
        const val FRAME_SAMPLES = 320
        const val MAX_MS = 60_000
        const val END_SILENCE_MS = 1_500
        const val NO_SPEECH_MS = 8_000
        private const val MS_PER_SECOND = 1_000
        private const val START_FRAMES = 3
        private const val SPEECH_OVER_FLOOR = 3.0
        private const val FLOOR_RISE = 0.01
        private const val LOUD_FLOOR_RISE = 0.0005

        /** A quiet room, until the first frames say otherwise. */
        private const val INITIAL_FLOOR = 30.0

        /** About -50 dBFS: quieter than this is never speech, however quiet the room. */
        private const val MIN_SPEECH_RMS = 100.0

        fun rms(frame: ShortArray): Double {
            if (frame.isEmpty()) return 0.0
            var sum = 0.0
            for (sample in frame) sum += sample.toDouble() * sample
            return sqrt(sum / frame.size)
        }
    }
}
