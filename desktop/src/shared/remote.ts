import { z } from 'zod'

// The signaling messages, with the server's exact rules (TECH_SPEC §9.2, server/lib/voiceup/signal.ex).
// Checked on the way in from the server and on the way out from the remote window.

export const PC_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/
export const PcId = z.string().regex(PC_ID_PATTERN)
export const SessionId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)

export const SessionRequest = z.object({ session_id: SessionId }).strict()
export const Sdp = z.object({ session_id: SessionId, sdp: z.string().min(1).max(16_384) }).strict()
export const Ice = z
  .object({
    session_id: SessionId,
    candidate: z.string().max(1024).nullable(),
    sdp_mid: z.string().max(64).nullable(),
    sdp_m_line_index: z.number().int().min(0).max(63).nullable()
  })
  .strict()

/** One signaling message, by event name. */
export const Signal = z.discriminatedUnion('event', [
  z.object({ event: z.literal('session:request'), payload: SessionRequest }).strict(),
  z.object({ event: z.literal('sdp:offer'), payload: Sdp }).strict(),
  z.object({ event: z.literal('sdp:answer'), payload: Sdp }).strict(),
  z.object({ event: z.literal('ice'), payload: Ice }).strict()
])
export type Signal = z.infer<typeof Signal>

/** What the PC's peer may send: never a session request, which only the phone makes. */
export const OutgoingSignal = Signal.refine((signal) => signal.event !== 'session:request')

/** A Phoenix V2 frame: [join_ref, ref, topic, event, payload]. */
export const PhoenixFrame = z.tuple([
  z.string().nullable(),
  z.string().nullable(),
  z.string().max(64),
  z.string().max(64),
  z.unknown()
])

/** The peer connection's state, as RTCPeerConnection reports it. */
export const PeerState = z.enum([
  'new',
  'connecting',
  'connected',
  'disconnected',
  'failed',
  'closed'
])
export type PeerState = z.infer<typeof PeerState>

/** Reported by the remote window. Candidate types only: never an address (S8.1 follow-up). */
export const PeerReport = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('state'), sessionId: SessionId, state: PeerState }).strict(),
  z
    .object({
      kind: z.literal('channel'),
      sessionId: SessionId,
      open: z.boolean()
    })
    .strict(),
  z
    .object({
      kind: z.literal('route'),
      sessionId: SessionId,
      local: z.string().max(16),
      remote: z.string().max(16),
      protocol: z.string().max(8)
    })
    .strict(),
  z.object({ kind: z.literal('error'), sessionId: SessionId, code: z.string().max(64) }).strict()
])
export type PeerReport = z.infer<typeof PeerReport>
