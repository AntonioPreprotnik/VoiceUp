// Whether the screen goes to the phone (S10.4). Two reasons to pause, kept apart so unlocking
// Windows never undoes a pause the user chose.

export interface ScreenPause {
  /** Paused with the hotkey or the tray. */
  readonly manual: boolean
  /** Windows is locked. */
  readonly locked: boolean
}

export type PauseEvent =
  | { readonly type: 'toggle' }
  | { readonly type: 'set'; readonly paused: boolean }
  | { readonly type: 'lock' }
  | { readonly type: 'unlock' }
  /** The phone connection was turned off: nothing to pause. Locked stays, as Windows says. */
  | { readonly type: 'reset' }

export const screenSharing: ScreenPause = { manual: false, locked: false }

export function stepPause(state: ScreenPause, event: PauseEvent): ScreenPause {
  switch (event.type) {
    case 'toggle':
      // Only the user's own pause: a press while locked can't resume before the unlock.
      return { ...state, manual: !state.manual }
    case 'set':
      return { ...state, manual: event.paused }
    case 'lock':
      return { ...state, locked: true }
    case 'unlock':
      return { ...state, locked: false }
    case 'reset':
      return { ...state, manual: false }
  }
}

export function isPaused(state: ScreenPause): boolean {
  return state.manual || state.locked
}
