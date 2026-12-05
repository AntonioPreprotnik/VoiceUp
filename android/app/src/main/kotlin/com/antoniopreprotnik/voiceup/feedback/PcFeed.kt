package com.antoniopreprotnik.voiceup.feedback

import com.antoniopreprotnik.voiceup.protocol.ClaudeState
import com.antoniopreprotnik.voiceup.protocol.ErrorMessage
import com.antoniopreprotnik.voiceup.protocol.Outcome
import com.antoniopreprotnik.voiceup.protocol.PcMessage
import com.antoniopreprotnik.voiceup.protocol.ResultMessage
import com.antoniopreprotnik.voiceup.protocol.StateMessage
import com.antoniopreprotnik.voiceup.protocol.TranscriptPreview

/** The phone's own voice command, from sending to the PC's last word on it (S11.5). */
sealed interface Command {
    val clipId: String

    /** Sent; the PC is transcribing it. */
    data class Transcribing(
        override val clipId: String,
    ) : Command

    /** [deadline] is when the PC sends it, on the phone's clock; null waits for a confirm on the PC. */
    data class Preview(
        override val clipId: String,
        val text: String,
        val deadline: Long?,
    ) : Command

    data class Done(
        override val clipId: String,
        val outcome: Outcome,
        val reason: String?,
    ) : Command

    data class Failed(
        override val clipId: String,
        val code: String,
    ) : Command
}

/**
 * What the phone knows from the PC (S11.5): Claude's state and queue, and the last command. Pure:
 * each message gives a new value. Only messages about the phone's latest clip touch [command].
 */
data class PcFeed(
    val claude: ClaudeState? = null,
    val queueLength: Int = 0,
    val command: Command? = null,
) {
    fun sent(clipId: String): PcFeed = copy(command = Command.Transcribing(clipId))

    fun on(
        message: PcMessage,
        now: Long,
    ): PcFeed =
        when (message) {
            is StateMessage -> {
                copy(claude = message.state, queueLength = message.queueLength)
            }

            is TranscriptPreview -> {
                forClip(message.clipId) {
                    Command.Preview(
                        it,
                        message.text,
                        message.countdownMs?.let { ms ->
                            now +
                                ms
                        },
                    )
                }
            }

            is ResultMessage -> {
                forClip(message.clipId) { Command.Done(it, message.outcome, message.reason) }
            }

            is ErrorMessage -> {
                message.clipId?.let { clip -> forClip(clip) { Command.Failed(it, message.code) } }
                    ?: this
            }
        }

    /** The channel closed: Claude's state is no longer known, and an open command won't be heard of. */
    fun disconnected(): PcFeed =
        copy(
            claude = null,
            queueLength = 0,
            command = command?.takeIf { it is Command.Done || it is Command.Failed },
        )

    private fun forClip(
        clipId: String,
        next: (String) -> Command,
    ): PcFeed {
        val current = command ?: return this
        // Only the latest clip, and nothing after its ending: a late message can't revive it.
        if (current.clipId != clipId || current is Command.Done || current is Command.Failed) return this
        return copy(command = next(clipId))
    }
}
