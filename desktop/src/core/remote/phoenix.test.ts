import { describe, expect, it } from 'vitest'
import { decodeFrame, encodeFrame, reconnectDelayMs, replyStatus, socketUrl } from './phoenix'

describe('Phoenix frames', () => {
  it('round-trips a frame', () => {
    const frame = { joinRef: '1', ref: '2', topic: 'pc:abc', event: 'sdp:offer', payload: { a: 1 } }
    expect(decodeFrame(encodeFrame(frame))).toEqual(frame)
  })

  it('encodes as the V2 array', () => {
    expect(
      encodeFrame({ joinRef: null, ref: '3', topic: 'phoenix', event: 'heartbeat', payload: {} })
    ).toBe('[null,"3","phoenix","heartbeat",{}]')
  })

  it('returns null for anything malformed', () => {
    for (const text of ['', 'not json', '{}', '[1,2,3]', '["1","2","t"]', '[1,"2","t","e",{}]']) {
      expect(decodeFrame(text)).toBeNull()
    }
  })

  it('reads the status of a reply', () => {
    const reply = (payload: unknown) =>
      replyStatus({ joinRef: '1', ref: '1', topic: 't', event: 'phx_reply', payload })
    expect(reply({ status: 'ok', response: {} })).toBe('ok')
    expect(reply({ status: 'error', response: { reason: 'role_taken' } })).toBe('error')
    expect(reply({ status: 'odd' })).toBeNull()
    expect(reply(null)).toBeNull()
    expect(
      replyStatus({ joinRef: null, ref: null, topic: 't', event: 'ice', payload: {} })
    ).toBeNull()
  })
})

describe('socketUrl', () => {
  it('adds the socket path and the PC role, without a doubled slash', () => {
    expect(socketUrl('ws://127.0.0.1:4000')).toBe(
      'ws://127.0.0.1:4000/socket/websocket?vsn=2.0.0&role=pc'
    )
    expect(socketUrl('ws://127.0.0.1:4000/')).toBe(
      'ws://127.0.0.1:4000/socket/websocket?vsn=2.0.0&role=pc'
    )
  })
})

describe('reconnectDelayMs', () => {
  it('backs off to 8 s', () => {
    expect([0, 1, 2, 3, 4, 10].map(reconnectDelayMs)).toEqual([1000, 2000, 4000, 8000, 8000, 8000])
  })
})
