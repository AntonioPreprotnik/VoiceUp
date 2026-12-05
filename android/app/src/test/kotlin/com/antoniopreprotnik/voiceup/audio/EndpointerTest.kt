package com.antoniopreprotnik.voiceup.audio

import com.antoniopreprotnik.voiceup.audio.Endpointer.Decision
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class EndpointerTest {
    private val frameMs = 20

    private fun tone(amplitude: Double) =
        ShortArray(Endpointer.FRAME_SAMPLES) { (amplitude * sin(2 * PI * 220 * it / 16_000.0)).toInt().toShort() }

    private fun noise(amplitude: Int): ShortArray {
        val random = java.util.Random(1)
        return ShortArray(Endpointer.FRAME_SAMPLES) { (random.nextInt(2 * amplitude + 1) - amplitude).toShort() }
    }

    /** Feeds [ms] of [frame] and returns the last decision, stopping early on any stop. */
    private fun Endpointer.run(
        frame: ShortArray,
        ms: Int,
    ): Decision {
        var decision = Decision.CONTINUE
        repeat(ms / frameMs) {
            decision = feed(frame)
            if (decision != Decision.CONTINUE) return decision
        }
        return decision
    }

    @Test
    fun `ends after speech and then 1,5 s of quiet`() {
        val endpointer = Endpointer()
        assertEquals(Decision.CONTINUE, endpointer.run(noise(30), 500))
        assertEquals(Decision.CONTINUE, endpointer.run(tone(4_000.0), 2_000))
        assertTrue(endpointer.speech)
        assertEquals(Decision.CONTINUE, endpointer.run(noise(30), 1_400))
        assertEquals(Decision.STOP_SILENCE, endpointer.run(noise(30), 200))
    }

    @Test
    fun `a short pause between words does not end it`() {
        val endpointer = Endpointer()
        endpointer.run(noise(30), 300)
        endpointer.run(tone(4_000.0), 1_000)
        assertEquals(Decision.CONTINUE, endpointer.run(noise(30), 800))
        endpointer.run(tone(4_000.0), 1_000)
        assertEquals(Decision.CONTINUE, endpointer.run(noise(30), 1_000))
    }

    @Test
    fun `gives up when nothing is said for 8 s`() {
        val endpointer = Endpointer()
        assertEquals(Decision.STOP_NO_SPEECH, endpointer.run(noise(30), 9_000))
        assertFalse(endpointer.speech)
    }

    @Test
    fun `a click is not speech`() {
        val endpointer = Endpointer()
        endpointer.run(noise(30), 500)
        endpointer.run(tone(8_000.0), 40)
        assertFalse(endpointer.speech)
    }

    @Test
    fun `counts a word said straight after the tap`() {
        val endpointer = Endpointer()
        endpointer.run(tone(4_000.0), 1_000)
        assertTrue(endpointer.speech)
        assertEquals(Decision.STOP_SILENCE, endpointer.run(noise(30), 1_600))
    }

    @Test
    fun `a steady noise ends the recording well before 60 s`() {
        val endpointer = Endpointer()
        assertEquals(Decision.STOP_SILENCE, endpointer.run(noise(2_000), 25_000))
    }

    @Test
    fun `talking for 10 s without a pause is not cut`() {
        val endpointer = Endpointer()
        assertEquals(Decision.CONTINUE, endpointer.run(tone(4_000.0), 10_000))
    }

    @Test
    fun `stops at 60 s while the user keeps talking`() {
        val endpointer = Endpointer()
        var decision = Decision.CONTINUE
        while (decision == Decision.CONTINUE) {
            decision = endpointer.run(tone(4_000.0), 1_000)
            if (decision == Decision.CONTINUE) decision = endpointer.run(noise(30), 500)
        }
        assertEquals(Decision.STOP_MAX, decision)
    }

    @Test
    fun `rms of a silent frame is zero`() {
        assertEquals(0.0, Endpointer.rms(ShortArray(Endpointer.FRAME_SAMPLES)), 0.0)
        assertEquals(0.0, Endpointer.rms(ShortArray(0)), 0.0)
    }
}
