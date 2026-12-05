# VoiceUp — Technical Specification

Last updated: 2026-11-02 · Owner: Antonio

## 1. Overview and scope

This spec turns `docs/PLAN.md` into implementable contracts: process layout, interfaces, schemas, configs and test strategy for v1.0 (Windows desktop) and v1.2 (Android companion). When code and spec disagree, fix one of them in the same PR.

**Targets.** Windows 10 1809+ x64 (ConPTY and Claude Code minimum), English only. v1.2 adds Android (minimum version decided in S9.1) and one Linux VPS.

**Reference hardware.** Budgets are met on a low-end machine: 4-core laptop CPU, 8 GB RAM, integrated GPU. Your own PC is the fast reference.

**Conventions.** "Must" items are acceptance-critical. Rows marked "confirm only" in §11 are known answers that the named spike re-checks on Windows.

| Metric | Budget | Verified in |
| --- | --- | --- |
| Hotkey press → "Listening" overlay | ≤ 150 ms; logged as `Listening N ms after the hotkey`. Measured in S3.4: 101–119 ms once warm, but 170–192 ms on the first press after launch, which misses the target | S3.4 |
| End of speech → preview shown, 5 s command, low-end CPU | ≤ 1.5 s after the silence window | S4.1 |
| Cold start → usable terminal | ≤ 3 s; measured about 1.4 s to Claude's first text (S1.3), logged as `First Claude text` | S1.1 |
| Idle CPU, app in tray, Claude idle | < 1%. Measured in S7.1: median 0.013% of the whole CPU, about 0.16% of one core, over 5 runs of 30 s. That was a packaged copy started with `--background` on a 12-thread Ryzen 5 3600, counting VoiceUp and every process under it, Claude included | S7.1 |
| Speech worker RAM, model loaded | ≤ 1.2 GB Parakeet, ≤ 600 MB Moonshine (S4.1, Windows, packaged, 6.6 s clip: 837 MB and 387 MB RSS) | S4.1 |
| Installer size, no models | ≤ 150 MB | S6.1 |

## 2. Repository layout and module boundaries

One monorepo from day one; v1.0 only creates `desktop/` and `docs/`, the v1.2 folders arrive with E8. The `src/core`, `src/main` paths in PLAN.md live under `desktop/`.

```
voiceup/
├── CLAUDE.md                  # root rules: stack, commands, practices
├── docs/                      # PLAN.md, TECH_SPEC.md, decisions/, manual-tests.md, threat-model.md
├── .claude/skills/            # project skills (section 10)
├── desktop/
│   ├── CLAUDE.md              # desktop-specific commands and gotchas
│   ├── electron.vite.config.ts
│   ├── electron-builder.yml
│   ├── resources/             # icons, silero_vad.onnx, models.json, third-party licenses
│   ├── test/                  # fake-claude.mjs, scenarios/, audio fixtures
│   └── src/
│       ├── core/              # pure TS: state reducer, send gate, text filter, queue, settings migrate
│       ├── shared/            # zod schemas + inferred types: ipc, worker, hooks, settings
│       ├── main/              # lifecycle, windows, pty, hooks server, hotkeys, models, updater
│       ├── preload/           # one file per window, contextBridge only
│       ├── renderer/          # terminal/, overlay/, recorder/, settings/, wizard/
│       └── worker/            # speech utility process (sherpa-onnx)
├── protocol/                  # v1.2: versioned JSON Schemas shared by desktop and android
├── server/                    # v1.2: Phoenix app + deploy/ (compose, Caddyfile, relay config)
└── android/                   # v1.2: Kotlin + Compose app
```

Import rules are enforced by ESLint (`no-restricted-imports` per folder, in `desktop/eslint.import-rules.mjs`), so a violation fails CI rather than review. "May import" is an allowlist: anything not listed is rejected, even if "Must not import" does not name it. Test files may also import `vitest`. `core/`, `shared/`, `preload/` and `renderer/` also ban dynamic `import()`, which `no-restricted-imports` cannot see. `process.parentPort` is a global, so `worker/` needs no `electron` import at all:

| Folder | May import | Must not import |
| --- | --- | --- |
| `core/` | `core/`, `shared/` | `electron`, any `node:*`, `fs`, network |
| `shared/` | `zod` | everything else |
| `renderer/` | `shared/`, browser APIs, `@xterm/*` | `main/`, `worker/`, `node:*` |
| `preload/` | `electron` (`contextBridge`, `ipcRenderer`), types from `shared/` | `main/`, `worker/`, values from `shared/`: a sandboxed preload must be a single file, and two preloads sharing code would be split into a chunk it can't load (found in S3.2) |
| `worker/` | `core/`, `shared/`, `sherpa-onnx-node`, `node:*` | `electron` main APIs other than `process.parentPort` |
| `main/` | everything except `renderer/` and the `sherpa-onnx` packages | `renderer/`, `sherpa-onnx-*` |

## 3. Process model and runtime topology

Seven processes at runtime; only the main process holds authority, and it is the only one that writes to the Claude PTY.

| Process | Kind | Responsibilities | Trust |
| --- | --- | --- | --- |
| Main | Electron main | windows, `globalShortcut`, PTY host, hook HTTP server, state reducer instance, send gate, queue, settings, model manager, updater | Trusted |
| Terminal window | `BrowserWindow`, sandboxed | renders PTY output with xterm, forwards keystrokes | Renders untrusted ANSI from Claude |
| Overlay window | transparent, always-on-top, `focusable: false`, click-through | listening, level, preview countdown, queue, blocked reason | Display only |
| Recorder window | hidden, sandboxed | `getUserMedia` + AudioWorklet, streams 16 kHz frames | Display-free, mic only |
| Remote window (v1.2) | hidden, sandboxed, only while the phone connection is on | `RTCPeerConnection` and the `voiceup` data channel (S10.2) | Display-free; does what main tells it |
| Settings / wizard window | `BrowserWindow`, sandboxed | forms, model download progress | Untrusted input, validated in main |
| Speech worker | `utilityProcess` | Silero VAD + recognizer via `sherpa-onnx-node` | Trusted code, untrusted audio |
| `claude` | child of ConPTY | the agent; spawns `curl.exe` for the `SessionStart` hook | External |

**Startup order.**

1. Single-instance lock (`app.requestSingleInstanceLock()`); a second launch focuses the first. `--smoke-test` skips the lock and step 2's settings so it can run beside an open copy.
2. Load and migrate settings; open logs.
3. Register `app://` as a privileged scheme before `ready`, serve it with `protocol.handle`, then create the terminal and hidden windows.
4. Delete hook and token files left by a crashed run. Start the hook server on `127.0.0.1:0`; generate the per-launch token and hook settings file.
5. Spawn the speech worker and send `init` (model load runs in the background; the hotkey shows "Loading speech model" until `ready`).
6. Spawn `claude` in the PTY; state = `starting` until `SessionStart` arrives.
7. Register the global hotkey; report failure if taken.

If `settings.wizard.done` is false, the wizard window opens after step 5. The model download starts at its Speech model step, and step 7, the hotkey, at its Microphone and hotkey step, where a transcript goes to the wizard and never to Claude. A step already done waits for Finish instead. The app menu stays off until Finish. The terminal window exists but stays hidden until its page loads, and loading that page is what starts Claude. That happens at the Sign in step, with the two windows side by side, or at Finish if Sign in was already done. Closing the wizard quits the app, and it reopens at the first unfinished step.

The Claude in Chrome step (S6.8) is required. It looks for Chrome and Brave by whether `chrome.exe` or `brave.exe` exists under `Program Files`, `Program Files (x86)` or `%LOCALAPPDATA%`, in `<vendor>\Application\`. It then lists the folder names in `User Data` and looks for the extension by whether `%LOCALAPPDATA%\<vendor>\User Data\<Default or Profile N>\Extensions\fcoeoabgfenejglbffodgkkbkcdhcgfn` exists. Those are the only reads: no registry is read, and no file inside a profile is opened. It checks on entering the step, on Check again, and each time the window comes back to the front. Open in Chrome or Brave starts that browser's own program with the fixed Web Store address. "I've installed it" is the manual way past a profile the check can't see. Finishing the step saves `claude.browserControl: true`, in the same save as the step.

The step's browser test (S6.9) has to pass as well. Test the browser turns `claude.browserControl` on and makes sure Claude runs with `--chrome`. If Claude isn't running, it starts it. If it runs without `--chrome`, it restarts it. Claude in Chrome can only reach an open browser, so it also starts the browser if it isn't running, checked with `tasklist`. That's Windows' default browser, named by `app.getApplicationNameForProtocol`, when it is Chrome or Brave with the extension, else one that has the extension. It starts the browser's own program with no page, and waits 5 s for the extension to load. Then it sends the fixed prompt "Use the browser to open https://example.com and tell me the page title. Reply with the title only." through the send gate. The test passes only on a `PostToolUse` for `mcp__claude-in-chrome__navigate` whose answer starts "Navigated to ". A browser Claude can't reach still answers a browser tool normally, with the error as its text, as recorded in S6.9 in `test/scenarios/browser-not-connected.json`. So no other tool call, and no `PostToolUseFailure`, can pass it. A `Stop` or `StopFailure` without that, Claude closing, or 2 minutes without an answer fails it with `BROWSER_NOT_CONNECTED` and its documented fixes. The first `--chrome` start shows Claude Code's own one-time "Claude in Chrome extension detected" question, which the user answers in the terminal, and any permission question for the browser action goes there too. An unpackaged build reads `VOICEUP_TEST_BROWSER_ROOT` in place of the real folders, and a packaged build ignores it.

**The tray and background mode (S7.1).** Once set up, closing the terminal window only hides it: Claude keeps running, the hotkey keeps working, and the first close in a run shows a "VoiceUp is still running" notification. The tray icon, the tray's Show VoiceUp, a second start or a notification brings it back. Quit in the tray or File → Quit VoiceUp quits. Windows ending the session (`query-session-end`, `session-end`) lets the window close, so sign-out is never held up. During setup, closing still quits. The tray menu has Show VoiceUp, Pause listening, Re-arm voice, Settings... and Quit. Pause listening gives the hotkey back to Windows and stops a recording in progress. The tooltip and the menu's first line say "listening paused". Resuming reports `HOTKEY_TAKEN` if another app took the keys meanwhile. A pause lasts for this run only, and a hotkey changed while paused is only tried, so listening stays off (`core/listening.ts`). Start with Windows registers the packaged exe with `--background`, which skips showing the terminal window once set up: Claude and the hotkey start, and the window stays in the tray. A copy whose entry predates S7.1 rewrites it at start.

**App updates (S7.4).** `electron-updater` reads `latest.yml` from the public repo's GitHub Releases. No token ships, drafts are invisible to it, and so is a release until Antonio publishes it. Only a copy the installer put there checks: electron-builder writes `resources/app-update.yml` for the NSIS target alone, so dev runs, `--dir` builds, test copies and the smoke test never load the package (`main/updater.ts`). The first check comes 30 s after start, then every 6 hours, since VoiceUp lives in the tray. An update downloads in the background, and electron-updater checks its SHA-512 against `latest.yml`. There's no signature check, because the builds are unsigned (S6.7). A failed check or download is only logged: offline is no reason to interrupt anyone, and the next check tries again. A version that isn't `x.y.z[-pre]` is refused. Once downloaded, one notification says "VoiceUp x.y.z is ready", and the tray gets **Restart to update to x.y.z**. The installer runs silently (`/S --updated`) as the last shutdown step, so an update never cuts Claude off by itself: on Quit, without starting again, or on Restart to update, starting the new version. It never runs while Windows ends the session, and waits for the next quit instead. `autoInstallOnAppQuit` is off, because it waits for Electron's `quit` event, which doesn't come after the `app.exit` that ends a shutdown. The pure rules are in `core/updates.ts`. Measured on 2026-11-09 with a renamed, installed 0.0.1 whose `app-update.yml` pointed at a local server holding 0.0.2. It checked 30 s after start, downloaded and verified 0.0.2, and on quit installed it silently in about 20 s, with no window and no restart. Restart to update differs only by `--force-run`: unit tests cover it, and `docs/manual-tests.md` 7.5 checks it for real.

**Shutdown order** (`before-quit`): unregister shortcuts → remove the tray icon → stop recording → `kill()` the PTY and wait up to 2 s → stop the worker → close the hook server → delete the per-launch hook files → start the installer of a downloaded update (S7.4) → flush logs. A watchdog force-exits after 5 s so a hung child never keeps the app alive.

**One voice command, step by step:**

```mermaid
sequenceDiagram
  participant R as Recorder
  participant W as Speech worker
  participant M as Main process
  participant O as Overlay
  participant C as Claude Code
  M->>R: 1 hotkey: recorder:start
  R->>W: 2 16 kHz frames (port)
  W->>M: 3 speechStart, level
  M->>O: 4 Listening
  Note over W: 5 VAD end, decode
  W->>M: 6 transcript
  Note over M: 7 clean text
  M->>O: 8 preview, cancel
  Note over M: 9 send gate (re-checked)
  M->>C: 10 bracketed paste + Enter
  C->>M: 11 UserPromptSubmit hook
