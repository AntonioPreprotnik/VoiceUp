import { powerMonitor } from 'electron'
import {
  isPaused,
  screenSharing,
  stepPause,
  type PauseEvent,
  type ScreenPause
} from '../../core/remote/screenPause'
import type { RemotePause } from '../../shared/ipcChannels'
import { registerHotkey, unregisterHotkey } from '../hotkey'
import { log } from '../log'
import type { SettingsStore } from '../settings/settingsStore'

export interface ScreenPauseControl {
  /** The tray's tick. */
  set(paused: boolean): void
  isPaused(): boolean
  view(): RemotePause
}

/**
 * The privacy controls (S10.4): a hotkey that pauses the screen going to the phone, and a pause
 * while Windows is locked. Held only while the phone connection is on. [onChange] gets every
 * change of the paused flag.
 */
export function installScreenPause(options: {
  readonly store: SettingsStore
  readonly onChange: (paused: boolean) => void
}): ScreenPauseControl {
  const { store, onChange } = options
  let state: ScreenPause = screenSharing
  let held: string | null = null

  const dispatch = (event: PauseEvent, why: string): void => {
    const was = isPaused(state)
    state = stepPause(state, event)
    const now = isPaused(state)
    if (now === was) return
    log.info(`Phone connection: screen ${now ? 'paused' : 'shared again'} (${why})`)
    onChange(now)
  }

  const release = (): void => {
    if (held !== null) unregisterHotkey(held)
    held = null
  }

  const apply = (): void => {
    const { enabled, pauseHotkey } = store.current.remote
    if (enabled && held === pauseHotkey) return
    release()
    if (!enabled) {
      dispatch({ type: 'reset' }, 'phone connection off')
      return
    }
    if (
      registerHotkey(pauseHotkey, () => {
        dispatch({ type: 'toggle' }, 'hotkey')
      })
    ) {
      held = pauseHotkey
    } else {
      log.warn('HOTKEY_TAKEN: the screen pause hotkey is in use by another app')
    }
  }

  powerMonitor.on('lock-screen', () => {
    dispatch({ type: 'lock' }, 'Windows locked')
  })
  powerMonitor.on('unlock-screen', () => {
    dispatch({ type: 'unlock' }, 'Windows unlocked')
  })
  store.subscribe(() => {
    apply()
  })
  apply()

  return {
    set: (paused) => {
      dispatch({ type: 'set', paused }, 'tray')
    },
    isPaused: () => isPaused(state),
    view: () => ({
      hotkey: store.current.remote.pauseHotkey,
      held: held !== null,
      paused: isPaused(state)
    })
  }
}
