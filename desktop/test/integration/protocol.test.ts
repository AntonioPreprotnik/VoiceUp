import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { PcMessage, PhoneMessage, PROTOCOL_SCHEMAS } from '../../src/shared/remote'

// protocol/ is shared with the phone app (TECH_SPEC §9.1). The schema files are what
// zod generates here, so they can't drift from the PC's code: run with
// VOICEUP_UPDATE_PROTOCOL=1 to rewrite them after changing a schema. The phone app
// tests its own classes against the same fixtures.

const PROTOCOL = join(__dirname, '../../../protocol')
const UPDATE = process.env['VOICEUP_UPDATE_PROTOCOL'] === '1'

const jsonSchema = (type: keyof typeof PROTOCOL_SCHEMAS): string =>
  JSON.stringify(z.toJSONSchema(PROTOCOL_SCHEMAS[type]), null, 2) + '\n'

const fixtures = (type: string, kind: 'valid' | 'invalid'): [string, unknown][] => {
  const dir = join(PROTOCOL, 'fixtures', type, kind)
  return readdirSync(dir).map((file) => [file, JSON.parse(readFileSync(join(dir, file), 'utf8'))])
}

const PHONE_TYPES = new Set(['voiceClip.begin', 'voiceClip.end', 'cancel'])

describe('protocol/', () => {
  const types = Object.keys(PROTOCOL_SCHEMAS) as (keyof typeof PROTOCOL_SCHEMAS)[]

  it.each(types)('schemas/%s.json is what zod generates', (type) => {
    const file = join(PROTOCOL, 'schemas', `${type}.json`)
    if (UPDATE) writeFileSync(file, jsonSchema(type))
    expect(existsSync(file)).toBe(true)
    expect(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).toBe(jsonSchema(type))
  })

  it('has a schema file for every type and no others', () => {
    const files = readdirSync(join(PROTOCOL, 'schemas')).map((f) => f.replace(/\.json$/, ''))
    expect(files.sort()).toEqual([...types].sort())
  })

  describe.each(types)('%s', (type) => {
    const union = PHONE_TYPES.has(type) ? PhoneMessage : PcMessage

    it('accepts every valid fixture', () => {
      const valid = fixtures(type, 'valid')
      expect(valid.length).toBeGreaterThan(0)
      for (const [file, message] of valid) {
        expect(PROTOCOL_SCHEMAS[type].safeParse(message).success, file).toBe(true)
        expect(union.safeParse(message).success, file).toBe(true)
      }
    })

    it('rejects every invalid fixture', () => {
      const invalid = fixtures(type, 'invalid')
      expect(invalid.length).toBeGreaterThan(0)
      for (const [file, message] of invalid) {
        expect(union.safeParse(message).success, file).toBe(false)
      }
    })
  })

  it('keeps the two directions apart', () => {
    for (const [, message] of fixtures('state', 'valid'))
      expect(PhoneMessage.safeParse(message).success).toBe(false)
    for (const [, message] of fixtures('cancel', 'valid'))
      expect(PcMessage.safeParse(message).success).toBe(false)
  })
})