```

The main process brokers every step: audio flows recorder to worker over a direct port, but only main decides what is shown, and step 9 re-checks Claude's state right before anything is typed.

## 4. Claude Code integration

VoiceUp drives the official interactive `claude` binary through a pseudo-terminal and learns its state only from documented hooks; it never parses the screen and never touches credentials.

### 4.1 PTY host

```ts
const claude = pty.spawn(claudePath, [
  '--settings', hookSettingsPath,
  ...(settings.claude.browserControl ? ['--chrome'] : []),
], {
  name: 'xterm-256color', cols, rows, cwd: settings.claude.projectDir,
  env: { ...childEnv(process.env), VOICEUP_HOOK_TOKEN: token },
  // ConPTY is node-pty's only Windows backend; no option needed
});
```

- **Resolve `claudePath`** in this order: `where.exe claude.exe`, `%USERPROFILE%\.local\bin\claude.exe`, then `where.exe claude.cmd`. Never use a bare `where.exe claude`: on an npm install its first hit is an extensionless shell shim that can't be spawned. A `.cmd` runs as `cmd.exe /d /s /c "<quoted line>"`, passed to `node-pty` as one string: as an array, a path with a space fails, because `/s` strips the first and last quote (found in S2.3). It uses cmd.exe's full path: `node-pty` fails with an empty "File not found" on a relative name that exists in the current folder, and an app launched from Explorer starts in System32 (found in S1.1). S1.1 checks Ctrl+C through it. Re-resolve after S6.3 installs Claude, checking the known install paths too, because the running app's PATH is stale. Dev and test builds also accept `VOICEUP_CLAUDE_CMD`, a JSON array such as `["node", "test/fake-claude.mjs"]`; packaged builds ignore it.
- **Version:** each launch runs `claude --version` first, about 60 ms on the test machine. Below `MIN_CLAUDE_VERSION` (`core/claudeVersion.ts`) it stops with `CLAUDE_TOO_OLD`. A version that can't be read is logged and doesn't block.
- **Install (S6.3):** the wizard runs Anthropic's `irm https://claude.ai/install.ps1 | iex` in PowerShell after the user clicks Install, with its output on the page. Per Anthropic's docs it puts `claude.exe` in `%USERPROFILE%\.local\bin` and doesn't change PATH, which is why the resolve order checks that folder directly. VoiceUp doesn't edit PATH either.
- **Output:** `onData` chunks are batched per 16 ms and sent to the terminal window. If the renderer reports more than 1 MB unacknowledged, call `pause()` until xterm's write callback drains it.
- **Input:** every keystroke from xterm goes through main (`term:input`) before `write()`. That is what makes prompt-dirty tracking possible (4.4).
- **Resize:** debounce 50 ms, clamp to 10–1000 columns, 5–500 rows.
- **Environment:** pass the user's environment unchanged, except that `childEnv` removes `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`. They are set only when the app itself runs under Claude Code (typically dev). S1.1 measured `claude -p` running normally with `CLAUDECODE=1` set (Claude Code 2.1.316), so a nested start is not always refused; they are still removed so the child never believes it is nested. If `ANTHROPIC_API_KEY` is set, warn (S6.4) but never strip it silently.

### 4.2 Hook configuration

