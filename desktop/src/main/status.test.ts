import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { BrowserWindow, Notification, resetFakes, Tray } from '../../test/fakes/electron'
import { statusView } from '../core/state/status'
import { Channels } from '../shared/ipcChannels'
import { ClaudeStatus } from './status'

vi.mock('electron', () => import('../../test/fakes/electron'))
vi.mock('electron-log/main', () => import('../../test/fakes/electronLog'))

let window: BrowserWindow
let reArm: Mock
let showWindow: Mock
let quit: Mock
let pauseListening: Mock
let restartToUpdate: Mock
let pauseScreen: Mock

function create(notifications = true): ClaudeStatus {
  return new ClaudeStatus({
    window: window as unknown as Electron.BrowserWindow,
    notifications,
    reArm,
    showWindow,
    quit,
    pauseListening,
    restartToUpdate,
    pauseScreen,
    openSettings: () => undefined
  })
}

function tray(): Tray {
  const created = Tray.instances.at(-1)
  if (created === undefined) throw new Error('No tray')
  return created
}

interface MenuItem {
  label?: string
  enabled?: boolean
  checked?: boolean
  click?: (item?: { checked: boolean }) => void
}

function menuItem(label: string): MenuItem {
  const item = (tray().menu as MenuItem[]).find((entry) => entry.label === label)
  if (item === undefined) throw new Error(`No menu item ${label}`)
  return item
}

beforeEach(() => {
  resetFakes()
  window = new BrowserWindow({})
  reArm = vi.fn()
  showWindow = vi.fn()
  quit = vi.fn()
  pauseListening = vi.fn()
  restartToUpdate = vi.fn()
  pauseScreen = vi.fn()
})

describe('showing a state', () => {
  it('tells the terminal window', () => {
    const view = statusView('idle', null)
    create().show(view)
    expect(window.webContents.sent).toEqual([[Channels.stateChanged, view]])
  })

  it('mirrors it in the tray: its color and its label', () => {
    const status = create()
    status.show(statusView('idle', null))
    const ready = tray().image
    expect(tray().tooltip).toBe('VoiceUp: Ready')
    status.show(statusView('busy', null))
    expect(tray().tooltip).toBe('VoiceUp: Working')
    expect(tray().image).not.toEqual(ready)
  })

  it('remembers the latest, for a page that loads later', () => {
    const status = create()
    expect(status.current).toBeUndefined()
    const view = statusView('busy', null)
    status.show(view)
    expect(status.current).toEqual(view)
  })

  it('sends nothing when nothing changed', () => {
    const status = create()
    status.show(statusView('idle', null))
    status.show(statusView('idle', null))
    expect(window.webContents.sent).toHaveLength(1)
  })

  it('survives the window being gone', () => {
    const status = create()
    window.destroyed = true
    expect(() => {
      status.show(statusView('idle', null))
    }).not.toThrow()
  })
})

describe('the queue', () => {
  const queue = [{ id: '1', preview: 'run the tests' }]

  it('tells the terminal window when only the queue changed', () => {
    const status = create()
    status.show(statusView('busy', null))
    status.show(statusView('busy', null, queue))
    expect(window.webContents.sent.at(-1)).toEqual([
      Channels.stateChanged,
      statusView('busy', null, queue)
    ])
    expect(window.webContents.sent).toHaveLength(2)
  })

  it('counts it in the tray, without its text', () => {
    const status = create()
    status.show(statusView('busy', null, queue))
    expect(tray().tooltip).toBe('VoiceUp: Working (1 queued)')
  })
})

