package com.antoniopreprotnik.voiceup.feedback

import com.antoniopreprotnik.voiceup.protocol.ClaudeState
import com.antoniopreprotnik.voiceup.protocol.ErrorMessage
import com.antoniopreprotnik.voiceup.protocol.Outcome
import com.antoniopreprotnik.voiceup.protocol.ResultMessage
import com.antoniopreprotnik.voiceup.protocol.StateMessage
import com.antoniopreprotnik.voiceup.protocol.TranscriptPreview
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PcFeedTest {
    private val clip = "clip_00000001"
    private val other = "clip_00000002"

    private fun preview(
        clipId: String = clip,
        countdownMs: Int? = 4_000,
    ) = TranscriptPreview(
        id = "msg_00000001",
        ts = 1,
        clipId = clipId,
        text = "run the tests",
        countdownMs = countdownMs,
    )

    private fun result(
        outcome: Outcome,
        reason: String? = null,
    ) = ResultMessage(id = "msg_00000002", ts = 1, clipId = clip, outcome = outcome, reason = reason)

    @Test
    fun `follows Claude's state and queue`() {
        val feed = PcFeed().on(StateMessage(id = "msg_00000001", ts = 1, state = ClaudeState.BUSY, queueLength = 2), 0)
        assertEquals(ClaudeState.BUSY, feed.claude)
        assertEquals(2, feed.queueLength)
    }

    @Test
    fun `a command goes from transcribing to preview to its result`() {
        var feed = PcFeed().sent(clip)
        assertEquals(Command.Transcribing(clip), feed.command)
        feed = feed.on(preview(), now = 10_000)
        assertEquals(Command.Preview(clip, "run the tests", 14_000), feed.command)
        feed = feed.on(result(Outcome.SENT), 0)
        assertEquals(Command.Done(clip, Outcome.SENT, null), feed.command)
    }

    @Test
    fun `a preview waiting for a confirm has no deadline`() {
        val feed = PcFeed().sent(clip).on(preview(countdownMs = null), 10_000)
        assertNull((feed.command as Command.Preview).deadline)
    }

    @Test
    fun `keeps the reason a command was blocked`() {
        val feed = PcFeed().sent(clip).on(result(Outcome.BLOCKED, "Claude is busy"), 0)
        assertEquals(Command.Done(clip, Outcome.BLOCKED, "Claude is busy"), feed.command)
    }

    @Test
    fun `an error for the clip ends it`() {
        val feed = PcFeed().sent(clip).on(ErrorMessage(id = "msg_00000003", ts = 1, clipId = clip, code = "BUSY"), 0)
        assertEquals(Command.Failed(clip, "BUSY"), feed.command)
    }

    @Test
    fun `ignores messages about another clip, an error without one, or after the end`() {
        val sent = PcFeed().sent(clip)
        assertEquals(sent, sent.on(preview(clipId = other), 0))
        assertEquals(sent, sent.on(ErrorMessage(id = "msg_00000003", ts = 1, code = "BUSY"), 0))
        val done = sent.on(result(Outcome.CANCELLED), 0)
        assertEquals(done, done.on(preview(), 0))
        assertEquals(PcFeed(), PcFeed().on(preview(), 0))
    }

    @Test
    fun `losing the channel forgets the state and an open command, but keeps an ending`() {
        val busy = PcFeed(claude = ClaudeState.BUSY, queueLength = 1)
        assertEquals(PcFeed(), busy.sent(clip).disconnected())
        val done = busy.sent(clip).on(result(Outcome.QUEUED), 0)
        assertEquals(PcFeed(command = Command.Done(clip, Outcome.QUEUED, null)), done.disconnected())
    }
}
