import { ipcMain, type IpcMainEvent, type WebContents } from 'electron'
import type { DeliveryOutcome } from '../../core/delivery/delivery'
import type { MessageCode } from '../../core/messages'
import { PreviewWindow, type PreviewSettings } from '../../core/preview'
import { transcribeTimeoutMs, type RecordingToggle } from '../../core/recordingToggle'
import { clean } from '../../core/text/clean'
import { arbitrate, type VoiceSource } from '../../core/voiceArbiter'
import { RecorderError } from '../../shared/ipc'
import { Channels } from '../../shared/ipcChannels'
import type { WorkerCommand, WorkerEvent } from '../../shared/worker'
import { SENDERS } from '../ipc/allowlist'
import { validateSender } from '../ipc/validateSender'
import { log } from '../log'
import { logTranscript } from '../logConfig'
import { schedule } from '../schedule'
import type { Overlay } from '../overlay'

export interface RecordingOptions {
  readonly toggle: RecordingToggle
  readonly sendToWorker: (command: WorkerCommand) => void
  /** False once the worker has crashed too often to come back. */
  readonly workerRunning: () => boolean
  /** Replaces a worker stuck on a decode. */
  readonly restartWorker: () => void
  readonly recorder: WebContents
  /** Read at each recording, so a new choice applies from the next one. */
  readonly getDeviceId: () => string | null
  /** A transcript with fewer words than this is dropped. */
  readonly minWords: number
  /** Why voice is off right now, or null. */
  readonly voiceBlock: () => MessageCode | null
  readonly previewSettings: () => PreviewSettings
  /** Takes the text once the user lets it through, and holds one that was blocked. */
  readonly delivery: {
    readonly holding: boolean
    deliver(text: string): DeliveryOutcome
    retry(): void
  }
  /** Feedback for a phone clip; nothing is reported for a hotkey recording. */
  readonly phone?: PhoneFeedback
  /** Esc, held only while there is something to cancel (TECH_SPEC §4.4). */
  readonly escape: { hold(onPress: () => void): void; release(): void }
  /**
   * Where a transcript goes instead of Claude, such as the wizard's microphone test, or null for
   * Claude. A diverted transcript skips the preview, since nothing is sent.
   */
  readonly divert?: () => ((text: string) => void) | null
  readonly overlay: Pick<
    Overlay,
    'recordingStarted' | 'level' | 'speechEnded' | 'preview' | 'finished' | 'cancelled' | 'failed'
  >
}

export type { VoiceSource } from '../../core/voiceArbiter'

/** What became of a phone clip: taken, or the code the phone is told (S12.3). */
/** What the phone is told about its own command (S12.4), the moment each thing happens. */
export interface PhoneFeedback {
  preview(clipId: string, text: string, countdownMs: number | null): void
  result(
    clipId: string,
    outcome: 'sent' | 'queued' | 'blocked' | 'cancelled',
    reason?: string
  ): void
  failed(clipId: string, code: string): void
}

export type PhoneClipResult =
  { readonly taken: true } | { readonly taken: false; readonly code: MessageCode | 'BUSY' }

/** Ties the hotkey, the recorder window and the worker together for one recording at a time. */
export class RecordingController {
  private transcribeTimer: ReturnType<typeof setTimeout> | undefined
  private clipMs = 0
  private sourceNow: VoiceSource = 'hotkey'
  /** The phone clip under way, from its arrival to its result. */
  private phoneClipId: string | undefined
  private readonly preview: PreviewWindow

  constructor(private readonly options: RecordingOptions) {
    this.preview = new PreviewWindow({
      schedule,
      now: () => Date.now(),
      onSend: (text) => {
        log.info(`Sending ${this.sourceNow} voice`)
        options.overlay.finished()
        options.escape.release()
        const outcome = options.delivery.deliver(text)
        if (outcome.kind === 'tooLong') this.phoneFailed('TRANSCRIPT_TOO_LONG')
        else if (outcome.kind === 'blocked') this.phoneResult('blocked', outcome.reason)
        else this.phoneResult(outcome.kind)
      },
      onCancel: () => {
        log.info('Preview cancelled')
        options.overlay.cancelled()
        options.escape.release()
        this.phoneResult('cancelled')
      }
    })
    ipcMain.on(Channels.recorderError, (event: IpcMainEvent, raw: unknown) => {
      if (!validateSender(event, ...SENDERS[Channels.recorderError])) return
      const parsed = RecorderError.safeParse(raw)
      if (!parsed.success) {
        log.warn(`Dropped an invalid IPC payload on ${Channels.recorderError}`)
        return
      }
      this.onRecorderError(parsed.data.recordingId, parsed.data.code)
    })
  }

