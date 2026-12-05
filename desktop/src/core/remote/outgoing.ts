import { PcMessage, PROTOCOL_VERSION } from '../../shared/remote'

// Messages for the phone (S12.3, TECH_SPEC §9.1): the envelope added, and the whole checked
// against the protocol, so nothing malformed ever leaves the PC.

type WithoutEnvelope<M> = M extends unknown ? Omit<M, 'v' | 'id' | 'ts'> : never

/** A PC message without its envelope fields. */
export type Outgoing = WithoutEnvelope<PcMessage>

/** The JSON text to send, or null if the message breaks the protocol. */
export function encodeForPhone(message: Outgoing, id: string, ts: number): string | null {
  const parsed = PcMessage.safeParse({ v: PROTOCOL_VERSION, id, ts, ...message })
  return parsed.success ? JSON.stringify(parsed.data) : null
}