Per launch, main writes `userData/run/hooks-<pid>.json` and passes it with `--settings`. User and project settings are never modified. Every hook returns an empty 200 within 5 s, so it can never block or alter Claude.

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "<SystemRoot>/System32/curl.exe",
      "args": ["-s", "-m", "2", "--noproxy", "*", "-X", "POST", "-H", "@<userData>/run/hook-header-<pid>.txt",
               "-H", "Content-Type: application/json", "--data-binary", "@-",
               "http://127.0.0.1:<port>/hooks/SessionStart"], "timeout": 5 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "http",
      "url": "http://127.0.0.1:<port>/hooks/UserPromptSubmit",
      "headers": { "X-VoiceUp-Token": "$VOICEUP_HOOK_TOKEN" },
      "allowedEnvVars": ["VOICEUP_HOOK_TOKEN"], "timeout": 5 }] }]
  }
}
```

The same `http` handler is registered for `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `Elicitation`, `ElicitationResult`, `Stop` and `StopFailure`. **`SessionEnd` is deliberately not registered.** Measured in S2.3 on the packaged app: with it, a close took 9.6 s, hit the shutdown watchdog and left the hook files behind; without it, 1.1–1.5 s and clean. The likely cause is that `pty.kill()` blocks the main process until Claude exits, while Claude waits for that same process to answer the hook. A PTY exit already means `exited`, and after `/clear` or `/resume` the next `SessionStart` decides. `SessionStart` only supports command and MCP hooks, hence `curl.exe` in exec form. The token reaches curl through a header file (curl's `-H @file`), so it never appears in a process list; that file lives in the per-user %APPDATA% folder and is deleted on quit, or at the next startup after a crash. curl runs by absolute path, so PATH can't substitute it, and with `--noproxy`, so a user's proxy settings can't swallow a loopback call.

**Blocked hooks (S2.3).** At each launch, main reads only these keys from the user, project, local and managed settings: `allowedHttpHookUrls` (merged across levels; `*` is the wildcard), `disableAllHooks` (the highest level that sets it wins) and managed `allowManagedHooksOnly`. Managed means `%ProgramFiles%\ClaudeCode\managed-settings.json` and its `managed-settings.d` folder; registry policies aren't read. If they stop our hooks running, show `HOOKS_BLOCKED`, start Claude with no `--settings`, and turn voice off. Passing them anyway would be wrong: measured on Claude Code 2.1.318, `disableAllHooks` silences every hook, while an `allowedHttpHookUrls` that excludes us lets the `SessionStart` command hook run and prints an error on Claude's screen for each http hook. After 30 s with no `SessionStart`, show the non-blocking `STARTING_SLOW` hint on the overlay; a trust prompt or login can legitimately take longer, so voice just stays blocked.

### 4.3 State reducer

A pure function in `core/state`: `reduce(state, event) → { state, effects }`. Events are hook events plus `ptyExit`, `userKey(kind)`, `sessionRestart`, `localUiSuspected`, `deliveryTimeout` and `reArm`. This table comes from the S2.1 recordings (`docs/decisions/S2.1-hook-events.md`); anything not listed moves to `unknown`, which blocks sending.

Beside the state, the reducer keeps two things. `turnActive` is true from `UserPromptSubmit` until `Stop`, `StopFailure` or an Esc. `pendingAgentPermissions` lists the background agents' `PermissionRequest`s not yet answered, oldest first. A `PermissionRequest` carries no `tool_use_id`, so the key is `agent_id` plus `tool_name`: a parallel auto-approved tool from the same agent finishing doesn't answer a prompt, unless it is the same tool, which remains possible. One entry goes on `PostToolUse` or `PostToolUseFailure` with that key, and the oldest goes on Esc, Ctrl+C or `localUiSuspected` at the prompt, since a denial fires no hook. It empties on `reArm`, `sessionRestart`, `ptyExit` and any `SessionStart` that sets `idle`.

**The invariant: while `pendingAgentPermissions` is not empty, a hook can never produce `idle` or `busy`; the state stays or becomes `awaitingPermission`.** In the table below, every "`idle`" or "`busy`" reached by a hook is subject to this. Without it, `<task-notification>` from another agent finishing, or a `Stop` from `unknown`, would clear an open prompt. To get out of `awaitingPermission` with nothing on screen, such as after stopping an agent with its own keys, press Esc in the terminal, once per prompt, then re-arm.

| From | Event | To |
| --- | --- | --- |
| any | `SessionStart` with source `startup`, `resume` or `clear` | `idle` |
| any | `SessionStart` with source `compact` or `fork` | unchanged: auto-compaction can fire mid-turn |
| `idle` | `UserPromptSubmit` | `busy` |
| `unknown` | `UserPromptSubmit` | `busy` |
| `busy` | `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure` | `busy` (no change) |
| `idle`, `unknown`, `awaitingInput` | `PreToolUse`, `PostToolUse`, `PostToolUseFailure` carrying `agent_id` (subagent or background agent) | unchanged |
| `idle`, `busy`, `awaitingPermission`, `unknown` | `PermissionRequest`, `Notification` matcher `permission_prompt` | `awaitingPermission`; with `agent_id`, also add it to `pendingAgentPermissions` |
| `awaitingPermission` | `PostToolUse`, `PostToolUseFailure` or `PreToolUse` with no `agent_id` | `busy` |
| `awaitingPermission` | `PostToolUse` or `PostToolUseFailure` matching a pending entry | remove it; if none are left, `busy` when `turnActive`, otherwise `idle`; if some are left, unchanged |
| `awaitingPermission` | `PreToolUse` carrying `agent_id`, or a `PostToolUse` or `PostToolUseFailure` matching no pending entry | unchanged: an agent working doesn't answer the prompt |
| `awaitingPermission` | `Stop` with `pendingAgentPermissions` not empty | unchanged: a background agent's prompt is still open. **Getting this wrong lets voice text approve it** (S2.1) |
| `busy`, `awaitingPermission` | `Stop` with `pendingAgentPermissions` empty | `idle` |
| `awaitingPermission` | `UserPromptSubmit` | `busy`, after a denial that fired no hook |
| `awaitingPermission` | `localUiSuspected` (Enter with no hook within about 1 s) | `unknown`: it was a denial, or a slow tool, and no hook can say which |
| `busy` | `StopFailure` | `idle` + error effect |
| any live state | `Elicitation`, `Notification` matcher `elicitation_dialog` or `elicitation_url_dialog` | `awaitingInput` |
| `awaitingInput` | `ElicitationResult` | `busy` |
| `idle`, `unknown` | `Stop`, `Notification` matcher `idle_prompt` | `idle` |
| any | `Notification` with an allowlisted harmless type (below) | unchanged |
| `busy`, `awaitingPermission`, `awaitingInput` | `userKey(Esc or Ctrl+C)` | `unknown` |
| `idle` | `userKey(Esc)` (double-Esc opens a menu) | `unknown` |
| any | any other `userKey` | unchanged; feeds the prompt-dirty tracker (§4.4) |
| `idle` | `localUiSuspected` (§4.4) | `unknown` |
| any | `deliveryTimeout` (§4.5) | `unknown` |
| `unknown` | `reArm` | `idle`, with the prompt counted as clean |
| any | `ptyExit` | `exited`. `SessionEnd` isn't registered (§4.2), so it arrives only as an unexpected event |
| `exited` | anything but `sessionRestart` | `exited`: a late hook must not offer "Re-arm voice" on a dead session |
| any | `sessionRestart` | `starting` |

**Allowlisted notification types:** `auth_success`, `agent_completed`, `elicitation_complete`, `elicitation_response`, `quota_auto_resume_fired`, `quota_auto_resume_stale`, `quota_auto_resume_disabled`, `plugin_notification`. Any other type not in the table, including `agent_needs_input` and future values, moves to `unknown`. `permission_prompt` only arrives after the prompt has waited about six seconds, so `PermissionRequest` is the primary signal.

**Leaving `unknown`.** `Stop` does not run after a user interrupt, and a denied permission fires nothing at all (S2.1), so an Esc must not wait for either. `unknown` ends through a later turn (`UserPromptSubmit`, then `Stop`) or the manual "Re-arm voice" action in the status bar, where the user confirms that the main prompt is ready, so re-arm is the normal way back after an Esc. `idle_prompt` also ends it, but S2.1 saw it only after a normal `Stop`, 60 s later, and not within 75 s of an Esc. It never ends on a timer. Manual `/compact` also lands here: it fires no `UserPromptSubmit` or `Stop`, its Enter raises `localUiSuspected`, and `SessionStart(compact)` leaves the state unchanged. So does an Enter on an empty prompt, which is pessimistic by design (§4.4).

The state lives in `core/state/tracker.ts`, which holds the reducer's context and raises `localUiSuspected`: an Enter while `idle` or `awaitingPermission` starts a 1 s wait that any change of state, or a `SessionStart`, answers.

### 4.4 Send gate and prompt-dirty tracking

`gate({ state, promptDirty, deliveryPending, queueLength, queueEnabled, maxQueue }) → send | queue | block(reason)`, in `core/gate/gate.ts`. While `deliveryPending` is true (text written, `UserPromptSubmit` not yet seen), `idle` is treated like `busy`, so two sends can never overlap. Nothing calls it until S5.4.

| State | Prompt clean | Prompt has typed text |
| --- | --- | --- |
| `idle` | send | block: "You have unsent text" |
| `busy` | queue if enabled and not full, else block | queue (sent only once clean) |
| `awaitingPermission`, `awaitingInput` | block: "Claude is waiting for you" | block |
| `starting`, `exited`, `unknown` | block with the state name | block |

`promptDirty` is an allowlist. While `idle`, terminal input leaves it unchanged only if it is a recognized harmless sequence (focus reports, mouse reports, scrolling). Everything else sets it, including printable keys, paste, Backspace, Delete, Up/Down history recall and any unrecognized escape sequence. It is tracked in `core/state/promptDirty.ts`, while `idle`, `busy` or `unknown`, since typing waits in the prompt during a turn; keys at a permission prompt or dialog don't reach it. Claude's own UI shortcuts count as harmless too: Shift+Tab, Ctrl+O and Ctrl+T. Found in daily use: Shift+Tab alone blocked voice with "You have unsent text". Right and Tab stay on the dirty side, since they can accept a grey suggestion into the prompt. A suggestion that is only showing isn't text, and doesn't count. It resets on `UserPromptSubmit`, unless the prompt is Claude's own `<task-notification>`, a `SessionStart` that returns to `idle` other than `compact` or `fork`, Ctrl+C at the main prompt, session restart, and re-arm, where the user says the prompt is ready: `/model` and `/login` fire no hook, so nothing else could clear their text. Enter alone does not reset it: Enter with no `UserPromptSubmit` or `SessionStart` within about 1 s raises `localUiSuspected`, because it may have opened a local menu that no hook reports. S2.1 measured Enter to `UserPromptSubmit` at about 30–80 ms, and no menu fired a hook. S5.3 saw up to 4.3 s, so a slow one can show `unknown` briefly, until its `UserPromptSubmit` moves it to `busy`. Pasted text was harmless in every menu tried, but the Enter that follows it acts on the menu, which is why the gate must hold. It is deliberately pessimistic: a false "dirty" only blocks a voice send, it never loses typed text.

### 4.5 Input injection

Every value here was measured in S5.3 (`docs/decisions/S5.3-input-injection.md`). They come from how Claude reads its input and aren't documented, so re-measure on a Claude upgrade.

1. Sanitize: remove control characters and ESC, since a paste end marker in the text would break out of the paste; collapse newlines to spaces; trim. If it starts with `/` or `!`, put a space in front: otherwise it runs as a command or in a shell.
2. Over 900 characters, block with `TRANSCRIPT_TOO_LONG`. **Never cut it:** past about 1 KB, Claude's input loses the start of the text and submits the rest, and sending in pieces doesn't help.
3. Re-run the gate immediately before writing, because the state can change during the preview. Set `deliveryPending`.
4. Write `ESC[200~` + text + `ESC[201~`, then `\r` as a separate write 250 ms later. In one write, Enter is swallowed; at 30 ms it was still lost 2 times in 22. Just before Enter, check again that Claude is `idle` with a clean prompt: Enter would answer a prompt that opened in the gap. If not, skip it and treat the delivery as unconfirmed. A window of milliseconds between that check and Claude reading the key remains, which no hook can close.
5. Expect `UserPromptSubmit` within 10 s, then clear `deliveryPending`. It usually takes under 100 ms, but reached 4.3 s. If it doesn't arrive, clear it, raise `deliveryTimeout` and show `DELIVERY_UNCONFIRMED`: a lost Enter leaves the text in Claude's prompt, so the prompt counts as dirty. Never press Enter again: if the first was only slow, a second could answer whatever appeared next.
6. Check the prompt contains the text; from about 900 characters Claude wraps it in `<pasted_content>`. If it doesn't, press Esc to interrupt and show `DELIVERY_GARBLED`. A prompt that is a Claude tag isn't a delivery at all: a finished background agent starts its own turn with `<task-notification>` (S2.1). Only prompts starting with a tag other than `pasted_content` count as this.

**Preview controls.** The overlay is click-through and never takes focus, so it has no buttons. During a preview (`core/preview.ts`), Esc (a global shortcut held only while recording, previewing or holding a blocked transcript) cancels and the hotkey sends at once, except in the first 300 ms of the preview, when it is ignored so a late cancel press can't send. A press never starts a new recording while a preview shows. Esc works from the first moment. The countdown is 2.5 s + `previewMs` for each word, 0.3 s by default, from 3.5 s to 15 s. Noticing the box and deciding take the same time at any length, so they are a fixed base (a judgement, not a measurement). 0.3 s per word is 200 words a minute, between adults' silent non-fiction reading at 238 and reading aloud at 183 (Brysbaert 2019). The 15 s limit is about what the box shows in 3 lines. A flat 1 s and 3 s were too short to read, and 1 s and 0.7 s per word were too long for long messages, all in Antonio's use. No study answers this directly, so daily use decides. The hotkey sends sooner, and a very long command can send before all of it has been read. A `previewMs` of 0 sends with no preview, unless always-confirm is on. While transcribing, the hotkey cancels. In always-confirm mode the preview waits for one of those two keys; a global Enter shortcut is never registered, because it would steal Enter from every other app.

**Blocked transcripts.** When the gate blocks, the last transcript stays in memory for up to 30 s, counted from when it was first blocked, and is never written to disk. The overlay shows the reason; the hotkey retries through the gate and Esc discards it. A hotkey press never starts a new recording while one is held. With queueing off or the queue full, text spoken while Claude works is held like this.

**Queue.** Text spoken while Claude works waits in memory, up to `maxQueue` items, shown in the status bar with a button to remove each. Items count as a pending delivery, so new text can't overtake them. When Claude's state or the prompt changes, the next item goes if the gate says `send`, after 300 ms, since `Stop` fires while the turn is still ending on screen, and the gate is asked again at that point. One goes at a time: the next waits for the following `idle`. It stays put through `unknown`, a permission prompt or typed text, so a failed delivery stops the queue until the user deals with it. A new session clears it, because those commands were meant for the old one.

### 4.6 Showing the browser

`core/browserFollow.ts` watches hooks for a finished tool named `mcp__claude-in-chrome__*`. It answers yes once per command, and arms again on `UserPromptSubmit` or `SessionStart`. It uses `PostToolUse`, not `PreToolUse`, and waits during `awaitingPermission` and `awaitingInput`, so the browser, which takes the keyboard, never covers a prompt that needs an answer. `main/browser/showBrowser.ts` then runs a fixed PowerShell script by absolute path: it picks the browser's topmost titled window and calls `SetForegroundWindow`. Only process names from its own table reach the script. The hook has already been answered by then, so this can't affect Claude. Findings are in decision note S6.10.

## 5. Speech pipeline

One hotkey press produces exactly one recording, one VAD segment and one transcript, tagged with a `recordingId` so late results from a cancelled recording are dropped.

### 5.1 Capture (recorder window)

- `getUserMedia({ audio: { deviceId, channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } })`. The mic opens only while recording, so the Windows mic indicator is honest.
- `new AudioContext({ sampleRate: 16000 })` lets Chromium resample; an AudioWorklet emits `Float32Array` frames of 512 samples (32 ms, Silero's window at 16 kHz).
- Frames go to the worker over a `MessagePort` as copies, not transferables: a transferred `ArrayBuffer` reaches a `utilityProcess` as `null` (measured in S3.2). The worker reports a frame it can't use, because a silent drop looks like a recording that never ends. Main wires the port once: `MessageChannelMain` → `port1` to the recorder (`webContents.postMessage`), `port2` to the worker (`utilityProcess.postMessage`).
- The overlay shows "Listening" only after the first frame arrives, so the 150 ms budget is measured against real audio, not intent.

### 5.2 Voice activity detection (worker)

Verified 2026-10-26 against `sherpa-onnx-node` 2.0.0 (its `types.js`) and a real run on Electron 45.0.0 inside a `utilityProcess`. Pin `sherpa-onnx-node` to an exact version; 2.0.0 is a new major.

```ts
const vad = new sherpa.Vad({
  sileroVad: {
    model: sileroPath, threshold: 0.5, windowSize: 512,
    minSilenceDuration: s.endSilenceSec,   // 1.2 default
    minSpeechDuration: s.minSpeechSec,     // 0.25 default
    maxSpeechDuration: s.maxRecordingSec,  // 60 default
  },
  sampleRate: 16000, numThreads: 1, provider: 'cpu', debug: false,
}, s.maxRecordingSec + 10 /* buffer seconds, must exceed the longest recording */);

vad.acceptWaveform(frame);
if (vad.isDetected() && !started) emit({ type: 'speechStart', recordingId });
while (!vad.isEmpty()) {
  const seg = vad.front(false);   // false = copy; Electron forbids external buffers
  vad.pop();
  finish(seg.samples);            // first segment ends this recording
}
```

A "no speech" timer (default 8 s) counts from the last speech heard and cancels a recording with nothing to transcribe, including one where a click started speech and the VAD then rejected it as too short (found in S3.3). End of speech is the VAD's minimum silence, which starts only after speech is detected; the VAD also enforces the max length. All of these come from `settings.json`. The settings screen (S6.6) changes silence and maximum length, which restart the worker between recordings.

### 5.3 Recognition (worker)

```ts
const rec = new sherpa.OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    transducer: { encoder, decoder, joiner }, tokens,
    modelType: 'nemo_transducer',
    numThreads: Math.max(1, Math.min(4, os.availableParallelism() - 1)),
    provider: 'cpu', debug: false,
  },
  decodingMethod: 'greedy_search',
});
const stream = rec.createStream();
stream.acceptWaveform({ sampleRate: 16000, samples });
const { text } = await rec.decodeAsync(stream);   // non-blocking; same text as decode()
```

Moonshine base:

```ts
modelConfig: {
  moonshine: { preprocessor: 'preprocess.onnx', encoder: 'encode.int8.onnx',
               uncachedDecoder: 'uncached_decode.int8.onnx', cachedDecoder: 'cached_decode.int8.onnx' },
  tokens: 'tokens.txt', numThreads, provider: 'cpu', debug: false,
}
```

- Load the recognizer with `await sherpa.OfflineRecognizer.createAsync(config)` so the worker stays responsive to `cancel` while the 650 MB Parakeet encoder loads.
- `decodeAsync` keeps the worker's event loop free, but the worker still lives in a `utilityProcess` (native crash isolation, memory). Main keeps a timeout of max(10 s, half the clip length) that kills and restarts a stuck worker; a flat 10 s could kill a legitimate 60 s Parakeet decode at the measured 1-thread speed (RTF 0.17).
- External buffers: in Electron, `vad.front()` and `readWave(path)` with the default argument throw `External buffers are not allowed`; `front(false)` and `readWave(path, false)` work. Plain Node accepts both, so only an Electron test catches it.
- Measured on the real target in S4.1 (Ryzen 5 3600, 4 threads, 2.4 s median spoken command): Moonshine 108 ms, Whisper base.en 286 ms, Parakeet 240 ms. Numbers are in `docs/decisions/S4.1-speech-engine.md`.
- Long clips, measured in S4.4 (stitched recordings, Moonshine, same PC): about 0.4 s for 11 s, 1.8 s for 30 s, 3.5 s for 47 s, all complete. At about 60 s Moonshine degrades: one clip lost text and two fell into repeating loops, taking over 10 s. Parakeet stayed clean at every length. One live 11 s clip came back empty in 161 ms and did not repeat in two later long tries; its audio was not kept, so the cause is unknown.
- Earlier spike timings (2 vCPU Linux container, 5.9 s clip, `numThreads: 4`): Parakeet load 2.2 s, decode 1.8 s; Moonshine base load 1.3 s, decode 0.6–0.8 s. Both transcribed the clip correctly. Real numbers come from the S4.1 benchmark on the reference laptops.

### 5.4 Model manager (main)

Models are listed in a bundled `resources/models.json`, pinned per app version:

```json
[
  {
    "id": "parakeet-tdt-0.6b-v2-int8",
    "type": "nemo_transducer",
    "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
    "sha256": "157c157bc51155e03e37d2466522a3a737dd9c72bb25f36eb18912964161e1ad",
    "bytes": 482468385,
    "dir": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
    "files": { "encoder": "encoder.int8.onnx", "decoder": "decoder.int8.onnx", "joiner": "joiner.int8.onnx", "tokens": "tokens.txt" }
  },
  {
    "id": "moonshine-base-en",
    "type": "moonshine",
    "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-moonshine-base-en-int8.tar.bz2",
    "sha256": "21870cecaa2e44e4e2bf63e02d1072bed183ccd10284871353bd9d24dad14e5e",
    "bytes": 250807309,
    "dir": "sherpa-onnx-moonshine-base-en-int8",
    "files": { "preprocessor": "preprocess.onnx", "encoder": "encode.int8.onnx", "uncachedDecoder": "uncached_decode.int8.onnx", "cachedDecoder": "cached_decode.int8.onnx", "tokens": "tokens.txt" }
  }
]
```

Values measured 2026-10-26 from the downloaded archives. Unpacked: Parakeet about 661 MB (encoder 652 MB), Moonshine about 287 MB. Each archive extracts into the `dir` folder and also contains `test_wavs/`, which the extractor skips.

- Download to `userData/models/<id>.partial` with HTTP `Range` resume, through Electron's `net.fetch` so the system proxy applies. Hash the finished file, not the stream, so a resumed download is covered from its first byte. On mismatch delete and report `MODEL_CORRUPT`; a failed download keeps the partial file and reports `MODEL_DOWNLOAD_FAILED`.
- Extract to `userData/models/<id>.tmp`, then rename atomically to `userData/models/<id>`. The extractor is `unbzip2-stream` 1.4.3 with `tar-stream` 3.2.2, in main, writing only the files the manifest names. Measured in S4.3 on the real Moonshine archive: 40 s, peak memory 133 MB, worst main-process stall 107 ms, and every file byte-identical. It can't be the system `tar.exe`: S4.1 measured it deadlocking, because it has no built-in bzip2 and shells out to one that a friend's PC may not have. Git's `tar` took 73 s for Moonshine and 158 s for Parakeet.
- The settings screen (S6.6) chooses the model, shows its download and retries a failed one; the wizard (S6.5) downloads the default. Progress also shows in the terminal window's title and taskbar button, and a change of model restarts the worker. The `settings:*` channels carry it, so the planned `models:*` channels were not needed.
- On startup, check presence and size of each file only; the full hash runs once, at download.
- `silero_vad.onnx` (643,854 bytes, sha256 `9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6`, from the same `asr-models` release) ships in `resources/` and is never downloaded.

### 5.5 Text cleaning (core)

A pure `clean(text, minWords) → string | null`, in `core/text/clean.ts`: trim and collapse whitespace; strip control and format characters; remove bracketed tags (`[BLANK_AUDIO]`, `<unk>`, music notes, and up to three words in parentheses such as `(music)`, since a longer aside is speech); collapse any token repeated 4 or more times in a row, ignoring case and surrounding punctuation; return `null` below `minWords` (default 1), where only tokens with a letter or digit count as words. Fixture-tested. A repeated phrase isn't collapsed, so Moonshine's loops on clips near 60 s get through.

## 6. Interfaces

Every boundary has one zod schema in `shared/`, imported by both sides; nothing crosses a process boundary unparsed.

### 6.1 IPC channels

| Channel | Direction | Payload | Windows |
| --- | --- | --- | --- |
| `term:data` | main → renderer | string, batched per 16 ms | terminal |
| `term:input` | renderer → main | string, ≤ 64 KB | terminal |
| `term:resize` | renderer → main | `{ cols, rows }`, clamped | terminal |
| `term:ack` | renderer → main | bytes written (flow control) | terminal |
| `state:changed` | main → renderer | `{ state, label, detail, color, canReArm, queue: [{ id, preview }] }`, drawn as sent so the status bar and tray can't disagree | terminal; overlay and settings from their stories |
| `queue:cancel` | renderer → main | `{ id }`; an id already gone is ignored | terminal |
| `state:get` | invoke | → the same, or `null`; for a page that loads after a change | terminal |
| `overlay:show` | main → renderer | union on `phase`: `listening{level}`, `transcribing`, `preview{text, countdownMs}` (`countdownMs` is `null` in always-confirm mode), `blocked{reason}`, `error{code, message}`, `hidden` | overlay |
| `overlay:sound` | main → renderer | `start` or `stop`; generated tones, off with `ui.sounds` | overlay |
| `recorder:start` / `recorder:stop` | main → renderer | `{ recordingId, deviceId }` / `{ recordingId }` | recorder |
| `recorder:error` | renderer → main | `{ recordingId, code }`; `code` is `MIC_DENIED`, `MIC_MISSING` or `MIC_FAILED` | recorder |
| `settings:get` / `settings:set` / `settings:reset` / `settings:retryModel` | invoke | `{}`, or for `set` only the screen's changed fields (`SettingsChange`: hotkey, micDeviceId, modelId, endSilenceSec, maxRecordingSec, previewMs, queue, sounds, notifications, startWithWindows, browserControl, phoneConnection, phoneBitrateKbps, logLevel) → `{ ok, data: { values, microphones, models, model, hotkeyOn, canStartWithWindows, remote: { pcId, phoneServerUrl, status } }, errors? }`. Main checks the result against the full schema and refuses out-of-range values per field. A new hotkey is registered before the old one is released, and the old one stays if that fails. Reset changes only these fields, except `browserControl`, which it keeps. A change to `browserControl` applies at Claude's next start | settings |
| `settings:changed` | main → renderer | the same view, after a change made elsewhere, a download or a new microphone | settings |
| `wizard:get` / `wizard:next` / `wizard:back` / `wizard:claudeCheck` / `wizard:claudeInstall` / `wizard:chooseFolder` / `wizard:testClaude` / `wizard:restartClaude` / `wizard:retryModel` / `wizard:skipMicTest` / `wizard:chromeCheck` / `wizard:chromeConfirm` / `wizard:chromeTest`, and `wizard:chromeOpen` with `{ browser: 'chrome' | 'brave' }` | invoke | `{}` → `{ ok: true, data: { steps: [{ id, title, detail, done }], index, claude, folder, signIn, apiKeyWarning, chrome, browserTest, model, mic, canContinue } }` or `{ ok: false, code: 'WIZARD_REFUSED' }`. The page can only read and move through its steps, ask for the fixed install, open the folder picker, send the fixed test prompt, restart Claude and open the fixed Web Store page in a browser the check found. It can't choose what runs, supply a path or an address, or choose the prompt's text. Main refuses `next` when `canContinue` is false. A step that needs a setting gets its own narrow channel with its story, not `settings:set` | wizard |
| `wizard:changed` / `wizard:output` | main → renderer | the same view / installer text with terminal codes removed, never logged | wizard |
| `settings:copyPcId` | renderer → main | `{}`; main copies the PC ID to the clipboard | settings |
| `remote:command` | main → renderer | `{ kind: 'start' \| 'restartIce' \| 'close', sessionId }` or `{ kind: 'signal', event: 'sdp:answer' \| 'ice', payload }`, the payload already checked against §9.2 | remote |
| `remote:signalOut` | renderer → main | `{ event: 'sdp:offer' \| 'ice', payload }`, checked against §9.2 and dropped unless its `session_id` is the running session | remote |
| `remote:report` | renderer → main | `{ kind: 'state', sessionId, state }`, `{ kind: 'channel', sessionId, open }`, `{ kind: 'route', sessionId, local, remote, protocol }` (candidate types only) or `{ kind: 'error', sessionId, code }` | remote |
| `recorder:devices` | renderer → main | `[{ deviceId, label }]`; the recorder enumerates, at load and on a device change, and main lists them on the settings screen (S6.6) | recorder |
| `app:openLogs` | invoke | none | settings |
| `recorder:port` | main → renderer | a `MessagePort` for frames to the worker; sent again after a worker restart | recorder |
| `state:rearm` | renderer → main | `{}`; ignored unless the state is `unknown` | terminal |
| `session:exited` | main → renderer | `{ title, detail, action, command \| null, exitCode \| null }`; `null` exit code means Claude never started | terminal |
| `clipboard:write` | renderer → main | string, ≤ 10 MB | terminal |
| `clipboard:read` | invoke | → string | terminal |
| `link:open` | renderer → main | `{ url }`, ≤ 2048 chars; only `https:` opens | terminal |
| `term:contextMenu` | renderer → main | `{ hasSelection }`; main shows the native menu | terminal |
| `term:menuAction` | main → renderer | `copy` or `paste`, chosen in that menu | terminal |
| `term:fontSize` | main → renderer | number, after a change | terminal |
| `settings:fontSize` | invoke | → number; the saved size | terminal |
| `session:restart` | renderer → main | `{}`; restarts Claude in the saved folder; a second request during a restart joins it | terminal |

Rules for every handler: `validateSender(event)` checks that the sending frame's origin is `app://` and that the window id is in the channel's allowlist; then `schema.parse`. A failed check logs at `warn` and drops the message. Each preload exposes only its own window's channels as named functions, never `ipcRenderer` itself. Payloads are objects, except the high-frequency `term:*` stream channels, which may carry a bare string or number. Main clamps `term:resize` values rather than rejecting them.

### 6.2 Worker messages

| Message | Direction | Payload |
| --- | --- | --- |
| `init` | main → worker | `{ modelId, modelPaths, sileroPath, vad: {...}, numThreads }`; `modelId` and `modelPaths` are null until a model is downloaded, and a finished recording then reports `MODEL_MISSING` |
| `start` / `stop` / `cancel` | main → worker | `{ recordingId }` |
| `ready` | worker → main | `{ modelId, loadMs }` |
| `speechStart` | worker → main | `{ recordingId }` |
| `level` | worker → main | `{ recordingId, rms }`, at most 20 per second |
| `speechEnd` | worker → main | `{ recordingId, durationMs }` |
| `transcript` | worker → main | `{ recordingId, text, decodeMs }` |
| `error` | worker → main | `{ recordingId?, code, message }`; `code` is `NO_SPEECH`, `MODEL_MISSING` or `WORKER_ERROR` |

### 6.3 Hook HTTP API

`POST /hooks/{EventName}` on `127.0.0.1:<random port>`, header `X-VoiceUp-Token`, body = Claude Code's hook JSON (limit 1 MB).

- Token compared with `crypto.timingSafeEqual`; mismatch → 401 and a `warn` log.
- After a valid token, **always 200 with an empty body**, even for an unparseable body, an unknown event, a wrong path or method, or a body over the limit. A non-2xx would show a hook-error notice inside Claude Code; the problem is logged on our side instead, and reaches the state machine as an unexpected message, which moves the state to `unknown`.
- Parsed fields (`shared/hooks.ts`): `hook_event_name`, which must match the URL, optional `session_id` and `agent_id`, `source` on `SessionStart`, `reason` on `SessionEnd`, `notification_type` on `Notification`, optional `prompt` on `UserPromptSubmit` and optional `background_tasks` on `Stop`. On `PostToolUse` for `mcp__claude-in-chrome__navigate`, only `navigated: true` is kept, when its answer starts "Navigated to ". The rest of `tool_response` is dropped at the parse. Treat `notification_type` as an open string, not an enum: values outside §4.3 and its allowlist move the state to `unknown`. All other fields are dropped at the parse. Logs carry event names only, even at `debug`, because a body can contain prompts and tool input.

### 6.4 Settings schema

```ts
export const Settings = z.object({
  version: z.literal(1),
  hotkey: z.string().default('Control+Shift+Space'),  // Ctrl+Alt = AltGr on HR layouts
  micDeviceId: z.string().nullable().default(null),
  speech: z.object({
    modelId: z.enum(['auto', 'parakeet-tdt-0.6b-v2-int8', 'moonshine-base-en']).default('auto'),  // auto: Moonshine (S4.1)
    endSilenceSec: z.number().min(0.5).max(3).default(1.2),
    minSpeechSec: z.number().min(0.1).max(1).default(0.25),
    maxRecordingSec: z.number().min(5).max(120).default(60),
    noSpeechTimeoutSec: z.number().min(3).max(30).default(8),
    minWords: z.number().int().min(1).max(5).default(1),
  }).prefault({}),
  delivery: z.object({
    previewMs: z.number().int().min(0).max(5000).default(300),  // for each word, on top of 2.5 s; 3.5 s to 15 s in all
    alwaysConfirm: z.boolean().default(false),
    queue: z.boolean().default(true),
    maxQueue: z.number().int().min(1).max(5).default(3),
  }).prefault({}),
  claude: z.object({
    projectDir: z.string().nullable().default(null),
    browserControl: z.boolean().default(false),
    showBrowser: z.enum(['off', 'brave', 'chrome', 'edge']).default('off'),  // decision note S6.10
  }).prefault({}),
  ui: z.object({
    fontSize: z.number().int().min(8).max(32).default(14),
    sounds: z.boolean().default(true),
    notifications: z.boolean().default(true),  // only while the window isn't focused
    startWithWindows: z.boolean().default(false),
  }).prefault({}),
  wizard: z.object({
    done: z.boolean().default(true),  // a brand-new file says false; a file without this section predates the wizard
    completed: z.array(z.string().max(64)).max(64).default([]),  // strings, so another version's step can't invalidate the file
  }).prefault({}),
  remote: z.object({  // S10.2
    enabled: z.boolean().default(false),
    serverUrl: z.string().regex(/^wss?:\/\/[^/?#@\s]+$/).default('ws://127.0.0.1:4000'),
    pcId: z.string().regex(/^[A-Za-z0-9_-]{22}$/).nullable().default(null),  // made once by main
    maxBitrateKbps: z.number().int().min(500).max(2500).multipleOf(250).default(1500),  // S10.3
  }).prefault({}),
  logLevel: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
});
```

`migrate(raw)` upgrades by `version`, strips unknown keys and fills defaults. `.prefault({})` makes zod 4 parse a missing section as `{}`, so its field defaults apply. An unreadable file is renamed to `settings.bad-<timestamp>.json` and replaced with defaults; a file counts as unreadable if it is not valid JSON, has no upgrade path for its `version`, or holds any invalid value. If it cannot be renamed, it is kept and defaults apply for that run only. The app never fails to start over settings. Writes go to a temp file and are renamed atomically.

### 6.5 Error codes

| Code | Trigger | User sees | Recovery |
| --- | --- | --- | --- |
| `MIC_DENIED` | `NotAllowedError` | "Windows is blocking the microphone" | button opens `ms-settings:privacy-microphone` |
| `MIC_MISSING` | `NotFoundError`, or the track ends mid-recording because the device was unplugged | "No microphone found" | device picker |
| `HOTKEY_TAKEN` | `register()` returns false, or the combination is invalid | "Hotkey taken, pick another" | close the other app, or choose another in Settings |
| `MODEL_MISSING`, `MODEL_CORRUPT` | file absent; hash mismatch or an archive that won't unpack | "Speech model needs downloading" | Speech model > Retry download; a button from S6.5 |
| `MODEL_DOWNLOAD_FAILED` | no connection, an HTTP error, or the disk filling up | "Speech model download failed" | Speech model > Retry download, which resumes |
| `WORKER_ERROR` | the worker reports a failure it survived, such as a failed decode, or it crashes during a recording | "Speech engine had a problem" | press the hotkey again |
| `WORKER_CRASHED` | worker exit ≠ 0 three times in 60 s, and again at each hotkey press after that, without opening the mic | "Speech engine stopped" | restart VoiceUp, logs link; a restart button from S6.5 |
| `APP_START_FAILED` | a package fails to load, or an uncaught exception in main | "VoiceUp could not start" and the error | reinstall; the app exits 1 and never lingers without a window |
| `NO_PROJECT_FOLDER` | the folder picker is cancelled with no saved folder | "No project folder chosen" | File > Change folder |
| `CLAUDE_NOT_FOUND` | no binary | "Claude Code isn't installed" and the official install command (S1.5; S6.3 replaces it with the guided step) | copy the command, install, Check again |
| `CLAUDE_EXITED` | PTY exit | exit code + "Restart session" | restart |
| `HOOKS_BLOCKED` | `allowedHttpHookUrls` excludes us, `disableAllHooks` or `allowManagedHooksOnly` applies | "Your Claude settings block VoiceUp's status hooks", naming the setting | docs link; voice disabled, and a hotkey press repeats it without opening the mic |
| `TRANSCRIPT_TOO_LONG` | over 900 characters after cleaning | "That was too long to send safely" | say it in shorter parts; nothing is sent |
| `DELIVERY_GARBLED` | the submitted prompt doesn't contain the text | "Claude received something different" | Claude is interrupted; check what it got before going on |
| `HOOKS_FAILED` | the hook server or its files can't be set up | "VoiceUp's status hooks could not start" | restart VoiceUp; voice disabled |
| `STARTING_SLOW` | 30 s in `starting` | "Waiting for Claude to start" | finish any prompt in the terminal, otherwise check the hooks |
| `CLAUDE_TOO_OLD` | `claude --version` below `MIN_CLAUDE_VERSION` | "Claude Code needs updating" | shows `claude update`, then Check again |
| `CLAUDE_NOT_LOGGED_IN` | sign-in step incomplete, or `StopFailure` with an authentication error (an `error` containing "auth") | "Claude isn't signed in" | type `/login` in the terminal and sign in |
| `CLAUDE_TURN_FAILED` | any other `StopFailure` once set up, such as no connection or a rate limit (S7.2) | "Claude couldn’t answer" | read Claude's own message in the terminal; if offline, reconnect and say it again |
| `BROWSER_NOT_CONNECTED` | the wizard's browser test ended without a page opened (S6.9) | "Claude couldn’t use your browser" | open Chrome or Brave with the extension on and signed in to the same account, then `/chrome` → Reconnect extension, or restart the browser and Claude, and test again |
| `API_KEY_SET` | `ANTHROPIC_API_KEY` in the environment | "An API key overrides your subscription and bills the API" | explains how to remove it; continue allowed |
| `CHROME_NOT_DETECTED` | once set up, a Claude in Chrome tool answers "Browser extension is not connected" (recorded in S6.9) | "Claude can’t reach your browser" | restart the browser and Claude, or `/chrome` → Reconnect |
| `NO_SPEECH` | "no speech" timer expires | "Didn't hear anything" | press the hotkey again; check the mic |
| `VOICE_BUSY` | the hotkey is pressed while a phone clip is being recorded or transcribed (S12.3) | "Your phone’s command is being handled" | wait a moment, press the hotkey again |
| `TRANSCRIPT_DROPPED` | cleaner returns `null` | "Nothing usable was heard" | press the hotkey again |
| `TRANSCRIBE_TIMEOUT` | decode exceeds the timeout (§5.3) | "Transcription took too long" | worker restarts; try again |
| `GATE_BLOCKED` | gate returns block | the reason text | none needed |
| `DELIVERY_UNCONFIRMED` | no `UserPromptSubmit` in 10 s, or the state changed in the gap before Enter | "Your command may not have been sent" | check the terminal: press Enter, or Ctrl+C to clear it |

User-facing text lives in one `messages.ts` table keyed by code; logs always carry the code.

### 6.6 Failure matrix (S7.2)

What each failure does, and the test that proves it. Failures Claude reports through its hooks (`core/failureNotices.ts`) show in the voice overlay at most once per command, and only once set up: during setup the wizard explains its own tests. None of them changes Claude's state, so voice keeps working after them.

| Failure | Code | What the user sees and does | Tested by |
| --- | --- | --- | --- |
| Mic missing, or unplugged mid-recording | `MIC_MISSING` | overlay notice; connect one and press the hotkey | `recording.test.ts` "ends the recording when the microphone is unplugged" |
| Mic denied by Windows | `MIC_DENIED` | overlay notice; the privacy setting to turn on; the wizard's button opens it | `recording.test.ts` "shows a microphone error"; `wizard.test.ts` |
| Hotkey taken | `HOTKEY_TAKEN` | message box with the combination; close the other app or choose another in Settings | `hotkey.test.ts` "tells the user, with the combination and what to do next"; `listening.test.ts` |
| Model missing or corrupt | `MODEL_MISSING`, `MODEL_CORRUPT` | overlay notice; Speech model > Retry download | `speechEngine.test.ts`; `model-manager.test.ts` "reports a wrong checksum, deletes the file, and installs nothing"; `controller.test.ts` |
| Engine crash | `WORKER_CRASHED` (`WORKER_ERROR` for one it survives) | overlay notice; the mic never opens; restart VoiceUp | `recording.test.ts` "does not open the mic when no worker is left" |
| Claude not installed | `CLAUDE_NOT_FOUND` | the install command in the terminal, or the wizard's install step; Check again | `session.test.ts` "shows the official install command instead of a blank terminal"; `wizard.e2e.ts` |
| Claude not logged in | `CLAUDE_NOT_LOGGED_IN` | in setup, the sign-in step; later, overlay notice; `/login` in the terminal | `signInStep.test.ts` "says Claude is not signed in on an authentication failure"; `failureNotices.test.ts`; `failures.e2e.ts` |
| Claude exits | `CLAUDE_EXITED` | exit code and Restart session in the terminal | `session.test.ts` "tells the window, with the exit code and a next step" |
| Claude too old | `CLAUDE_TOO_OLD` | `claude update` and Check again; not started | `session.test.ts` "when Claude Code is too old"; `wizard.e2e.ts` |
| Hooks blocked | `HOOKS_BLOCKED` | message box naming the setting; voice off, and the hotkey repeats it without opening the mic | `link.test.ts` "passes no hooks, reports it and turns voice off"; `recording.test.ts` "says why, without opening the mic" |
| `ANTHROPIC_API_KEY` set | `API_KEY_SET` | warning in the wizard's sign-in step; continuing is allowed | `wizard.test.ts` "warns about an API key without blocking, and never carries the key"; `wizard.e2e.ts` |
| Chrome extension not detected | `CHROME_NOT_DETECTED` (`BROWSER_NOT_CONNECTED` in the wizard's test) | overlay notice; `/chrome` → Reconnect extension, or restart the browser and Claude | `hooks.test.ts` "browser tool answers"; `failureNotices.test.ts`; `failures.e2e.ts`; `wizard.e2e.ts` |
| Nothing heard | `NO_SPEECH` | overlay notice; check the mic, press the hotkey again | `speechEngine.test.ts` "reports no speech when nothing was said"; `recording.test.ts` |
| Transcript dropped | `TRANSCRIPT_DROPPED` | overlay notice; nothing is sent | `recording.test.ts` "is still dropped when it has nothing usable" |
| Transcription timeout | `TRANSCRIBE_TIMEOUT` | overlay notice; the worker restarts | `recording.test.ts` "waits 10 s for a short clip, then restarts the worker and tells the user" |
| Hook server port in use | `HOOKS_FAILED` | message box; Claude still starts, with voice off; restart VoiceUp. The server asks Windows for any free port, so only the bind itself can fail | `link.test.ts` "treats a port in use like any other start failure (S7.2)" |
| Offline | `MODEL_DOWNLOAD_FAILED` for the model; `CLAUDE_TURN_FAILED` for Claude; the wizard's install step shows its failure and Try again | overlay or settings notice; the download resumes on retry | `model-manager.test.ts` "reports no connection, and keeps the partial file for later"; `failures.e2e.ts`; `wizard.e2e.ts` "a failed install says so, and can be tried again" |

## 7. Build, packaging, release and CI

Every merge to `main` produces a packaged, smoke-tested `.exe`; a tag publishes it with checksums.

### 7.1 Build

- `electron-vite` with three targets: main (entries `index` and `speechWorker`), preload (one entry per window), renderer (one HTML entry per window).
- `node-pty` and `sherpa-onnx-node` are externals, never bundled.
- Renderers load from a custom `app://` protocol served by `protocol.handle` from the packaged renderer folder, never `file://` (Electron security item 18). The scheme is registered with `protocol.registerSchemesAsPrivileged` as `standard`, `secure` and `supportFetchAPI` before `ready`, because `getUserMedia` and AudioWorklet need a secure context. Media permission is granted by `setPermissionRequestHandler` and `setPermissionCheckHandler` only to the recorder window.
- **Dev mode.** `npm run dev` serves renderers from the electron-vite dev server. Only when `!app.isPackaged`, windows may load that exact `ELECTRON_RENDERER_URL` origin and `validateSender` accepts it. The CSP needs no dev exception: pages come from that origin, and `connect-src 'self'` covers its same-origin HMR WebSocket (measured in S0.1). Packaged builds accept `app://` only, and a test proves it.

### 7.2 Packaging (`electron-builder.yml`)

```yaml
appId: app.voiceup.desktop
productName: VoiceUp
asar: true
files:                     # only what ships; the default would also pack src/ and tests
  - out/**/*
  - resources/**/*
  - package.json
  - '!**/node_modules/node-pty/prebuilds/{darwin,linux}-*/**'   # S0.6: 7.0 MB -> 2.9 MB unpacked
  - '!**/node_modules/node-pty/prebuilds/win32-arm64/**'
  - '!**/node_modules/node-pty/{deps,src,third_party,scripts,typings}/**'
  - '!**/node_modules/node-pty/binding.gyp'
  - '!**/*.pdb'
npmRebuild: false            # S0.6: the default fails without Visual Studio; prebuilds need no rebuild
asarUnpack:
  - "**/node_modules/node-pty/**"
  - "**/node_modules/sherpa-onnx-*/**"
  - "resources/**"
win:
  target: [nsis]
nsis:
  oneClick: false
  perMachine: false
  allowToChangeInstallationDirectory: true
  createStartMenuShortcut: true
  include: build/installer.nsh
  artifactName: ${productName}-Setup-${version}.${ext}   # S7.4: latest.yml's name; GitHub turns spaces into dots
electronFuses:              # native since electron-builder 26 (verified in 26.18.0); applied after afterPack, before signing
  runAsNode: false
  enableNodeOptionsEnvironmentVariable: false
  enableNodeCliInspectArguments: false
  enableEmbeddedAsarIntegrityValidation: true
  onlyLoadAppFromAsar: true
publish:
  provider: github
  owner: AntonioPreprotnik
  repo: VoiceUp
```

- Uninstaller: `build/installer.nsh` asks whether to delete `%APPDATA%\VoiceUp` (settings, models, logs), defaulting to No. A silent uninstall keeps the data, and so does the uninstaller run by an update or reinstall (`isUpdated`). CI fails an installer over the budget in section 1 with `scripts/check-installer-size.mjs`.
- Fuses: `electronFuses` is a top-level electron-builder option (type `FuseOptionsV1`, backed by its own `@electron/fuses` dependency) and is flipped before code signing, so the signature covers the fused binary. Do not also flip fuses in `afterPack`. `runAsNode: false` breaks `child_process.fork` and anything using `ELECTRON_RUN_AS_NODE`; VoiceUp uses `utilityProcess`, which is unaffected. `node-pty`'s `kill()` does call `child_process.fork`, which then throws and leaves one unhandled rejection per `kill()`. The native kill still runs, and S0.6 measured no crash and no surviving console grandchild; S1.1 handles the log noise. CI verifies them with `scripts/check-fuses.mjs`, which reads the packaged exe back and fails if any differs. Run it locally on the same path, or read them with `npx @electron/fuses read --app dist/win-unpacked/VoiceUp.exe`.
- Signing: none (S6.7, `docs/decisions/S6.7-code-signing.md`). There's no `signtoolOptions`, `azureSignOptions` or `publisherName`, and no signing secret in CI. electron-builder's "signing is skipped" lines are expected. SmartScreen warns on a downloaded installer, and `docs/install.md` covers it.
- Native modules: `node-pty` 1.2.0-beta.18 loads from its bundled prebuilds with no rebuild, so neither dev machines nor CI need Visual Studio or Python to install or package (S0.6, measured on a machine with no Visual Studio). `npmRebuild: false` is required: electron-builder's default tries to compile and fails without Visual Studio. A compile from source works on `windows-latest` if ever needed. `sherpa-onnx-node` ships N-API prebuilds and needs no rebuild. Unused platforms' prebuilds and build sources are excluded to protect the installer budget.
- A `--smoke-test=<file>` flag makes the packaged app load `node-pty` (spawn `cmd.exe /c exit 0`) and `sherpa-onnx-node` (create a VAD from the bundled Silero model), write a JSON result to `<file>` and exit 0 on success or 1 on failure. It also loads the terminal page in a hidden window over `app://` and fails on a load error, a console error, a page that did not build xterm, or anything covering the Restart session button, which is what catches asar and protocol mistakes. The result is `{"app":"ok","renderer":"ok","pty":"ok","speech":"ok","models":"ok","updater":"ok"}`. Updater loads electron-updater's `NsisUpdater` the way an installed copy does. In S7.4 its `autoUpdater` came out undefined through the bundle's import, and only a packaged build showed it. Speech starts the real worker, creates a VAD and sends frames over the real port. Models installs a tiny archive carried in the code, with the real extractor packages and no network. Stdout from a Windows GUI exe isn't reliable, and PowerShell doesn't wait for one, so run it with `Start-Process -Wait -PassThru`, as `scripts/smoke-test.ps1` does (confirmed in S0.6). CI runs it on every packaged build, which catches asar-unpack and ABI mistakes that unit tests in plain Node never see.

### 7.3 CI (GitHub Actions, `windows-latest`)

| Job | Runs on | Steps |
| --- | --- | --- |
| `check` | every push and PR | `npm ci`, typecheck, lint, test, `npm audit --omit=dev --audit-level=high`, license check |
| `package` | push to `main`, tags, manual dispatch | build, `electron-builder --win --publish never`, read fuses back, `--smoke-test`, upload the `.exe`, its `.blockmap` and `latest.yml` |
| `release` | tags `v*`, after `check` and `package` (S7.4) | take the `package` job's tested files, fail unless `latest.yml` is the tag's version, write `SHA256SUMS.txt`, create the GitHub Release as a draft with all four files and a body that links `docs/install.md`. Only this job can write to the repo. Publishing the draft is what makes installed copies update |

The license check covers the production dependency tree, which is what ships. The dev tree contains licenses outside the allowlist (for example BlueOak-1.0.0 and CC-BY) that never reach users. Two shipped packages are exempt by exact version, both pulled in by `electron-updater` (S7.4): `argparse@2.0.1` (Python-2.0, through `js-yaml`) and `sax@1.6.1` (BlueOak-1.0.0, through `builder-util-runtime`). Both licenses are permissive and OSI-approved. A new version of either fails the check until it is looked at again.

Versioning is semver; commit messages follow Conventional Commits with the story ID as scope (`feat(S2.3): …`), so the changelog generates itself.

## 8. Testing strategy

The safety-critical logic (reducer, gate, cleaner) is pure and gets near-complete branch coverage; everything touching hardware is covered by a fake, a packaged smoke test or the manual checklist.

| Layer | Tool | Covers | Location |
| --- | --- | --- | --- |
| Unit | Vitest | reducer, gate, prompt-dirty tracker, text cleaner, queue, settings migrate | `desktop/src/core/**/*.test.ts` |
| Contract | Vitest + zod | IPC, worker and hook schemas accept every recorded fixture from S2.1 | `desktop/src/shared/**/*.test.ts`; the fixtures themselves in `desktop/test/integration/hook-server.test.ts`, since `shared/` can't read files |
| Integration | Vitest, Node environment | hook server + reducer driven by the fake Claude; model manager against a local HTTP server (resume, corrupt hash, 404) | `desktop/test/integration/` |
| Speech regression | script, not CI-blocking | 20 recorded WAV commands → word error rate and decode time per model | script in `desktop/test/audio/`; recordings come from a folder path and stay out of this public repo unless the speaker agrees |
| Packaged smoke | CI | `--smoke-test` on the built `.exe` | CI `package` job |
| End to end | Playwright `_electron` (from S5.4), on the unpackaged build because the packaged fuses disable inspect flags | app launches with the fake Claude; text handed to delivery reaches its prompt, or is blocked. CI has no microphone or model, so speech isn't in this path: `VOICEUP_E2E` exposes delivery in dev and test builds only | `desktop/test/e2e/` |
| Manual | checklist | real mic, hotkey over a fullscreen game, installer on a clean Windows VM | `docs/manual-tests.md` |

**Fake Claude** (`test/fake-claude.mjs`). Spawned through `VOICEUP_CLAUDE_CMD`; it reads the `--settings` file it receives, prints a prompt, echoes stdin, and replays the hook events of a scenario file (`test/scenarios/*.json`, recorded in S2.1) through that file's handlers, running `command` hooks in exec form and limiting `$VAR` headers to `allowedEnvVars`, as Claude does. `VOICEUP_FAKE_SCENARIO` names the scenario; `VOICEUP_FAKE_SPEED` set to `0` removes the recorded gaps. Scenarios: plain answer, auto-approved tool, permission approved, permission denied, Esc interrupt, crash mid-turn, `/clear`, `/compact`, `/resume`, MCP elicitation, subagent, background agent, local menu. Fixtures are public, so bodies are stripped of prompts, file contents, `cwd` and `transcript_path`.

**Debug logs.** Debug logs can contain transcripts and hook bodies, so they must not reach public GitHub issues: the bug-report template warns about this and accepts default-level logs only (S7.5).

**Rules.** A bug fix starts with a failing test. Tests never need a real Claude account, a microphone or the network. Snapshot tests are not used for terminal output.

## 9. v1.2 remote companion

The server only routes signed signaling between paired devices and hands out short-lived relay credentials; all content flows end to end over WebRTC, and both apps verify each other's keys so the server never has to be trusted.

**Until the deferred stories return (PLAN.md, Milestones, 2026-11-30):** v1.2 runs for Antonio on his home network. The Phoenix app runs on the PC, there is no relay, and keys, pairing and session signatures (§9.2 auth, §9.3, §9.4, §9.5) are not built. §9.1 applies in full.

### 9.1 Data-channel protocol (`protocol/`)

One reliable, ordered data channel named `voiceup`. JSON control messages carry an envelope `{ v: 1, type, id, ts }`; audio travels as binary chunks between two control messages.

Since S12.1 (2026-12-05) the messages are defined in `protocol/` (version in `protocol/VERSION`): one JSON Schema per type, generated from the PC's zod schemas in `shared/remote.ts`, and valid and invalid fixtures that the PC (`test/integration/protocol.test.ts`) and the phone (`protocol` package, `MessageTest`) both test against. Messages are flat: the envelope fields sit next to the type's own fields, and unknown fields fail. `id` and `clipId` are 8–64 of `[A-Za-z0-9_-]`; `ts` is Unix time in ms; `sha256` is 64 lowercase hex digits; `state` is one of the reducer's states; `queueLength` 0–10; `text` ≤ 4,000 characters; `countdownMs` 0–15,000, or `null` when the preview waits for a confirmation (protocol 1.1.0, S12.4); `reason` ≤ 200 characters; `code` is an uppercase code from §6.5, or `BUSY` (S12.3).

On the PC (S12.2): the hidden remote window passes every data-channel message to main unread (`remote:channelIn`). Main checks it with `core/remote/clipIntake.ts`: one clip open at a time, chunks of 1 byte to 16 KB that add up to exactly `bytes` (even, at most 60 s), then a matching `clipId` and SHA-256 in `voiceClip.end`. A text message over 8 KB, bad JSON, any type the phone may not send or any rule broken closes the peer (session event `reject`), and the phone asks again. A complete clip becomes float samples and goes to the speech worker as one `clip` command, which runs it through a new VAD frame by frame, exactly like a live recording, so the same events drive the same cleanup, preview (Esc cancels) and send gate. The recording is tagged with its source (`hotkey` or `phone`), and a phone clip never opens the microphone. Since S12.3 (`core/voiceArbiter.ts`), one voice command runs at a time across the hotkey and the phone. A phone clip that arrives while anything is recording, transcribing, previewing or held for a retry gets `error { clipId, code: 'BUSY' }`; one refused because voice is off gets that reason's §6.5 code instead. A hotkey press while a phone clip is recording or transcribing shows `VOICE_BUSY` and leaves the clip alone; otherwise the hotkey keeps its meanings (stop its own recording, send a preview now, retry). Esc still cancels anything. Messages to the phone are built and checked by `core/remote/outgoing.ts` against the protocol before the remote window sends them (`send` command); one that fails is never sent. Since S12.4 the PC pushes, with no polling: `state` (Claude's state and queue length) each time the data channel opens and whenever either changes, repeats skipped; for each phone clip, `transcriptPreview` when its preview shows, then exactly one ending: `result` (`sent`, `queued`, `blocked` with the overlay's reason, or `cancelled` by Esc or the phone's own `cancel`), or `error` with its §6.5 code (`NO_SPEECH`, `TRANSCRIPT_DROPPED`, `TRANSCRIPT_TOO_LONG`, worker errors). A hotkey recording sends none of these. The result is what happened at once: a queued or blocked command that is later sent or dropped is not reported again (revisit with S11.5). A message sent while the channel is closed is dropped; the state on the next open makes up for it.

| Type | Direction | Payload |
| --- | --- | --- |
| `voiceClip.begin` | phone → PC | `{ clipId, sampleRate: 16000, format: 'pcm_s16le', bytes }`, `bytes` ≤ 1,920,000 (60 s) |
| binary chunks | phone → PC | ≤ 16 KB each, in order |
| `voiceClip.end` | phone → PC | `{ clipId, sha256 }` |
| `cancel` | phone → PC | `{ clipId }` |
| `state` | PC → phone | `{ state, queueLength }` |
| `transcriptPreview` | PC → phone | `{ clipId, text, countdownMs }` |
| `result` | PC → phone | `{ clipId, outcome: 'sent' \| 'queued' \| 'blocked' \| 'cancelled', reason? }` |
| `error` | PC → phone | `{ clipId?, code }` |

Any other type, a bad envelope or a size over the limit closes the connection. The PC has no handler for anything that could move the mouse or type. A voice clip still becomes a Claude command after the send gate, so the threat model (S9.1) treats a stolen paired phone as remote command execution limited by Claude's permission mode.

### 9.2 Signaling (Phoenix 1.8)

Home-network version (S8.2, 2026-11-30): the server runs on the PC (`server/`, `0.0.0.0:4000`, plain WS on the LAN). Socket connect param `role` is `pc` or `phone`. Both join topic `pc:<pc_id>`, where `pc_id` is 128 random bits in unpadded base64url (22 characters); at most one PC and one phone join. Events, each with exactly these keys, forwarded to the other member only:

| Event | Payload |
| --- | --- |
| `session:request` | `{ session_id }` |
| `sdp:offer`, `sdp:answer` | `{ session_id, sdp }`, `sdp` 1 byte to 16 KB |
| `ice` | `{ session_id, candidate, sdp_mid, sdp_m_line_index }`; `candidate` ≤ 1 KB, `sdp_mid` ≤ 64 bytes, index 0–63, all three `null` for end of candidates |

`session_id` matches `[A-Za-z0-9_-]{8,64}`. Anything else gets an error reply (`unknown_event`, `bad_shape`, `bad_session_id`, `bad_sdp`, `sdp_too_large`, `bad_ice`) and is not forwarded; a bad role or `pc_id` refuses the connection or join (`bad_pc_id`, `role_taken`). WebSocket frames are capped at 64 KB. The signed connect params, `device:` topics and pair checks below return with S9.2–S9.4.

- Socket connect params: `{ device_id, ts, sig }` where `sig` signs `"voiceup-auth|" + device_id + "|" + ts` with the device key; `ts` within ±60 s and each `(device_id, ts)` accepted once.
- Each device joins topic `device:<device_id>`. Events: `session:request`, `sdp:offer`, `sdp:answer`, `ice`, `turn:credentials`, `pair:confirm`.
- The server forwards an event only when the sender and target are a registered pair. A pair is registered when both devices have sent `pair:confirm` naming each other. Messages are never stored.

### 9.2a PC side (S10.2)

Main (`main/remote/`) holds the signaling socket: it joins `pc:<pcId>` as `role=pc`, sends a heartbeat every 30 s and reconnects after 1, 2, 4 s, then every 8 s. Every message in and out is checked against §9.2 (`shared/remote.ts`). The decisions are pure (`core/remote/session.ts`): a `session:request` starts a peer and the PC sends the offer; `disconnected` or `failed` after connecting gets an ICE restart; a session that isn't connected 10 s after it started or dropped is closed, and the phone asks again. A connected peer survives the signaling server going away. The hidden remote window runs only `RTCPeerConnection` (Google's public STUN, no relay) and the ordered, reliable `voiceup` data channel, and reports state, the candidate types of the route and errors. The PC ID is 128 random bits made once and saved in settings. The settings screen shows it, with the address the phone types in (this PC's private IPv4 address and the server's port).

### 9.2b Desktop video (S10.1)

Measured in `docs/decisions/S10.1-capture.md`. The hidden `remote` window calls `getDisplayMedia`; main answers it with `session.setDisplayMediaRequestHandler` and a `desktopCapturer` screen source (one per display, picked in main). Defaults: 1280×720, 15 fps, max bitrate 1.5 Mbit/s as the sender's `sendEncodings` cap (setting `remote.maxBitrateKbps`, 500–2,500 kbit/s in steps of 250, read when the phone connects, S10.3; congestion control stays on below the cap). The whole primary screen only: Antonio chose no window or monitor choice on 2026-12-05. Pause (S10.4): `core/remote/screenPause.ts` keeps the user's pause and the Windows lock apart (`powerMonitor` `lock-screen`/`unlock-screen`); `main/remote/screenPauseControl.ts` holds `remote.pauseHotkey` (default Ctrl+Shift+F12) only while the phone connection is on, and the tray shows the tick. The remote window then swaps the sender's track (`replaceTrack`): paused, it stops the capture and sends black I420 frames from a `MediaStreamTrackGenerator` once a second; resumed, it captures afresh. A disabled track or a canvas stream doesn't work here: Windows captures nothing while still or locked, the hidden window never paints, and the old capture is dead after an unlock, `contentHint = 'detail'`, H.264 preferred and VP8 next through `setCodecPreferences`. Cost on Antonio's PC: at most 4.3 % CPU for the app, 6.7 % for the machine; 65–160 kbit/s while nothing moves.

Built in S10.2 (video, M8): the remote window captures when a phone session starts, adds the track send-only before the first offer, and stops it when the session closes. Without it (capture refused or failed, `SCREEN_FAILED`) the data channel and voice still work. Two gates in main: the permission handler allows `display-capture` with video only and only for the remote window (`permissions.ts`), and `remote/screenShare.ts` answers `getDisplayMedia` only for that window's top frame, with the primary display picked in main and never audio.

### 9.3 Pairing

1. PC shows a QR code: `voiceup://pair?s=<server>&pc=<pcDeviceId>&pk=<pcPublicKey, base64url>&n=<128-bit nonce>&exp=<unix>`, valid 2 minutes.
2. Phone connects, sends its public key to the PC through the server.
3. Both compute the confirmation code: SHA-256(pcPublicKey ‖ phonePublicKey ‖ nonce), first 4 bytes as an integer mod 10⁶, shown as 6 digits.
4. The user confirms the match on both screens; each side stores the other's public key and sends `pair:confirm`.

### 9.4 Session authentication

Each side sends, with its SDP, `sig = sign(deviceKey, SHA-256(dtlsFingerprint ‖ sessionId ‖ ts))`. The receiver checks the signature against the stored peer key, checks that the signed fingerprint matches the `a=fingerprint` line in the SDP, and after connecting checks the remote certificate fingerprint in `RTCPeerConnection.getStats()` (`remoteCertificateId`). Any mismatch aborts and warns on the PC.

### 9.5 Relay credentials

Short-lived TURN credentials per the TURN REST API scheme, supported by both coturn and eturnal: `username = <expiryUnix>:<deviceId>`, `credential = base64(HMAC-SHA1(sharedSecret, username))`, TTL 600 s, issued over `turn:credentials` only to authenticated devices.

### 9.6 Android structure

- Since S11.1 (2026-11-30): one `app` module, package `com.antoniopreprotnik.voiceup`, Gradle 9.9.3, AGP 9.5.3, Kotlin 2.4.21, compileSdk 37.2, targetSdk 37. A settings screen stores the server address (`ws://host:port`) and the PC ID. The modules below are added by the stories that need them. Since S11.3's connection part (2026-11-30), the `rtc` package (still in `app`) holds `SignalingSocket` (OkHttp 5.5.1, `role=phone`), `PhonePeer` (stream-webrtc-android 1.3.10: answers every PC offer, including ICE-restart re-offers, and receives the `voiceup` channel) and `PhoneLink`, one coroutine loop over the pure `ConnectionPolicy`: ask with `session:request` once joined and again every 5 s until an offer comes; after a drop, wait 10 s for the PC's ICE restart, then start a new session. It runs only while the app is on screen. Since S11.4 the `audio` package (still in `app`) holds `VoiceRecorder` (`AudioRecord`, `VOICE_RECOGNITION` source, 16 kHz mono PCM16, in memory only), the pure `Endpointer` (loudness over a noise floor, decision note S11.4) and the pure `VoiceController` behind the mic button; `protocol/ClipFrames.kt` turns a clip into `voiceClip.begin`, 16 KB binary chunks and `voiceClip.end` with its SHA-256, which `PhoneLink.sendClip` sends through the loop. `RECORD_AUDIO` is asked for at the first tap. Leaving the screen drops a recording (no foreground service yet, S11.6). Since S11.5 `PhonePeer` passes the PC's text messages (at most 8 KB; binary is ignored) to the loop, which checks them with `parsePcMessage` and folds them into the pure `feedback/PcFeed`: Claude's state and queue, and the last clip's progress (transcribing, preview with a deadline on the phone's clock, result or error). Messages about any other clip, or after its ending, are ignored; a closed channel forgets the state and an unfinished command. The preview's **Cancel** sends `cancel { clipId }`. Since S11.3's video part, the factory decodes with `DefaultVideoDecoderFactory` on a shared `EglBase`, `PhonePeer` hands the PC's video track to `PhoneLink.video` (null before the connection disposes it), and `ui/ScreenViewer` draws it full screen in landscape through `ScreenRenderer`, a `TextureView` over WebRTC's `EglRenderer` so Compose's pinch-zoom applies. Touches only zoom and pan locally; nothing goes back to the PC. `FLAG_SECURE` is set on the activity, and orientation changes don't recreate it, so the connection survives the turn to landscape.
- Gradle modules: `app` (Compose UI), `protocol` (kotlinx.serialization models, tested against `protocol/` schema fixtures), `rtc` (WebRTC session, `io.getstream:stream-webrtc-android`), `pairing` (CameraX + ML Kit, Keystore keys), `audio` (`AudioRecord`, `VOICE_RECOGNITION` source, 16 kHz mono PCM16).
- Keys: ECDSA P-256 in Android Keystore (S9.1, `docs/threat-model.md`). Requiring the owner's biometric or PIN for it is parked (`docs/ideas.md`). Minimum Android 11 (API 30). The PC key is ECDSA P-256 too, signatures DER-encoded on both sides.
- Lifecycle: the stream stops on `ON_STOP`; a foreground service of type microphone runs only while recording.