  press(): void {
    const { toggle, sendToWorker, getDeviceId, overlay, escape, workerRunning } = this.options
    // One command at a time: a phone clip on its way through isn't the hotkey's to cancel (S12.3).
    if (arbitrate('hotkey', this.activity()) === 'busy') {
      log.info('Hotkey: busy with a phone command')
      overlay.failed('VOICE_BUSY')
      return
    }
    // Never a new recording while one waits to be sent. A press in the guard does nothing at all.
    if (this.preview.active) {
      if (this.preview.press()) log.info('Hotkey: send now')
      return
    }
    // Never a new recording while one waits for a retry.
    if (this.options.delivery.holding) {
      log.info('Hotkey: retry')
      this.options.delivery.retry()
      return
    }
    // Starting now would open the mic for a recording nothing can ever end.
    if (toggle.phase === 'idle' && !workerRunning()) {
      log.warn('Hotkey: no speech worker to record with')
      overlay.failed('WORKER_CRASHED')
      return
    }
    const block = toggle.phase === 'idle' ? this.options.voiceBlock() : null
    if (block !== null) {
      log.warn(`Hotkey: voice is off, ${block}`)
      overlay.failed(block)
      return
    }
    const command = toggle.press()
    log.info(`Hotkey: ${command.type} recording`)
    sendToWorker(command)
    if (command.type === 'start') {
      this.sourceNow = 'hotkey'
      // The worker first, so it has a VAD ready when the first frame arrives.
      this.toRecorder(Channels.recorderStart, {
        recordingId: command.recordingId,
        deviceId: getDeviceId()
      })
      overlay.recordingStarted()
      escape.hold(() => {
        this.cancel()
      })
    } else {
      this.endCancelled(command.recordingId)
    }
  }

  get source(): VoiceSource {
    return this.sourceNow
  }

  /**
   * A whole clip from the phone (S12.2): the same checks as a hotkey press, then the same worker
   * events, transcript cleanup, preview and send gate. Only when nothing else is under way; S12.3
   * answers the phone with "busy". Returns whether the clip was taken.
   */
  phoneClip(clipId: string, samples: Float32Array): PhoneClipResult {
    const { toggle, sendToWorker, overlay, escape, workerRunning } = this.options
    if (arbitrate('phone', this.activity()) === 'busy') {
      log.info('Phone: busy, clip refused')
      return { taken: false, code: 'BUSY' }
    }
    if (!workerRunning()) {
      log.warn('Phone: no speech worker to transcribe with')
      overlay.failed('WORKER_CRASHED')
      return { taken: false, code: 'WORKER_CRASHED' }
    }
    const block = this.options.voiceBlock()
    if (block !== null) {
      log.warn(`Phone: voice is off, ${block}`)
      overlay.failed(block)
      return { taken: false, code: block }
    }
    const command = toggle.press()
    if (command.type !== 'start') return { taken: false, code: 'BUSY' }
    this.sourceNow = 'phone'
    this.phoneClipId = clipId
    log.info(`Phone: clip of ${String(Math.round(samples.length / 16))} ms`)
    overlay.recordingStarted()
    escape.hold(() => {
      this.cancel()
    })
    sendToWorker({ type: 'clip', recordingId: command.recordingId, samples })
    return { taken: true }
  }

  /** The phone's own cancel, for the clip it names only (S12.4). */
  cancelPhone(clipId: string): void {
    if (this.phoneClipId === clipId) this.cancel()
  }

  /** Esc, or the worker restarting: like pressing the hotkey again, but only ever cancels. */
  cancel(): void {
    if (this.preview.active) {
      this.preview.cancel()
      return
    }
    if (this.options.toggle.phase === 'idle') return
    const command = this.options.toggle.press()
    log.info(`Cancelled a ${this.sourceNow} recording`)
    this.options.sendToWorker(command)
    this.endCancelled(command.recordingId)
    this.phoneResult('cancelled')
  }

  private activity(): Parameters<typeof arbitrate>[1] {
    return {
      phase: this.options.toggle.phase,
      source: this.sourceNow,
      previewActive: this.preview.active,
      holding: this.options.delivery.holding
    }
  }

  private endCancelled(recordingId: string): void {
    this.clearTimer()
    this.stopMic(recordingId)
    this.options.overlay.cancelled()
    this.options.escape.release()
  }

  /** The worker died, so nothing it was doing will ever report back. */
  workerLost(): void {
    this.abandon('WORKER_ERROR')
  }

