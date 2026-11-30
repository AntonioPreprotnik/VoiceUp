import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetFakes } from '../../../test/fakes/electron'
import { Signaling, type SignalingStatus, type SocketLike } from './signaling'

vi.mock('electron', () => import('../../../test/fakes/electron'))
vi.mock('electron-log/main', () => import('../../../test/fakes/electronLog'))

beforeEach(resetFakes)

const PC_ID = 'AbCdEfGhIjKlMnOpQr-_01'
const TOPIC = `pc:${PC_ID}`
const SID = 'session-1'

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: unknown[][] = []
  closed = false
  constructor(readonly url: string) {}
  send(data: string): void {
    this.sent.push(JSON.parse(data) as unknown[])
  }
  close(): void {
    this.closed = true
    this.onclose?.()
  }
  receive(frame: unknown[]): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

function setup() {
  const sockets: FakeSocket[] = []
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = []
  const statuses: SignalingStatus[] = []
  const onSignal = vi.fn()
  const signaling = new Signaling({
    serverUrl: 'ws://127.0.0.1:4000',
    pcId: PC_ID,
    onSignal,
    onStatus: (status) => statuses.push(status),
    createSocket: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    setTimer: (run, ms) => {
      const timer = { run, ms, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    }
  })
  const socket = (): FakeSocket => {
    const last = sockets.at(-1)
    if (last === undefined) throw new Error('no socket')
    return last
  }
  /** Opens the socket and accepts the join. */
  const join = (): FakeSocket => {
    const s = socket()
    s.onopen?.()
    const [joinRef, ref, topic, event] = s.sent[0] ?? []
    expect([topic, event]).toEqual([TOPIC, 'phx_join'])
    s.receive([joinRef, ref, TOPIC, 'phx_reply', { status: 'ok', response: {} }])
    return s
  }
  return { signaling, sockets, timers, statuses, onSignal, socket, join }
}

describe('Signaling', () => {
  it('connects as the PC and joins its channel', () => {
    const t = setup()
    t.signaling.start()
    expect(t.socket().url).toBe('ws://127.0.0.1:4000/socket/websocket?vsn=2.0.0&role=pc')
    t.join()
    expect(t.statuses).toEqual(['connecting', 'joined'])
  })

  it('passes on valid signals from its channel only', () => {
    const t = setup()
    t.signaling.start()
    const s = t.join()
    s.receive([null, null, TOPIC, 'session:request', { session_id: SID }])
    s.receive([null, null, 'pc:other', 'session:request', { session_id: SID }])
    s.receive([null, null, TOPIC, 'session:request', { session_id: 'x' }])
    s.receive([null, null, TOPIC, 'input:click', { x: 1 }])
    s.onmessage?.({ data: 'not json' })
    expect(t.onSignal.mock.calls).toEqual([
      [{ event: 'session:request', payload: { session_id: SID } }]
    ])
  })

  it('pushes only once joined', () => {
    const t = setup()
    t.signaling.start()
    const offer = { event: 'sdp:offer', payload: { session_id: SID, sdp: 'v=0' } } as const
    expect(t.signaling.push(offer)).toBe(false)
    const s = t.join()
    expect(t.signaling.push(offer)).toBe(true)
    expect(s.sent.at(-1)?.slice(2)).toEqual([TOPIC, 'sdp:offer', offer.payload])
  })

  it('reconnects with backoff after the socket closes', () => {
    const t = setup()
    t.signaling.start()
    t.join()
    t.socket().close()
    expect(t.statuses.at(-1)).toBe('down')
    const retry = t.timers.find((timer) => timer.ms === 1000 && !timer.cancelled)
    expect(retry).toBeDefined()
    retry?.run()
    expect(t.sockets).toHaveLength(2)
  })

  it('closes and retries when the join is refused', () => {
    const t = setup()
    t.signaling.start()
    const s = t.socket()
    s.onopen?.()
    const [joinRef, ref] = s.sent[0] ?? []
    s.receive([
      joinRef,
      ref,
      TOPIC,
      'phx_reply',
      { status: 'error', response: { reason: 'role_taken' } }
    ])
    expect(s.closed).toBe(true)
    expect(t.statuses).not.toContain('joined')
  })

  it('sends heartbeats', () => {
    const t = setup()
    t.signaling.start()
    const s = t.join()
    const beat = t.timers.find((timer) => timer.ms === 30_000)
    beat?.run()
    expect(s.sent.at(-1)?.slice(2)).toEqual(['phoenix', 'heartbeat', {}])
  })

  it('stops for good', () => {
    const t = setup()
    t.signaling.start()
    t.join()
    t.signaling.stop()
    expect(t.socket().closed).toBe(true)
    for (const timer of t.timers) if (!timer.cancelled) timer.run()
    expect(t.sockets).toHaveLength(1)
  })
})