## 10. Claude Code skills for this repo

Eleven project skills in `.claude/skills/<name>/SKILL.md` encode the recipes Claude Code would otherwise relearn every session; workflow skills with side effects run only when you type them, the rest load themselves when Claude touches the matching files.

| Skill | How it runs | What it gives Claude |
| --- | --- | --- |
| `story` | `/story S2.3` only | Run one PLAN.md story end to end: branch, plan, implement, Definition of Done, commit format |
| `decision-note` | `/decision-note S4.1` only | Template and rules for spike findings in `docs/decisions/` |
| `release` | `/release 1.0.0` only | Version bump, changelog, package, smoke test, checksums, manual checklist |
| `electron-security` | auto on `desktop/src/main/**`, `preload/**`, `renderer/**` | The window, IPC, protocol and fuse checklist |
| `ipc-channel` | auto when adding IPC | Recipe: schema in `shared/`, sender-validated handler, preload function, tests |
| `claude-hooks` | auto on hooks and state files | Hook config generation, receiver rules, reducer changes, scenario fixtures |
| `native-modules` | auto on `node-pty`, `sherpa-onnx`, packaging | Rebuild, asar unpack, external buffers, smoke test |
| `speech-pipeline` | auto on `worker/**`, `renderer/recorder/**` | Frame format, VAD and recognizer config, models manifest, benchmark script |
| `remote-protocol` (v1.2) | auto on `protocol/**` | Envelope rules, adding a message type on both sides, crypto steps |
| `phoenix-signaling` (v1.2) | auto on `server/**` | Channel conventions, signed connect, ExUnit tests, deploy |
| `android-app` (v1.2) | auto on `android/**` | Module layout, permissions, Keystore, WebRTC library rules |