  /** The mic closes as soon as the speech ends, not when the transcript arrives. */
  onWorkerEvent(event: WorkerEvent): void {
    // A failure the worker can't tie to a recording, such as a frame it couldn't read, would leave
    // the current one waiting for audio that never gets through.
    if (event.type === 'error' && event.recordingId === undefined) {
      this.abandon(event.code)
      return
    }
    const recordingId = 'recordingId' in event ? event.recordingId : undefined
    if (!this.options.toggle.onWorkerEvent(event) || recordingId === undefined) return
    const { overlay } = this.options
    if (event.type === 'level') overlay.level(event.rms)
    if (event.type === 'speechStart') log.info('Speech started')
    if (event.type === 'speechEnd') {
      log.info(`Speech ended after ${String(event.durationMs)} ms`)
      overlay.speechEnded()
      this.startTimer(event.durationMs)
    }
    if (event.type === 'transcript') {
      this.clearTimer()
      log.debug(`Transcribed ${String(this.clipMs)} ms of speech in ${String(event.decodeMs)} ms`)
      logTranscript(log, event.text)
      this.showPreview(event.text)
    }
    if (event.type === 'error') {
      this.clearTimer()
      overlay.failed(event.code)
      this.options.escape.release()
      this.phoneFailed(event.code)
    }
    if (event.type === 'speechEnd' || event.type === 'error') this.stopMic(recordingId)
  }

  /** Esc stays held through a preview, since it is what cancels one. */
  private showPreview(raw: string): void {
    const { overlay, escape, minWords, previewSettings } = this.options
    const text = clean(raw, minWords)
    if (text === null) {
      log.info('TRANSCRIPT_DROPPED: nothing usable in the transcript')
      overlay.failed('TRANSCRIPT_DROPPED')
      escape.release()
      this.phoneFailed('TRANSCRIPT_DROPPED')
      return
    }
    const divert = this.options.divert?.() ?? null
    if (divert !== null) {
      overlay.finished()
      escape.release()
      // The wizard's microphone test took it, so nothing reaches Claude.
      this.phoneResult('cancelled')
      divert(text)
      return
    }
    const clipId = this.phoneClipId
    const started = this.preview.start(text, previewSettings())
    if (started.kind === 'showing') {
      overlay.preview(text, started.countdownMs)
      if (clipId !== undefined) this.options.phone?.preview(clipId, text, started.countdownMs)
    }
  }

  /** Kills the worker if it never answers, since a stuck decode can't be cancelled (§5.3). */
  private startTimer(clipMs: number): void {
    this.clipMs = clipMs
    this.clearTimer()
    const timeoutMs = transcribeTimeoutMs(clipMs)
    this.transcribeTimer = setTimeout(() => {
      log.error(`TRANSCRIBE_TIMEOUT: no transcript after ${String(timeoutMs)} ms`)
      this.abandon('TRANSCRIBE_TIMEOUT')
      this.options.restartWorker()
    }, timeoutMs)
  }

  private clearTimer(): void {
    clearTimeout(this.transcribeTimer)
    this.transcribeTimer = undefined
  }

  /** Ends the current recording, if there is one, without the worker's help. */
  private abandon(code: MessageCode): void {
    const recordingId = this.options.toggle.abandon()
    if (recordingId === undefined) return
    this.clearTimer()
    this.stopMic(recordingId)
    this.options.overlay.failed(code)
    this.options.escape.release()
    this.phoneFailed(code)
  }

  /** Ends the phone clip under way with this outcome, if there is one. */
  private phoneResult(outcome: 'sent' | 'queued' | 'blocked' | 'cancelled', reason?: string): void {
    const clipId = this.phoneClipId
    if (clipId === undefined) return
    this.phoneClipId = undefined
    this.options.phone?.result(clipId, outcome, reason)
  }

  private phoneFailed(code: string): void {
    const clipId = this.phoneClipId
    if (clipId === undefined) return
    this.phoneClipId = undefined
    this.options.phone?.failed(clipId, code)
  }

  private onRecorderError(recordingId: string, code: MessageCode): void {
    log.warn(`Recorder error: ${code}`)
    const { toggle, sendToWorker } = this.options
    // It's still current only if nothing else ended it, in which case it needs ending now.
    if (toggle.onWorkerEvent({ type: 'error', recordingId })) {
      sendToWorker({ type: 'cancel', recordingId })
      this.options.overlay.failed(code)
      this.options.escape.release()
    }
  }

  /** A phone clip never opened the microphone. */
  private stopMic(recordingId: string): void {
    if (this.sourceNow === 'phone') return
    this.toRecorder(Channels.recorderStop, { recordingId })
  }

  private toRecorder(channel: string, payload: unknown): void {
    const { recorder } = this.options
    if (!recorder.isDestroyed()) recorder.send(channel, payload)
  }
}
