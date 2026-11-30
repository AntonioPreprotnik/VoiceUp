# VoiceUp signaling server

Introduces VoiceUp on the PC and the VoiceUp phone app so they can connect over WebRTC. Runs on the PC, home network only for now.

```sh
cd server
mix setup
mix phx.server   # listens on 0.0.0.0:4000; set PORT to change it
```

Windows asks once whether `erl.exe` may accept connections on private networks: allow it, or the phone can't reach the server.

See `CLAUDE.md` for the message rules and `docs/TECH_SPEC.md` §9.2 for the protocol.
