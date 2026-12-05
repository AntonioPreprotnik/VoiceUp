import { beforeEach, describe, expect, it, vi } from 'vitest'
import { globalShortcut, powerMonitor, resetFakes } from '../../../test/fakes/electron'
import fakeLog from '../../../test/fakes/electronLog'
import { defaultSettings } from '../../core/settingsMigrate'
import { SettingsStore } from '../settings/settingsStore'
import { installScreenPause } from './screenPauseControl'

vi.mock('electron', () => import('../../../test/fakes/electron'))
vi.mock('electron-log/main', () => import('../../../test/fakes/electronLog'))

const HOTKEY = 'Control+Shift+F12'
let store: SettingsStore
let changes: boolean[]

function install(enabled = true): ReturnType<typeof installScreenPause> {
  const settings = defaultSettings()
  store = new SettingsStore(
    { ...settings, remote: { ...settings.remote, enabled } },
    () => undefined
  )
  changes = []
  return installScreenPause({ store, onChange: (paused) => changes.push(paused) })
}

function setEnabled(enabled: boolean): void {
  store.update((current) => ({ ...current, remote: { ...current.remote, enabled } }))
}

beforeEach(resetFakes)

describe('installScreenPause', () => {
  it('holds the pause hotkey only while the phone connection is on', () => {
    const control = install(false)
    expect(globalShortcut.registered.has(HOTKEY)).toBe(false)
    setEnabled(true)
    expect(globalShortcut.registered.has(HOTKEY)).toBe(true)
    expect(control.view()).toEqual({ hotkey: HOTKEY, held: true, paused: false })
    setEnabled(false)
    expect(globalShortcut.registered.has(HOTKEY)).toBe(false)
  })

  it('pauses and resumes with the hotkey', () => {
    const control = install()
    globalShortcut.press(HOTKEY)
    expect(control.isPaused()).toBe(true)
    globalShortcut.press(HOTKEY)
    expect(control.isPaused()).toBe(false)
    expect(changes).toEqual([true, false])
    expect(fakeLog.messages('info').map(([text]) => text)).toContain(
      'Phone connection: screen paused (hotkey)'
    )
  })

  it('pauses while Windows is locked', () => {
    const control = install()
    powerMonitor.emit('lock-screen')
    expect(control.isPaused()).toBe(true)
    powerMonitor.emit('unlock-screen')
    expect(control.isPaused()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('stays paused after an unlock when the user paused it', () => {
    const control = install()
    control.set(true)
    powerMonitor.emit('lock-screen')
    powerMonitor.emit('unlock-screen')
    expect(control.isPaused()).toBe(true)
    expect(changes).toEqual([true])
  })

  it('forgets the pause when the phone connection is turned off', () => {
    const control = install()
    control.set(true)
    setEnabled(false)
    expect(control.isPaused()).toBe(false)
    expect(changes).toEqual([true, false])
  })

  it('says when another app holds the hotkey, and still pauses on lock', () => {
    globalShortcut.takenByAnotherApp = HOTKEY
    const control = install()
    expect(control.view().held).toBe(false)
    expect(fakeLog.messages('warn').join('\n')).toContain('HOTKEY_TAKEN')
    powerMonitor.emit('lock-screen')
    expect(control.isPaused()).toBe(true)
  })
})
