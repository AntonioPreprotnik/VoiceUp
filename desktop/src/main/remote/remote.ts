import { createHash, randomBytes } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { clipboard, type BrowserWindow } from 'electron'
import { phoneServerUrl } from '../../core/remote/address'
import { ClipIntake, pcmToFloat } from '../../core/remote/clipIntake'
import { encodeForPhone, type Outgoing } from '../../core/remote/outgoing'
import {
  initialSession,
  stepSession,
  type Effect,
  type SessionEvent,
  type SessionState
} from '../../core/remote/session'
import { RemoteChannelIn, RemoteReport, RemoteSignalOut } from '../../shared/ipc'
import {
  Channels,
  type RemoteCommand,
  type RemotePause,
  type RemoteView
} from '../../shared/ipcChannels'
import type { RemoteClaudeState, Signal } from '../../shared/remote'
import type { z } from 'zod'
import type { Settings } from '../../shared/settings'
import { on } from '../ipc/terminal'
import { log } from '../log'
import type { SettingsStore } from '../settings/settingsStore'
import { createWindow, loadRenderer } from '../windows/factory'
import { Signaling, type SignalingStatus } from './signaling'

export interface RemoteOptions {
  readonly store: SettingsStore
  /** Something the settings screen shows changed. */
  readonly onChange: () => void
  /**
   * A whole, checked voice clip from the phone, as samples for the speech worker (S12.2). Returns
   * null if it was taken, or the code the phone is told, such as BUSY (S12.3).
   */
  readonly onClip: (clipId: string, samples: Float32Array) => string | null
  /** The phone cancelled a clip it already sent (S12.4). */
  readonly onCancel: (clipId: string) => void
  /** Whether a new connection starts with the screen paused (S10.4). */
  readonly screenPaused: () => boolean
  /** For the settings screen. */
  readonly pause: () => RemotePause
  /** Claude's state and queue length, as the phone sees them (S12.4). */
  readonly claudeState: () => {
    readonly state: z.infer<typeof RemoteClaudeState>
    readonly queueLength: number
  }
}

export interface Remote {
  view(): RemoteView
  copyPcId(): void
  /** To the phone, if connected; dropped otherwise. */
  send(message: Outgoing): void
  /** Sends Claude's state if it changed since the phone last heard it. */
  publishState(): void
  /** A black picture instead of the screen, now and for the next connection (S10.4). */
  setScreenPaused(paused: boolean): void
}

/** 128 random bits in unpadded base64url: 22 characters, as the server requires. */
function newPcId(): string {
  return randomBytes(16).toString('base64url')
}

function addresses(): { address: string; family: string; internal: boolean }[] {
  return Object.values(networkInterfaces()).flatMap((list) => list ?? [])
}

/**
 * The phone connection, PC side (S10.2). Main talks to the signaling server; a hidden, sandboxed
 * window holds the WebRTC peer and its data channel. Main decides (core/remote/session.ts) and the
 * window only does what it's told, so nothing the page or the server sends is trusted unchecked.
 */
