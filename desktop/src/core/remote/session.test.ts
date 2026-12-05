import { describe, expect, it } from 'vitest'
import type { PeerState } from '../../shared/remote'
import {
  initialSession,
  RECOVER_MS,
  stepSession,
  type SessionEvent,
  type SessionState
} from './session'

const A = 'session-a'
const B = 'session-b'

function run(events: readonly SessionEvent[], from: SessionState = initialSession) {
  let state = from
  const effects = []
  for (const event of events) {
    const step = stepSession(state, event)
    state = step.state
    effects.push(...step.effects)
  }
  return { state, effects }
}

const peer = (state: PeerState, sessionId = A): SessionEvent => ({ type: 'peer', sessionId, state })

describe('stepSession', () => {
  it('starts a peer and a timer on a request', () => {
    const { state, effects } = run([{ type: 'request', sessionId: A }])
    expect(state).toMatchObject({ phase: 'negotiating', sessionId: A })
    expect(effects).toEqual([
      { type: 'startPeer', sessionId: A },
      { type: 'timer', epoch: state.epoch, ms: RECOVER_MS }
    ])
  })

  it('ignores a repeated request for the same session', () => {
    const { effects } = run([
      { type: 'request', sessionId: A },
      { type: 'request', sessionId: A }
    ])
    expect(effects.filter((e) => e.type === 'startPeer')).toHaveLength(1)
  })

  it('replaces the old peer on a new session', () => {
    const { state, effects } = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      { type: 'request', sessionId: B }
    ])
    expect(state).toMatchObject({ phase: 'negotiating', sessionId: B })
    expect(effects).toContainEqual({ type: 'closePeer', sessionId: A })
    expect(effects).toContainEqual({ type: 'startPeer', sessionId: B })
  })

  it('becomes connected, and ignores the timer from negotiating', () => {
    const start = run([{ type: 'request', sessionId: A }])
    const timerEpoch = start.state.epoch
    const { state, effects } = run(
      [peer('connected'), { type: 'timeout', epoch: timerEpoch }],
      start.state
    )
    expect(state.phase).toBe('connected')
    expect(effects).toEqual([])
  })

  it('gives up when negotiating takes longer than the timer', () => {
    const start = run([{ type: 'request', sessionId: A }])
    const { state, effects } = run([{ type: 'timeout', epoch: start.state.epoch }], start.state)
    expect(state).toMatchObject({ phase: 'idle', sessionId: null })
    expect(effects).toEqual([{ type: 'closePeer', sessionId: A }])
  })

  it('restarts ICE when a connection drops, once', () => {
    const { state, effects } = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      peer('disconnected'),
      peer('failed')
    ])
    expect(state.phase).toBe('recovering')
    expect(effects.filter((e) => e.type === 'restartIce')).toEqual([
      { type: 'restartIce', sessionId: A }
    ])
  })

  it('recovers when the connection comes back before the timer', () => {
    const { state } = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      peer('disconnected'),
      peer('connected')
    ])
    expect(state.phase).toBe('connected')
  })

  it('closes the peer when recovery takes longer than the timer', () => {
    const dropped = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      peer('disconnected')
    ])
    const { state, effects } = run([{ type: 'timeout', epoch: dropped.state.epoch }], dropped.state)
    expect(state.phase).toBe('idle')
    expect(effects).toEqual([{ type: 'closePeer', sessionId: A }])
  })

  it('waits out a disconnect while still negotiating, but restarts on a failure', () => {
    const waiting = run([{ type: 'request', sessionId: A }, peer('disconnected')])
    expect(waiting.state.phase).toBe('negotiating')
    const failed = run([peer('failed')], waiting.state)
    expect(failed.state.phase).toBe('recovering')
    expect(failed.effects[0]).toEqual({ type: 'restartIce', sessionId: A })
  })

  it('ignores reports from a replaced peer', () => {
    const { state } = run([
      { type: 'request', sessionId: A },
      { type: 'request', sessionId: B },
      peer('failed', A)
    ])
    expect(state).toMatchObject({ phase: 'negotiating', sessionId: B })
  })

  it('goes idle when the peer closes', () => {
    const { state } = run([{ type: 'request', sessionId: A }, peer('connected'), peer('closed')])
    expect(state).toMatchObject({ phase: 'idle', sessionId: null })
  })

  it('keeps a connected peer when signaling drops, but drops one still negotiating', () => {
    const connected = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      { type: 'signalingLost' }
    ])
    expect(connected.state.phase).toBe('connected')
    const negotiating = run([{ type: 'request', sessionId: A }, { type: 'signalingLost' }])
    expect(negotiating.state.phase).toBe('idle')
    expect(negotiating.effects).toContainEqual({ type: 'closePeer', sessionId: A })
  })

  it('closes a peer whose phone broke the protocol, but only the current one', () => {
    const rejected = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      { type: 'reject', sessionId: A }
    ])
    expect(rejected.state).toMatchObject({ phase: 'idle', sessionId: null })
    expect(rejected.effects).toContainEqual({ type: 'closePeer', sessionId: A })
    const stale = run([
      { type: 'request', sessionId: A },
      peer('connected'),
      { type: 'reject', sessionId: B }
    ])
    expect(stale.state.phase).toBe('connected')
    expect(stale.effects.some((e) => e.type === 'closePeer')).toBe(false)
  })

  it('ignores a timeout with nothing running, and new or connecting reports', () => {
    expect(run([{ type: 'timeout', epoch: 0 }]).effects).toEqual([])
    const { state, effects } = run([
      { type: 'request', sessionId: A },
      peer('new'),
      peer('connecting')
    ])
    expect(state.phase).toBe('negotiating')
    expect(effects.filter((e) => e.type !== 'startPeer' && e.type !== 'timer')).toEqual([])
  })
})
