import { PhoenixFrame } from '../../shared/remote'

// Phoenix Channels V2 JSON framing (the wire format of phoenix.js), so main needs no client package.

export interface Frame {
  readonly joinRef: string | null
  readonly ref: string | null
  readonly topic: string
  readonly event: string
  readonly payload: unknown
}

export const HEARTBEAT_MS = 30_000

export function encodeFrame(frame: Frame): string {
  return JSON.stringify([frame.joinRef, frame.ref, frame.topic, frame.event, frame.payload])
}

/** Null for anything that isn't a well-formed frame. */
export function decodeFrame(text: string): Frame | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = PhoenixFrame.safeParse(raw)
  if (!parsed.success) return null
  const [joinRef, ref, topic, event, payload] = parsed.data
  return { joinRef, ref, topic, event, payload }
}

/** The reply to a push, if this frame is one: `{ status, response }` on phx_reply. */
export function replyStatus(frame: Frame): 'ok' | 'error' | null {
  if (frame.event !== 'phx_reply' || typeof frame.payload !== 'object' || frame.payload === null) {
    return null
  }
  const status = (frame.payload as { status?: unknown }).status
  return status === 'ok' || status === 'error' ? status : null
}

/** The URL of the server's socket for the PC. */
export function socketUrl(serverUrl: string): string {
  return `${serverUrl.replace(/\/+$/, '')}/socket/websocket?vsn=2.0.0&role=pc`
}

/** The delay before reconnect attempt n (0-based): 1 s, 2 s, 4 s, then every 8 s. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(8_000, 1_000 * 2 ** Math.max(0, attempt))
}