export function createRemote({
  store,
  onChange,
  onClip,
  onCancel,
  claudeState,
  screenPaused,
  pause
}: RemoteOptions): Remote {
  /** The state the phone last heard, so each connection starts with one and repeats are skipped. */
  let lastState: string | undefined
  let session: SessionState = initialSession
  let signaling: Signaling | undefined
  let signalingStatus: SignalingStatus | 'off' = 'off'
  let window: BrowserWindow | undefined
  let windowReady: Promise<void> | undefined
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const intake = new ClipIntake((bytes) => createHash('sha256').update(bytes).digest('hex'))

  // The PC ID is made once and kept: the phone stores it.
  if (store.current.remote.pcId === null) {
    store.update((current) => ({ ...current, remote: { ...current.remote, pcId: newPcId() } }))
  }

  const command = (message: RemoteCommand): void => {
    const target = window
    if (target === undefined || windowReady === undefined) return
    windowReady
      .then(() => {
        if (!target.isDestroyed()) target.webContents.send(Channels.remoteCommand, message)
      })
      .catch((error: unknown) => {
        log.error('The phone connection window is not ready', error)
      })
  }

  const run = (effect: Effect): void => {
    switch (effect.type) {
      case 'startPeer':
        log.info('Phone connection: the phone asked to connect')
        command({
          kind: 'start',
          sessionId: effect.sessionId,
          maxBitrate: store.current.remote.maxBitrateKbps * 1000,
          paused: screenPaused()
        })
        return
      case 'restartIce':
        log.info('Phone connection: dropped, trying to recover')
        command({ kind: 'restartIce', sessionId: effect.sessionId })
        return
      case 'closePeer':
        log.info('Phone connection: closed')
        command({ kind: 'close', sessionId: effect.sessionId })
        return
      case 'timer': {
        const timer = setTimeout(() => {
          timers.delete(timer)
          dispatch({ type: 'timeout', epoch: effect.epoch })
        }, effect.ms)
        timers.add(timer)
        return
      }
    }
  }

  /** To the phone, checked against the protocol first: nothing malformed ever leaves the PC. */
  const send = (message: Outgoing): void => {
    const sessionId = session.sessionId
    if (sessionId === null || session.phase !== 'connected') return
    const text = encodeForPhone(message, randomBytes(9).toString('base64url'), Date.now())
    if (text === null) {
      log.error(`Phone connection: refused to send an invalid ${message.type}`)
      return
    }
    command({ kind: 'send', sessionId, text })
  }
  const publishState = (): void => {
    if (session.phase !== 'connected') return
    const { state, queueLength } = claudeState()
    // The protocol caps the length at 10, which is also the queue's own most.
    const message = { type: 'state', state, queueLength: Math.min(queueLength, 10) } as const
    const key = `${state}:${String(message.queueLength)}`
    if (key === lastState) return
    lastState = key
    send(message)
  }

  const dispatch = (event: SessionEvent): void => {
    const before = session.phase
    const step = stepSession(session, event)
    session = step.state
    for (const effect of step.effects) run(effect)
    if (session.phase !== before) onChange()
  }

  const onSignal = (signal: Signal): void => {
    if (signal.event === 'session:request') {
      dispatch({ type: 'request', sessionId: signal.payload.session_id })
      return
    }
    // Only for the session running now; anything else is stale.
    if (signal.payload.session_id !== session.sessionId) return
    if (signal.event === 'sdp:offer') {
      log.warn('Phone connection: dropped an offer from the phone, which only answers')
      return
    }
    command({ kind: 'signal', event: signal.event, payload: signal.payload })
  }

  on(Channels.remoteSignalOut, RemoteSignalOut, (signal) => {
    if (signal.payload.session_id !== session.sessionId) return
    if (signaling?.push(signal) !== true) {
      log.warn('Phone connection: no signaling server to send to')
    }
  })

  on(Channels.remoteReport, RemoteReport, (report) => {
    if (report.sessionId !== session.sessionId) return
    switch (report.kind) {
      case 'state':
        dispatch({ type: 'peer', sessionId: report.sessionId, state: report.state })
        return
      case 'channel':
        log.info(`Phone connection: data channel ${report.open ? 'open' : 'closed'}`)
        intake.reset()
        // Each opened channel hears Claude's state at once; the peer can connect before it opens.
        lastState = undefined
        if (report.open) publishState()
        return
      case 'route':
        // Candidate types only (host, srflx, prflx, relay): never an address.
        log.info(
          `Phone connection: route ${report.local} to ${report.remote} over ${report.protocol}`
        )
        return
      case 'error':
        log.warn(`Phone connection: the peer reported ${report.code}`)
        return
    }
  })

  // The phone's messages: voice clips only. Anything off the protocol closes the connection.
  on(Channels.remoteChannelIn, RemoteChannelIn, ({ sessionId, data }) => {
    if (sessionId !== session.sessionId) return
    const result = intake.receive(
      typeof data === 'string' ? { kind: 'text', text: data } : { kind: 'binary', bytes: data }
    )
    switch (result.type) {
      case 'none':
        return
      case 'clip': {
        const refused = onClip(result.clipId, pcmToFloat(result.pcm))
        if (refused !== null) send({ type: 'error', clipId: result.clipId, code: refused })
        return
      }
      case 'cancelled':
        log.info('Phone: clip cancelled')
        onCancel(result.clipId)
        return
      case 'reject':
        log.warn(`Phone connection: ${result.code}, closing the connection`)
        dispatch({ type: 'reject', sessionId })
        return
    }
  })

  const stop = (): void => {
    intake.reset()
    signaling?.stop()
    signaling = undefined
    signalingStatus = 'off'
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
    session = initialSession
    if (window !== undefined && !window.isDestroyed()) window.destroy()
    window = undefined
    windowReady = undefined
  }

  const start = (settings: Settings): void => {
    const { pcId, serverUrl } = settings.remote
    if (pcId === null) return
    const created = createWindow('remote', { showWhenReady: false })
    window = created
    windowReady = loadRenderer(created, 'remote')
    windowReady.catch((error: unknown) => {
      log.error('Could not load the phone connection window', error)
    })
    signaling = new Signaling({
      serverUrl,
      pcId,
      onSignal,
      onStatus: (status) => {
        const was = signalingStatus
        signalingStatus = status
        if (status === 'down') dispatch({ type: 'signalingLost' })
        if (status === 'down' && was === 'joined') {
          log.warn('Phone connection: lost the signaling server, retrying')
        }
        onChange()
      }
    })
    signaling.start()
    log.info('Phone connection: on')
  }

  const apply = (next: Settings, previous: Settings | null): void => {
    const was = previous?.remote
    const now = next.remote
    if (was !== undefined && was.enabled === now.enabled && was.serverUrl === now.serverUrl) return
    stop()
    if (now.enabled) start(next)
    else if (was?.enabled === true) log.info('Phone connection: off')
    onChange()
  }

  store.subscribe((next, previous) => {
    apply(next, previous)
  })
  apply(store.current, null)

  return {
    send,
    publishState,
    setScreenPaused: (paused) => {
      const { sessionId } = session
      if (sessionId !== null) command({ kind: 'screen', sessionId, paused })
    },
    view: () => {
      const { pcId, serverUrl, enabled } = store.current.remote
      const status: RemoteView['status'] = !enabled
        ? 'off'
        : session.phase === 'connected'
          ? 'connected'
          : session.phase !== 'idle'
            ? 'connecting'
            : signalingStatus === 'joined'
              ? 'waiting'
              : 'noServer'
      return {
        pcId,
        phoneServerUrl: phoneServerUrl(serverUrl, addresses()),
        status,
        pause: pause()
      }
    },
    copyPcId: () => {
      const { pcId } = store.current.remote
      if (pcId === null) return
      clipboard.writeText(pcId).catch((error: unknown) => {
        log.warn('Could not copy the PC ID', error)
      })
    }
  }
}
