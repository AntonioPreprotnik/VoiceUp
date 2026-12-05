import { describe, expect, it } from 'vitest'
import { PcMessage } from '../../shared/remote'
import { encodeForPhone } from './outgoing'

describe('encodeForPhone', () => {
  it('adds the envelope and gives text the phone accepts', () => {
    const text = encodeForPhone({ type: 'error', clipId: 'clip_0001', code: 'BUSY' }, 'msg_0001', 5)
    expect(text).not.toBeNull()
    expect(JSON.parse(text ?? '')).toEqual({
      v: 1,
      id: 'msg_0001',
      ts: 5,
      type: 'error',
      clipId: 'clip_0001',
      code: 'BUSY'
    })
    expect(PcMessage.safeParse(JSON.parse(text ?? '')).success).toBe(true)
  })

  it('refuses anything that breaks the protocol', () => {
    expect(encodeForPhone({ type: 'error', code: 'busy' }, 'msg_0001', 5)).toBeNull()
    expect(
      encodeForPhone({ type: 'state', state: 'idle', queueLength: 99 }, 'msg_0001', 5)
    ).toBeNull()
    expect(encodeForPhone({ type: 'error', code: 'BUSY' }, 'x', 5)).toBeNull()
  })
})