**How to use them.** Commit the folder with the repo; Claude Code picks up project skills automatically. Auto skills use the `paths` field, so they only load when Claude works in matching files, which keeps context small. `story`, `decision-note` and `release` set `disable-model-invocation: true` because they create branches, commits or releases. Keep each `SKILL.md` short and move long reference material into sibling files.

## 11. Open technical questions

Each question has an owner story; code that depends on the answer waits for it. What was pre-verified, and what each spike still has to confirm on Windows, is listed in `docs/decisions/README.md`.

| Question | Answered by |
| --- | --- |
| ~~Does `Stop` fire after an Esc interrupt?~~ Confirmed in S2.1: no. | done |
| ~~Which events follow a denied permission?~~ None, by Esc or by "No" (S2.1). | done |
| ~~Which events fire for local UI, and what does typed or pasted text do there?~~ No hooks. Results per screen are in `docs/decisions/S2.1-hook-events.md`. `/model` + Enter and the later login steps were left untested on purpose. | done |
| ~~Does `SessionEnd` come before `SessionStart` on `/clear`?~~ Yes, 60 ms before (S2.1). | done |
| ~~Notification type field~~ Answered: `notification_type` (string), plus `message`, `title?`. | done |
| ~~Hooks before workspace trust~~ Confirmed in S2.1: no hook fired in 31 minutes at the prompt, and `SessionStart` came once a person accepted it. Trust is inherited from a parent folder, so a folder under a trusted one shows no prompt. | done |
| Does bracketed paste followed by `\r` submit reliably in Claude Code's prompt under ConPTY, and what delay is needed? | S5.3 |
| ~~sherpa-onnx config names, model files, SHA-256~~ Answered (§5.2–5.4). Remaining: confirm the same on the Windows prebuild in the packaged smoke test. | S4.1 (confirm only) |
| Is Moonshine fast and accurate enough on the weakest friend's laptop? Answered on Antonio's PC only (`docs/decisions/S4.1-speech-engine.md`). The RAM-based pick is gone. | S7.5 |
| Does `globalShortcut` fire while a fullscreen exclusive game has focus? | S3.1, manual test |
| ~~electron-builder `electronFuses`~~ Answered: supported natively (§7.2). | done |
| Why don't Claude's long replies reach scrollback? Measured in S1.4 on Windows 10 19045 with Claude Code 2.1.316: of 300 printed numbers, about 36 arrive even reading `node-pty` directly, so the loss is below VoiceUp. 2,000 plain lines scroll fine. `WT_SESSION` and `TERM` make no difference. The same prompt scrolls in Windows Terminal, which ships a newer console layer, so the old system ConPTY is the likely cause, not proven. `useConptyDll` can't test this: its interactive output stalls on `node-pty` 1.2.0-beta.18. | no owner; not implemented |
| ~~Which library extracts `.tar.bz2` model archives cleanly on Windows?~~ Answered: `unbzip2-stream` with `tar-stream` (§5.4). | done |
| Ed25519 or P-256 for device keys, given the minimum Android version | S9.1 |

