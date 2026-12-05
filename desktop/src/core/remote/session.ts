import type { PeerState } from '../../shared/remote'

// What the PC does with the phone's connection (S10.2). Pure: main runs the effects it returns.
//
// The phone asks with session:request; the PC creates the peer and sends the offer. A connection
// that drops gets an ICE restart; if it isn't back within RECOVER_MS, the peer is closed and the
// phone has to ask again (its app retries by itself).

export const RECOVER_MS = 10_000

export type Phase = 'idle' | 'negotiating' | 'connected' | 'recovering'

export interface SessionState {
  readonly phase: Phase
  readonly sessionId: string | null
  /** Bumped on every phase change, so a timer from an earlier phase is ignored. */
  readonly epoch: number
}

export type SessionEvent =
  | { readonly type: 'request'; readonly sessionId: string }
  | { readonly type: 'peer'; readonly sessionId: string; readonly state: PeerState }
  | { readonly type: 'timeout'; readonly epoch: number }
  | { readonly type: 'signalingLost' }
  /** The phone broke the data-channel protocol (S12.2): close it, and it has to ask again. */
  | { readonly type: 'reject'; readonly sessionId: string }

export type Effect =
  | { readonly type: 'startPeer'; readonly sessionId: string }
  | { readonly type: 'restartIce'; readonly sessionId: string }
  | { readonly type: 'closePeer'; readonly sessionId: string }
  | { readonly type: 'timer'; readonly epoch: number; readonly ms: number }

export const initialSession: SessionState = { phase: 'idle', sessionId: null, epoch: 0 }

interface Step {
  readonly state: SessionState
  readonly effects: readonly Effect[]
}

function to(state: SessionState, phase: Phase, sessionId: string | null): SessionState {
  return { phase, sessionId, epoch: state.epoch + 1 }
}

export function stepSession(state: SessionState, event: SessionEvent): Step {
  switch (event.type) {
    case 'request': {
      // A new request replaces whatever was there: the phone restarted or lost the old session.
      const close: Effect[] =
        state.sessionId !== null && state.sessionId !== event.sessionId
          ? [{ type: 'closePeer', sessionId: state.sessionId }]
          : []
      if (state.sessionId === event.sessionId && state.phase !== 'idle') {
        return { state, effects: [] }
      }
      const next = to(state, 'negotiating', event.sessionId)
      return {
        state: next,
        effects: [
          ...close,
          { type: 'startPeer', sessionId: event.sessionId },
          { type: 'timer', epoch: next.epoch, ms: RECOVER_MS }
        ]
      }
    }
    case 'peer': {
      // Reports from a peer that was already replaced don't count.
      if (event.sessionId !== state.sessionId) return { state, effects: [] }
      const sessionId = event.sessionId
      if (event.state === 'connected') {
        return state.phase === 'connected'
          ? { state, effects: [] }
          : { state: to(state, 'connected', sessionId), effects: [] }
      }
      if (event.state === 'disconnected' || event.state === 'failed') {
        if (state.phase === 'recovering') return { state, effects: [] }
        if (state.phase === 'negotiating' && event.state === 'disconnected') {
          return { state, effects: [] }
        }
        const next = to(state, 'recovering', sessionId)
        return {
          state: next,
          effects: [
            { type: 'restartIce', sessionId },
            { type: 'timer', epoch: next.epoch, ms: RECOVER_MS }
          ]
        }
      }
      if (event.state === 'closed') {
        return { state: to(state, 'idle', null), effects: [] }
      }
      return { state, effects: [] }
    }
    case 'timeout': {
      if (event.epoch !== state.epoch || state.sessionId === null) return { state, effects: [] }
      if (state.phase !== 'negotiating' && state.phase !== 'recovering') {
        return { state, effects: [] }
      }
      return {
        state: to(state, 'idle', null),
        effects: [{ type: 'closePeer', sessionId: state.sessionId }]
      }
    }
    case 'reject': {
      if (event.sessionId !== state.sessionId) return { state, effects: [] }
      return {
        state: to(state, 'idle', null),
        effects: [{ type: 'closePeer', sessionId: event.sessionId }]
      }
    }
    case 'signalingLost': {
      // A connected peer doesn't need the server; one still negotiating can't finish without it.
      if (state.phase !== 'negotiating' || state.sessionId === null) return { state, effects: [] }
      return {
        state: to(state, 'idle', null),
        effects: [{ type: 'closePeer', sessionId: state.sessionId }]
      }
    }
  }
}
