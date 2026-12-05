import { describe, expect, it } from 'vitest'
import { MAX_CHUNK_BYTES, MAX_CLIP_BYTES } from '../../shared/remote'
import { ClipIntake, pcmToFloat, type IntakeResult } from './clipIntake'

// A stand-in hash: the test only needs it to be deterministic and to see every byte.
const hash = (bytes: Uint8Array): string =>
  bytes
    .reduce((sum, b, i) => (sum + b * (i + 1)) % 1_000_007, 0)
    .toString(16)
    .padStart(64, '0')

const CLIP = 'clip_0001'
let n = 0
const envelope = (type: string): Record<string, unknown> => ({
  v: 1,
  type,
  id: `msg_${String(++n).padStart(4, '0')}`,
  ts: 1
})
const text = (message: Record<string, unknown>): { kind: 'text'; text: string } => ({
  kind: 'text',
  text: JSON.stringify(message)
})
const begin = (bytes: number, clipId = CLIP) =>
  text({ ...envelope('voiceClip.begin'), clipId, sampleRate: 16000, format: 'pcm_s16le', bytes })
const end = (sha256: string, clipId = CLIP) =>
  text({ ...envelope('voiceClip.end'), clipId, sha256 })
const cancel = (clipId = CLIP) => text({ ...envelope('cancel'), clipId })
const chunk = (bytes: Uint8Array) => ({ kind: 'binary' as const, bytes })

const audio = (length: number): Uint8Array => Uint8Array.from({ length }, (_, i) => i % 251)

function sendClip(
  intake: ClipIntake,
  pcm: Uint8Array,
  chunkSize = MAX_CHUNK_BYTES
): IntakeResult[] {
  const results = [intake.receive(begin(pcm.length))]
  for (let at = 0; at < pcm.length; at += chunkSize) {
    results.push(intake.receive(chunk(pcm.slice(at, at + chunkSize))))
  }
  results.push(intake.receive(end(hash(pcm))))
  return results
}

describe('ClipIntake', () => {
  it('puts a clip back together from its chunks', () => {
    const intake = new ClipIntake(hash)
    const pcm = audio(40_000)
    const results = sendClip(intake, pcm)
    expect(results.slice(0, -1).every((r) => r.type === 'none')).toBe(true)
    const last = results.at(-1)
    expect(last).toEqual({ type: 'clip', clipId: CLIP, pcm })
  })

  it('takes a full 60 s clip, and one after another', () => {
    const intake = new ClipIntake(hash)
    expect(sendClip(intake, audio(MAX_CLIP_BYTES)).at(-1)?.type).toBe('clip')
    expect(sendClip(intake, audio(1000), 100).at(-1)?.type).toBe('clip')
  })

  it.each([
    [
      'a chunk with no clip open',
      (i: ClipIntake) => i.receive(chunk(audio(10))),
      'CHUNK_WITHOUT_CLIP'
    ],
    [
      'a chunk over 16 KB',
      (i: ClipIntake) => {
        i.receive(begin(40_000))
        return i.receive(chunk(audio(MAX_CHUNK_BYTES + 1)))
      },
      'CHUNK_TOO_LARGE'
    ],
    [
      'an empty chunk',
      (i: ClipIntake) => {
        i.receive(begin(100))
        return i.receive(chunk(new Uint8Array(0)))
      },
      'CHUNK_TOO_LARGE'
    ],
    [
      'more bytes than declared',
      (i: ClipIntake) => {
        i.receive(begin(100))
        return i.receive(chunk(audio(102)))
      },
      'CLIP_TOO_LONG'
    ],
    ['an odd byte count', (i: ClipIntake) => i.receive(begin(101)), 'ODD_BYTES'],
    [
      'a second begin',
      (i: ClipIntake) => {
        i.receive(begin(100))
        return i.receive(begin(100, 'clip_0002'))
      },
      'CLIP_ALREADY_OPEN'
    ],
    [
      'an end for another clip',
      (i: ClipIntake) => {
        i.receive(begin(2))
        i.receive(chunk(audio(2)))
        return i.receive(end(hash(audio(2)), 'clip_0002'))
      },
      'CLIP_MISMATCH'
    ],
    ['an end with no clip', (i: ClipIntake) => i.receive(end(hash(audio(2)))), 'CLIP_MISMATCH'],
    [
      'an end before all the bytes',
      (i: ClipIntake) => {
        i.receive(begin(100))
        i.receive(chunk(audio(50)))
        return i.receive(end(hash(audio(100))))
      },
      'CLIP_INCOMPLETE'
    ],
    [
      'a wrong hash',
      (i: ClipIntake) => {
        i.receive(begin(4))
        i.receive(chunk(audio(4)))
        return i.receive(end(hash(audio(2))))
      },
      'HASH_MISMATCH'
    ],
    [
      'text that is not JSON',
      (i: ClipIntake) => i.receive({ kind: 'text', text: '{' }),
      'BAD_MESSAGE'
    ],
    [
      'a message only the PC sends',
      (i: ClipIntake) => i.receive(text({ ...envelope('state'), state: 'idle', queueLength: 0 })),
      'BAD_MESSAGE'
    ],
    [
      'anything that could type or click',
      (i: ClipIntake) => i.receive(text({ ...envelope('keyPress'), key: 'Enter' })),
      'BAD_MESSAGE'
    ],
    [
      'a huge text message',
      (i: ClipIntake) => i.receive({ kind: 'text', text: ' '.repeat(8193) }),
      'TEXT_TOO_LARGE'
    ]
  ])('rejects %s', (_name, act, code) => {
    expect(act(new ClipIntake(hash))).toEqual({ type: 'reject', code })
  })

  it('forgets the open clip after a reject', () => {
    const intake = new ClipIntake(hash)
    intake.receive(begin(100))
    intake.receive(chunk(audio(MAX_CHUNK_BYTES + 1)))
    expect(sendClip(intake, audio(10)).at(-1)?.type).toBe('clip')
  })

  it('drops a cancelled clip, and reports a cancel for one already sent', () => {
    const intake = new ClipIntake(hash)
    intake.receive(begin(100))
    intake.receive(chunk(audio(50)))
    expect(intake.receive(cancel())).toEqual({ type: 'cancelled', clipId: CLIP })
    expect(intake.receive(chunk(audio(2)))).toEqual({ type: 'reject', code: 'CHUNK_WITHOUT_CLIP' })
    expect(intake.receive(cancel('clip_0009'))).toEqual({ type: 'cancelled', clipId: 'clip_0009' })
  })

  it('starts over after a reset', () => {
    const intake = new ClipIntake(hash)
    intake.receive(begin(100))
    intake.reset()
    expect(sendClip(intake, audio(10)).at(-1)?.type).toBe('clip')
  })
})

describe('pcmToFloat', () => {
  it('reads 16-bit little-endian samples', () => {
    const pcm = new Uint8Array([0x00, 0x00, 0xff, 0x7f, 0x00, 0x80, 0x00, 0x40])
    expect(Array.from(pcmToFloat(pcm))).toEqual([0, 32767 / 32768, -1, 0.5])
  })

  it('reads from a view into a larger buffer', () => {
    const buffer = new Uint8Array([9, 0x00, 0x40, 9])
    expect(Array.from(pcmToFloat(buffer.subarray(1, 3)))).toEqual([0.5])
  })
})
