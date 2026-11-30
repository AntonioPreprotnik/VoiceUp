import {
  decodeFrame,
  encodeFrame,
  HEARTBEAT_MS,
  reconnectDelayMs,
  replyStatus,
  socketUrl
} from '../../core/remote/phoenix'
import { Signal } from '../../shared/remote'
import { log } from '../log'

/** The part of a WebSocket this uses, so tests can pass a fake. */
export interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(data: string): void
  close(): void
}

export type SignalingStatus = 'connecting' | 'joined' | 'down'

export interface SignalingOptions {
  readonly serverUrl: string
  readonly pcId: string
  readonly onSignal: (signal: Signal) => void
  readonly onStatus: (status: SignalingStatus) => void
  readonly createSocket?: (url: string) => SocketLike
  readonly setTimer?: (run: () => void, ms: number) => () => void
}

function defaultTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  return () => {
    clearTimeout(timer)
  }
}

/**
 * The PC's connection to the signaling server (S8.2): joins `pc:<pcId>` as the PC, keeps the
 * socket alive and reconnects with backoff. Every message in either direction is checked against
 * the server's own rules, and nothing it carries is logged (it holds addresses).
 */
export class Signaling {
  private socket: SocketLike | undefined
  private ref = 0
  private joinRef: string | null = null
  private attempt = 0
  private stopped = true
  private cancelTimer: (() => void) | undefined
  private cancelHeartbeat: (() => void) | undefined
  private readonly topic: string
  private readonly createSocket: (url: string) => SocketLike
  private readonly setTimer: (run: () => void, ms: number) => () => void

  constructor(private readonly options: SignalingOptions) {
    this.topic = `pc:${options.pcId}`
    this.createSocket =
      options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike)
    this.setTimer = options.setTimer ?? defaultTimer
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.stopped = true
    this.cancelTimer?.()
    this.cancelHeartbeat?.()
    const { socket } = this
    this.socket = undefined
    this.joinRef = null
    if (socket !== undefined) {
      socket.onclose = null
      socket.close()
    }
  }

  /** False when there is no joined channel to send it on. */
  push(signal: Signal): boolean {
    if (this.socket === undefined || this.joinRef === null) return false
    this.send(signal.event, signal.payload)
    return true
  }

  private connect(): void {
    this.options.onStatus('connecting')
    let socket: SocketLike
    try {
      socket = this.createSocket(socketUrl(this.options.serverUrl))
    } catch (error: unknown) {
      log.warn('Could not open the signaling socket', error)
      this.retry()
      return
    }
    this.socket = socket
    socket.onopen = () => {
      this.attempt = 0
      this.joinRef = null
      const ref = this.nextRef()
      socket.send(
        encodeFrame({ joinRef: ref, ref, topic: this.topic, event: 'phx_join', payload: {} })
      )
      this.pendingJoin = ref
      this.heartbeat()
    }
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') this.receive(event.data)
    }
    socket.onerror = () => {
      // The close that follows does the work; the error event has no detail worth keeping.
    }
    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.joinRef = null
      this.cancelHeartbeat?.()
      this.options.onStatus('down')
      this.retry()
    }
  }

  private pendingJoin: string | null = null

  private receive(text: string): void {
    const frame = decodeFrame(text)
    if (frame === null) {
      log.warn('Dropped a malformed frame from the signaling server')
      return
    }
    if (frame.topic !== this.topic) return
    if (frame.event === 'phx_reply') {
      const status = replyStatus(frame)
      if (frame.ref === this.pendingJoin) {
        this.pendingJoin = null
        if (status === 'ok') {
          this.joinRef = frame.ref
          log.info('Phone connection: waiting for the phone')
          this.options.onStatus('joined')
        } else {
          // role_taken: another VoiceUp copy with this PC ID holds the channel.
          log.warn(`The signaling server refused the join: ${reason(frame.payload)}`)
          this.socket?.close()
        }
      } else if (status === 'error') {
        log.warn(`The signaling server refused a message: ${reason(frame.payload)}`)
      }
      return
    }
    if (frame.event === 'phx_error' || frame.event === 'phx_close') {
      this.socket?.close()
      return
    }
    const parsed = Signal.safeParse({ event: frame.event, payload: frame.payload })
    if (!parsed.success) {
      log.warn(`Dropped an invalid signaling message: ${frame.event.slice(0, 32)}`)
      return
    }
    this.options.onSignal(parsed.data)
  }

  private send(event: string, payload: unknown): void {
    this.socket?.send(
      encodeFrame({ joinRef: this.joinRef, ref: this.nextRef(), topic: this.topic, event, payload })
    )
  }

  private heartbeat(): void {
    this.cancelHeartbeat?.()
    this.cancelHeartbeat = this.setTimer(() => {
      this.socket?.send(
        encodeFrame({
          joinRef: null,
          ref: this.nextRef(),
          topic: 'phoenix',
          event: 'heartbeat',
          payload: {}
        })
      )
      this.heartbeat()
    }, HEARTBEAT_MS)
  }

  private retry(): void {
    if (this.stopped) return
    const delay = reconnectDelayMs(this.attempt)
    this.attempt += 1
    this.cancelTimer = this.setTimer(() => {
      if (!this.stopped) this.connect()
    }, delay)
  }

  private nextRef(): string {
    this.ref += 1
    return String(this.ref)
  }
}

function reason(payload: unknown): string {
  const response = (payload as { response?: { reason?: unknown } } | null)?.response
  const value = response?.reason
  return typeof value === 'string' ? value.slice(0, 32) : 'unknown'
}
