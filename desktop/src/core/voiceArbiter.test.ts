import { describe, expect, it } from 'vitest'
import type { RecordingPhase } from './recordingToggle'
import { arbitrate, type VoiceActivity, type VoiceSource } from './voiceArbiter'

const activity = (
  phase: RecordingPhase,
  source: VoiceSource = 'hotkey',
  extra: Partial<VoiceActivity> = {}
): VoiceActivity => ({ phase, source, previewActive: false, holding: false, ...extra })

describe('arbitrate', () => {
  it('lets either through when nothing is under way', () => {
    expect(arbitrate('hotkey', activity('idle'))).toBe('proceed')
    expect(arbitrate('phone', activity('idle'))).toBe('proceed')
  })

  it.each<[string, VoiceActivity]>([
    ['a hotkey recording', activity('recording')],
    ['a hotkey transcription', activity('transcribing')],
    ['a phone transcription', activity('transcribing', 'phone')],
    ['a preview', activity('idle', 'hotkey', { previewActive: true })],
    ['a transcript held for a retry', activity('idle', 'hotkey', { holding: true })]
  ])('answers the phone busy during %s', (_name, now) => {
    expect(arbitrate('phone', now)).toBe('busy')
  })

  it('answers the hotkey busy while a phone clip is on its way through', () => {
    expect(arbitrate('hotkey', activity('recording', 'phone'))).toBe('busy')
    expect(arbitrate('hotkey', activity('transcribing', 'phone'))).toBe('busy')
  })

  it.each<[string, VoiceActivity]>([
    ['its own recording, to stop it', activity('recording')],
    ['its own transcription, to cancel it', activity('transcribing')],
    ['a phone preview, to send it now', activity('idle', 'phone', { previewActive: true })],
    ['a held transcript, to retry it', activity('idle', 'phone', { holding: true })]
  ])('lets the hotkey act on %s', (_name, now) => {
    expect(arbitrate('hotkey', now)).toBe('proceed')
  })
})