describe('the tray menu', () => {
  it('offers re-arm only while unknown', () => {
    const status = create()
    status.show(statusView('idle', null))
    expect(menuItem('Re-arm voice').enabled).toBe(false)
    status.show(statusView('unknown', null))
    expect(menuItem('Re-arm voice').enabled).toBe(true)
    menuItem('Re-arm voice').click?.()
    expect(reArm).toHaveBeenCalledOnce()
  })

  it('shows the window and quits', () => {
    create().show(statusView('idle', null))
    menuItem('Show VoiceUp').click?.()
    expect(showWindow).toHaveBeenCalledOnce()
    menuItem('Quit').click?.()
    expect(quit).toHaveBeenCalledOnce()
  })

  it('pauses and resumes listening, with the tick and tooltip saying so', () => {
    const status = create()
    status.show(statusView('idle', null))
    expect(menuItem('Pause listening').checked).toBe(false)
    // Electron flips a checkbox before its click arrives.
    menuItem('Pause listening').click?.({ checked: true })
    expect(pauseListening).toHaveBeenCalledWith(true)
    status.setListeningPaused(true)
    expect(menuItem('Pause listening').checked).toBe(true)
    expect(tray().tooltip).toBe('VoiceUp: Ready, listening paused')
    expect((tray().menu as MenuItem[])[0]?.label).toBe('Ready (listening paused)')
    status.setListeningPaused(false)
    expect(tray().tooltip).toBe('VoiceUp: Ready')
  })

  it('offers the screen pause only while the phone connection is on (S10.4)', () => {
    const status = create()
    status.show(statusView('idle', null))
    expect(() => menuItem('Pause screen on phone')).toThrow()
    status.setScreenShare('shared')
    expect(menuItem('Pause screen on phone').checked).toBe(false)
    menuItem('Pause screen on phone').click?.({ checked: true })
    expect(pauseScreen).toHaveBeenCalledWith(true)
    status.setScreenShare('paused')
    expect(menuItem('Pause screen on phone').checked).toBe(true)
    expect(tray().tooltip).toBe('VoiceUp: Ready, screen paused')
  })

  it('offers Show, Pause listening, Settings and Quit', () => {
    create().show(statusView('idle', null))
    const labels = (tray().menu as MenuItem[]).map((item) => item.label).filter(Boolean)
    expect(labels).toEqual([
      'Ready',
      'Show VoiceUp',
      'Pause listening',
      'Re-arm voice',
      'Settings...',
      'Quit'
    ])
  })

  it('says once that it is still running, unless notifications are off', () => {
    create().stillRunning()
    expect(Notification.shown.at(-1)?.options).toMatchObject({ title: 'VoiceUp is still running' })
    const before = Notification.shown.length
    create(false).stillRunning()
    expect(Notification.shown).toHaveLength(before)
  })

  it('shows the window on a click on the icon', () => {
    create()
    tray().emit('click')
    expect(showWindow).toHaveBeenCalledOnce()
  })

  it('offers Restart to update only once an update has downloaded, and says so once', () => {
    const status = create()
    status.show(statusView('idle', null))
    const labels = (): (string | undefined)[] =>
      (tray().menu as MenuItem[]).map((item) => item.label)
    expect(labels().some((label) => label?.startsWith('Restart to update') === true)).toBe(false)
    status.updateReady('1.0.1')
    expect(Notification.shown.at(-1)?.options).toMatchObject({ title: 'VoiceUp 1.0.1 is ready' })
    menuItem('Restart to update to 1.0.1').click?.()
    expect(restartToUpdate).toHaveBeenCalledOnce()
    // Quit stays last, below it.
    expect(labels().at(-1)).toBe('Quit')
  })

  it('is removed on destroy, so no ghost icon stays behind', () => {
    create().destroy()
    expect(tray().destroyed).toBe(true)
  })
})

describe('notifications', () => {
  it('appears when Claude finishes and the window is not focused', () => {
    window.focused = false
    create().notify('busy', 'idle')
    expect(Notification.shown.map(({ options }) => options.title)).toEqual(['Claude finished'])
  })

  it('appears when Claude needs permission', () => {
    window.focused = false
    create().notify('idle', 'awaitingPermission')
    expect(Notification.shown.map(({ options }) => options.title)).toEqual([
      'Claude needs your permission'
    ])
  })

  it('stays quiet while the user is looking at the window', () => {
    window.focused = true
    create().notify('busy', 'idle')
    expect(Notification.shown).toEqual([])
  })

  it('stays quiet when turned off', () => {
    window.focused = false
    create(false).notify('busy', 'idle')
    expect(Notification.shown).toEqual([])
  })

  it('stays quiet for a change nobody needs to hear about', () => {
    window.focused = false
    create().notify('idle', 'busy')
    expect(Notification.shown).toEqual([])
  })

  it('stays quiet where Windows has none', () => {
    window.focused = false
    Notification.supported = false
    create().notify('busy', 'idle')
    expect(Notification.shown).toEqual([])
  })

  it('opens the window on a click', () => {
    window.focused = false
    create().notify('busy', 'idle')
    Notification.shown.at(0)?.emit('click')
    expect(showWindow).toHaveBeenCalledOnce()
  })
})