## Sources

- [Claude Code hooks reference](https://code.claude.com/docs/en/hooks): events, `http` hooks, `allowedEnvVars`, `SessionStart` limited to command and MCP hooks.
- [Claude Code skills](https://code.claude.com/docs/en/skills): `.claude/skills/`, frontmatter fields, `paths`, `disable-model-invocation`.
- [Claude Code headless docs](https://code.claude.com/docs/en/headless.md): `--settings <file-or-json>`.
- [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security).
- [Electron desktopCapturer](https://electronjs.org/docs/api/desktop-capturer).
- [sherpa-onnx Node addon examples](https://github.com/k2-fsa/sherpa-onnx/blob/master/nodejs-addon-examples/README.md) and [FAQ on external buffers](https://k2-fsa.github.io/sherpa/onnx/faqs/index.html).
- [node-pty releases](https://github.com/microsoft/node-pty/releases).
- [Claude Code permissions: what runs before you trust a folder](https://code.claude.com/docs/en/permissions#what-runs-before-you-trust-a-folder) and [security: workspace trust](https://code.claude.com/docs/en/security).
- [@anthropic-ai/claude-agent-sdk on npm](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk): `NotificationHookInput` in `sdk.d.ts`.
- [sherpa-onnx-node on npm](https://www.npmjs.com/package/sherpa-onnx-node) (2.0.0 `types.js`, `vad.js`, `non-streaming-asr.js`) and the [asr-models release](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models).
- [app-builder-lib on npm](https://www.npmjs.com/package/app-builder-lib) (26.18.0 `configuration.d.ts`, `platformPackager.js`) and [@electron/fuses](https://github.com/electron/fuses).
- [WebRTC Android by Stream](https://github.com/GetStream/webrtc-android).
- [TURN REST API draft](https://datatracker.ietf.org/doc/html/draft-uberti-behave-turn-rest-00): short-lived credential format.
