import { describe, expect, it } from 'vitest'
import {
  isPaused,
  screenSharing,
  stepPause,
  type PauseEvent,
  type ScreenPause
} from './screenPause'

const run = (...events: PauseEvent[]): ScreenPause => events.reduce(stepPause, screenSharing)

describe('stepPause', () => {
  it('shares the screen at first', () => {
    expect(isPaused(screenSharing)).toBe(false)
  })

  it('pauses and resumes with the hotkey', () => {
    expect(isPaused(run({ type: 'toggle' }))).toBe(true)
    expect(isPaused(run({ type: 'toggle' }, { type: 'toggle' }))).toBe(false)
  })

  it('pauses while Windows is locked and resumes on unlock', () => {
    expect(isPaused(run({ type: 'lock' }))).toBe(true)
    expect(isPaused(run({ type: 'lock' }, { type: 'unlock' }))).toBe(false)
  })

  it('keeps the user’s own pause after an unlock', () => {
    const state = run({ type: 'toggle' }, { type: 'lock' }, { type: 'unlock' })
    expect(isPaused(state)).toBe(true)
    expect(state).toEqual({ manual: true, locked: false })
  })

  it('stays paused when the hotkey is pressed while locked', () => {
    const state = run({ type: 'lock' }, { type: 'toggle' })
    expect(state).toEqual({ manual: true, locked: true })
    expect(isPaused(stepPause(state, { type: 'unlock' }))).toBe(true)
  })

  it('sets the pause from the tray', () => {
    expect(run({ type: 'set', paused: true })).toEqual({ manual: true, locked: false })
    expect(run({ type: 'toggle' }, { type: 'set', paused: false })).toEqual(screenSharing)
  })

  it('forgets the user’s pause when the connection is turned off, but not the lock', () => {
    expect(run({ type: 'toggle' }, { type: 'reset' })).toEqual(screenSharing)
    expect(run({ type: 'lock' }, { type: 'reset' })).toEqual({ manual: false, locked: true })
  })
})
