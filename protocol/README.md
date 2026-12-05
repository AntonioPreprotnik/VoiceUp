# protocol/

The messages on the `voiceup` data channel between the phone app and VoiceUp on the PC (TECH_SPEC §9.1). Both sides test against these files.

- `schemas/<type>.json`: JSON Schema (2020-12), one per message type. Generated from the PC's zod schemas in `desktop/src/shared/remote.ts`: after changing one, run `VOICEUP_UPDATE_PROTOCOL=1 npx vitest run test/integration/protocol.test.ts` in `desktop/`, and bump `VERSION`.
- `fixtures/<type>/valid/*.json`, `fixtures/<type>/invalid/*.json`: examples each side must accept or reject. The PC tests them in `desktop/test/integration/protocol.test.ts`, the phone in `android/app/src/test/.../protocol/`.
- `VERSION`: minor for an added type or optional field, major for anything that breaks the other side.

Messages are flat JSON: `{ "v": 1, "type", "id", "ts", ...fields }`, with `ts` in Unix milliseconds. Unknown fields and types are rejected. Phone → PC carries voice only (`voiceClip.begin`, binary chunks, `voiceClip.end`, `cancel`); never add a message that moves the mouse, types keys or runs anything.
