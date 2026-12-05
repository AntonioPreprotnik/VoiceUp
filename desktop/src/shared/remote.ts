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

/** A data-channel message the remote window passes on (S12.2). Main checks the protocol itself. */
export const ChannelIn = z
  .object({
    sessionId: SessionId,
    data: z.union([
      z.string().max(65_536),
      // Not instanceof: the bytes come from another JavaScript realm.
      z
        .custom<Uint8Array>(
          (value) => Object.prototype.toString.call(value) === '[object Uint8Array]'
        )
        .refine((bytes) => bytes.length <= 65_536)
    ])
  })
  .strict()
export type ChannelIn = z.infer<typeof ChannelIn>

// The data-channel messages (TECH_SPEC §9.1, protocol/). Flat JSON: the envelope
// { v, type, id, ts } plus the type's own fields. Anything else is rejected, and the
// PC closes the channel. Phone → PC carries voice only: nothing here can move the
// mouse, type keys or run anything (view-only by construction).

export const PROTOCOL_VERSION = 1
/** 60 s of 16 kHz mono 16-bit PCM. */
export const MAX_CLIP_BYTES = 1_920_000
/** The largest binary chunk of a clip on the data channel. */
export const MAX_CHUNK_BYTES = 16_384
/** The largest text message on the data channel: well above any valid one. */
export const MAX_TEXT_MESSAGE = 8_192

const MessageId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
const envelope = {
  v: z.literal(PROTOCOL_VERSION),
  id: MessageId,
  ts: z.number().int().min(0)
}

export const VoiceClipBegin = z
  .object({
    ...envelope,
    type: z.literal('voiceClip.begin'),
    clipId: MessageId,
    sampleRate: z.literal(16_000),
    format: z.literal('pcm_s16le'),
    bytes: z.number().int().min(1).max(MAX_CLIP_BYTES)
  })
  .strict()

export const VoiceClipEnd = z
  .object({
    ...envelope,
    type: z.literal('voiceClip.end'),
    clipId: MessageId,
    sha256: z.string().regex(/^[0-9a-f]{64}$/)
  })
  .strict()

export const Cancel = z
  .object({ ...envelope, type: z.literal('cancel'), clipId: MessageId })
  .strict()

/** Claude's state as the PC's reducer names it (core/state/reducer.ts). */
export const RemoteClaudeState = z.enum([
  'starting',
  'idle',
  'busy',
  'awaitingPermission',
  'awaitingInput',
  'exited',
  'unknown'
])

export const StateMessage = z
  .object({
    ...envelope,
    type: z.literal('state'),
    state: RemoteClaudeState,
    queueLength: z.number().int().min(0).max(10)
  })
  .strict()

export const TranscriptPreview = z
  .object({
    ...envelope,
    type: z.literal('transcriptPreview'),
    clipId: MessageId,
    text: z.string().max(4000),
    /** Null: the preview waits for the user to confirm (always-confirm setting). */
    countdownMs: z.number().int().min(0).max(15_000).nullable()
  })
  .strict()

export const ResultMessage = z
  .object({
    ...envelope,
    type: z.literal('result'),
    clipId: MessageId,
    outcome: z.enum(['sent', 'queued', 'blocked', 'cancelled']),
    reason: z.string().max(200).optional()
  })
  .strict()

export const ErrorMessage = z
  .object({
    ...envelope,
    type: z.literal('error'),
    clipId: MessageId.optional(),
    code: z.string().regex(/^[A-Z][A-Z0-9_]{1,47}$/)
  })
  .strict()

/** What the phone may send. */
export const PhoneMessage = z.discriminatedUnion('type', [VoiceClipBegin, VoiceClipEnd, Cancel])
export type PhoneMessage = z.infer<typeof PhoneMessage>

/** What the PC sends. */
export const PcMessage = z.discriminatedUnion('type', [
  StateMessage,
  TranscriptPreview,
  ResultMessage,
  ErrorMessage
])
export type PcMessage = z.infer<typeof PcMessage>

/** Each message type with its schema, as the files in protocol/schemas/ name them. */
export const PROTOCOL_SCHEMAS = {
  'voiceClip.begin': VoiceClipBegin,
  'voiceClip.end': VoiceClipEnd,
  cancel: Cancel,
  state: StateMessage,
  transcriptPreview: TranscriptPreview,
  result: ResultMessage,
  error: ErrorMessage
} as const
