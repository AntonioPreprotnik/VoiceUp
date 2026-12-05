import type { RecordingPhase } from './recordingToggle'

// One voice command at a time, across the hotkey and the phone (S12.3, TECH_SPEC §9.1). Pure: the
// recording controller asks before acting on either.

/** Where a recording came from: the hotkey and its microphone, or a phone clip (S12.2). */
export type VoiceSource = 'hotkey' | 'phone'

export interface VoiceActivity {
  readonly phase: RecordingPhase
  /** The source of the recording under way; meaningless while the phase is idle. */
  readonly source: VoiceSource
  readonly previewActive: boolean
  /** A blocked transcript waits for a retry. */
  readonly holding: boolean
}

export type Arbitration = 'proceed' | 'busy'

export function arbitrate(request: VoiceSource, activity: VoiceActivity): Arbitration {
  if (request === 'phone') {
    const idle = activity.phase === 'idle' && !activity.previewActive && !activity.holding
    return idle ? 'proceed' : 'busy'
  }
  // The hotkey keeps its own meanings: stop its own recording, send a preview now, retry a held
  // transcript. It just can't cut off a phone command on its way through the worker.
  return activity.phase !== 'idle' && activity.source === 'phone' ? 'busy' : 'proceed'
}
