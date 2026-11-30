import { describe, expect, it } from 'vitest'
import { phoneServerUrl } from './address'

const v4 = (address: string, internal = false) => ({ address, family: 'IPv4', internal })

describe('phoneServerUrl', () => {
  it('uses the first private IPv4 address and keeps the port', () => {
    expect(
      phoneServerUrl('ws://127.0.0.1:4000', [
        v4('127.0.0.1', true),
        { address: 'fe80::1', family: 'IPv6', internal: false },
        v4('192.168.1.20'),
        v4('10.0.0.5')
      ])
    ).toBe('ws://192.168.1.20:4000')
  })

  it('accepts each private range and skips public ones', () => {
    expect(phoneServerUrl('ws://localhost:4000', [v4('8.8.8.8'), v4('172.20.0.9')])).toBe(
      'ws://172.20.0.9:4000'
    )
    expect(phoneServerUrl('ws://localhost:4000', [v4('172.32.0.1')])).toBeNull()
    expect(phoneServerUrl('ws://localhost', [v4('10.1.2.3')])).toBe('ws://10.1.2.3')
  })

  it('is null with no home-network address or a strange server URL', () => {
    expect(phoneServerUrl('ws://127.0.0.1:4000', [v4('127.0.0.1', true)])).toBeNull()
    expect(phoneServerUrl('http://x', [v4('10.0.0.1')])).toBeNull()
  })
})
