# server/

VoiceUp's signaling server (Elixir, Phoenix 1.8 Channels). It introduces the PC and the phone so they can open a WebRTC connection; it never sees voice, video or transcripts. Spec: `docs/TECH_SPEC.md` §9.2; plan: E8 in `docs/PLAN.md`.

Since 2026-11-30 it runs on Antonio's PC for the home network only. Device-key authentication, pairing, the relay and deployment are deferred (PLAN.md, Milestones). Don't add them back without a story.

## Commands (inside `server/`)
- `mix setup`: fetch deps
- `mix phx.server`: run on `0.0.0.0:4000` (`PORT` overrides)
- `mix check`: `format --check-formatted`, `credo --strict`, `test`; CI runs the same plus `compile --warnings-as-errors`

## Shape
- `VoiceUpWeb.SignalSocket` (`/socket`): connect param `role` = `pc` | `phone`.
- `VoiceUpWeb.PcChannel` on `pc:<pc_id>`: one PC and one phone at most (`VoiceUp.Rooms` registry). Forwards valid messages to the other member only.
- `VoiceUp.Signal`: pure validation of every message. Add a new event here first, with tests.

## Rules
- Never store or log payloads (SDP, ICE). Logs carry roles, event names and reasons only; Phoenix's own payload logs are switched off.
- Exact dependency versions in `mix.exs`; `mix.lock` committed. Elixir 1.20.2 / OTP 28.4 locally and in CI.
- LF line endings (`.gitattributes`); credo fails on CRLF.
