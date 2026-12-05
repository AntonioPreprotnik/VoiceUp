import { MAX_CHUNK_BYTES, MAX_TEXT_MESSAGE, PhoneMessage } from '../../shared/remote'

// Puts a voice clip from the phone back together (S12.2, TECH_SPEC §9.1): voiceClip.begin, binary
// chunks in order, then voiceClip.end with the SHA-256 of the whole clip. Pure: the caller gives
// the hash function. Anything off the protocol is a 'reject', and the caller closes the channel.

export type ChannelInput =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'binary'; readonly bytes: Uint8Array }

export type IntakeResult =
  | { readonly type: 'none' }
  | { readonly type: 'clip'; readonly clipId: string; readonly pcm: Uint8Array }
  | { readonly type: 'cancelled'; readonly clipId: string }
  | { readonly type: 'reject'; readonly code: RejectCode }

export type RejectCode =
  | 'BAD_MESSAGE'
  | 'TEXT_TOO_LARGE'
  | 'CHUNK_TOO_LARGE'
  | 'CHUNK_WITHOUT_CLIP'
  | 'CLIP_TOO_LONG'
  | 'CLIP_ALREADY_OPEN'
  | 'CLIP_MISMATCH'
  | 'CLIP_INCOMPLETE'
  | 'ODD_BYTES'
  | 'HASH_MISMATCH'

interface Open {
  readonly clipId: string
  readonly bytes: number
  readonly buffer: Uint8Array
  received: number
}

const NONE: IntakeResult = { type: 'none' }

export class ClipIntake {
  private open: Open | undefined

  constructor(private readonly sha256: (bytes: Uint8Array) => string) {}

  /** Drops a clip in progress, such as when the channel closes. */
  reset(): void {
    this.open = undefined
  }

  receive(input: ChannelInput): IntakeResult {
    return input.kind === 'binary' ? this.chunk(input.bytes) : this.message(input.text)
  }

  private chunk(bytes: Uint8Array): IntakeResult {
    const { open } = this
    if (open === undefined) return this.reject('CHUNK_WITHOUT_CLIP')
    if (bytes.length === 0 || bytes.length > MAX_CHUNK_BYTES) return this.reject('CHUNK_TOO_LARGE')
    if (open.received + bytes.length > open.bytes) return this.reject('CLIP_TOO_LONG')
    open.buffer.set(bytes, open.received)
    open.received += bytes.length
    return NONE
  }

  private message(text: string): IntakeResult {
    if (text.length > MAX_TEXT_MESSAGE) return this.reject('TEXT_TOO_LARGE')
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return this.reject('BAD_MESSAGE')
    }
    const parsed = PhoneMessage.safeParse(raw)
    if (!parsed.success) return this.reject('BAD_MESSAGE')
    const message = parsed.data
    const { open } = this
    switch (message.type) {
      case 'voiceClip.begin':
        if (open !== undefined) return this.reject('CLIP_ALREADY_OPEN')
        // 16-bit samples: an odd count can't be audio.
        if (message.bytes % 2 !== 0) return this.reject('ODD_BYTES')
        this.open = {
          clipId: message.clipId,
          bytes: message.bytes,
          buffer: new Uint8Array(message.bytes),
          received: 0
        }
        return NONE
      case 'voiceClip.end': {
        if (open?.clipId !== message.clipId) return this.reject('CLIP_MISMATCH')
        if (open.received !== open.bytes) return this.reject('CLIP_INCOMPLETE')
        if (this.sha256(open.buffer) !== message.sha256) return this.reject('HASH_MISMATCH')
        this.open = undefined
        return { type: 'clip', clipId: open.clipId, pcm: open.buffer }
      }
      case 'cancel':
        // A cancel for a clip that's already done is the PC's business (S12.4), not an error.
        if (open?.clipId === message.clipId) this.open = undefined
        return { type: 'cancelled', clipId: message.clipId }
    }
  }

  private reject(code: RejectCode): IntakeResult {
    this.open = undefined
    return { type: 'reject', code }
  }
}

/** 16-bit little-endian PCM to the worker's float samples in [-1, 1). */
export function pcmToFloat(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const samples = new Float32Array(Math.floor(pcm.byteLength / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768
  return samples
}
