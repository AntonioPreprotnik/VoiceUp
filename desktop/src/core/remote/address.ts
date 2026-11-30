// The address the phone types in: this PC's address on the home network, with the server's port.

export interface NetworkAddress {
  readonly address: string
  readonly family: string
  readonly internal: boolean
}

const PRIVATE_V4 = [/^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./]

/** Null when the PC has no private IPv4 address, such as when it's offline. */
export function phoneServerUrl(
  serverUrl: string,
  addresses: readonly NetworkAddress[]
): string | null {
  const lan = addresses.find(
    ({ address, family, internal }) =>
      !internal && family === 'IPv4' && PRIVATE_V4.some((range) => range.test(address))
  )
  if (lan === undefined) return null
  let url: URL
  try {
    url = new URL(serverUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null
  return `${url.protocol}//${lan.address}${url.port === '' ? '' : `:${url.port}`}`
}
