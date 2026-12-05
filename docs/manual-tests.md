# Manual tests

The checks automation can't reach: the real installer, a real first login, a real microphone, the hotkey over a fullscreen app and the uninstaller. Run the whole list on a clean VM before every friend release (`/release` asks for it), and copy the results table at the end into the release notes.

Each check says what to do and what must happen. If something else happens, it fails: write down what you saw and open an issue. Leave the logs out unless they're at the default level (Help > Open logs folder).

## 0. Set up the VM (once)

Windows Home has no Windows Sandbox, so use VirtualBox.

1. Install VirtualBox, and download the **Windows 11 Enterprise evaluation** ISO (Microsoft Evaluation Center, 90 days).
2. Create a VM: 4 CPUs, 8 GB RAM, 64 GB disk, the ISO as its disc. Under **Audio**, tick **Enable Audio Input**, or the VM has no microphone.
3. Install Windows with a local account. Don't install Git, Node, Claude Code, Chrome or Brave.
4. Install the VirtualBox Guest Additions, restart, and take a snapshot named **Clean**.

Before each run: restore **Clean**, start the VM, and allow it to use your microphone if the host asks. You also need your Claude Pro or Max login and the release's `VoiceUp-Setup-<version>.exe` with `SHA256SUMS.txt`.

Never run the real-named installer or uninstaller on your own Windows account: it shares `%APPDATA%\VoiceUp` with your daily copy, and the uninstaller can delete that folder.

## 1. Install

From a browser download, as a friend would (S6.1, S6.7).

- [ ] **1.1** In the VM, download the installer and `SHA256SUMS.txt` from the GitHub release with Edge. The steps in `docs/install.md` match what Edge shows ("Keep").
- [ ] **1.2** `Get-FileHash '.\VoiceUp-Setup-<version>.exe'` matches its line in `SHA256SUMS.txt`.
- [ ] **1.3** Run it. **Windows protected your PC** appears; **More info** shows the file name and **Unknown publisher**, and **Run anyway** starts the installer, as `docs/install.md` says.
- [ ] **1.4** No administrator prompt (UAC) appears: it installs per user.
- [ ] **1.5** Afterwards, VoiceUp is in the Start menu, and the installer is at most 150 MB (TECH_SPEC §1), because no model is inside it.

## 2. First-run wizard

Start VoiceUp from the Start menu. The wizard opens (S6.2).

- [ ] **2.1 Claude Code.** The step says Claude Code is missing, shows the exact command it will run (`irm https://claude.ai/install.ps1 | iex`) and waits for your consent. It notes that Git for Windows is optional. On consent its output is visible, and the step then finds Claude without restarting VoiceUp and shows its version (S6.3).
- [ ] **2.2 Project folder.** Continue stays off until you choose a folder. Choose a new empty one (S6.11).
- [ ] **2.3 Quit and resume.** Quit with the window's X during the next step, then start VoiceUp again. The wizard comes back at that step, with the earlier steps still done.
- [ ] **2.4 Sign in.** Claude starts in the terminal beside the wizard. Its own workspace trust prompt appears for the new folder, and the wizard explains it. Before you accept it, the status bar says **Starting**, and the hotkey sends nothing.
- [ ] **2.5** Accept the trust prompt and log in through Claude's own flow, which opens Edge. VoiceUp never asks for your password. Write down whether the session continued after login or needed a restart, because S6.4 needs to know.
- [ ] **2.6** Press the sign-in test. It passes when Claude answers. If it goes to "unknown" instead, write down what the terminal showed (S6.4 open question).
- [ ] **2.7 Speech model.** The download shows its progress, in the wizard and in the title bar. Disconnect the VM's network halfway (VirtualBox: Devices > Network > untick Connect Network Adapter): it says **Speech model download failed**. Reconnect and retry: it resumes rather than starting over (S6.5).
- [ ] **2.8 Claude in Chrome.** With no Chrome or Brave, the step says to install one. Install Chrome, check again, and open the store page from the step. Add the extension and sign into it with the same Claude account. The step detects it (S6.8).
- [ ] **2.9** Run the browser test with Chrome closed. VoiceUp opens Chrome, and the test passes only after Claude opens the page (S6.9).
- [ ] **2.10 Microphone and hotkey.** Press Ctrl+Shift+Space and say "hello Claude". The transcript shows in the wizard and isn't sent to Claude.
- [ ] **2.11** Finish. The terminal opens with Claude ready.

## 3. The M4 goal

- [ ] **3.1** With the wizard finished, click into another app, press the hotkey and say "open example.com in the browser and tell me its title". Claude receives it, Chrome opens the page, and Claude answers with the title. This is the M4 goal: from the `.exe` to a working voice session with Chrome on a clean machine.

## 4. Voice from a fullscreen app

Exclusive fullscreen works poorly in a VM. Run 4.2 and 4.3 on a real PC with a test copy if the VM can't show them.

- [ ] **4.1** Open Edge fullscreen with F11, press the hotkey and say a short command. The overlay shows over the page without taking focus, and Claude receives the text.
- [ ] **4.2** In a game running in **borderless** fullscreen, do the same. The game keeps focus and keeps your keys.
- [ ] **4.3** In a game running in **exclusive** fullscreen, do the same. Write down whether the hotkey fires and whether the overlay shows. This answers TECH_SPEC §11, "Does `globalShortcut` fire while a fullscreen exclusive game has focus?"

## 5. A permission prompt never receives text

The most important safety check: spoken text must never answer one of Claude's questions.

- [ ] **5.1** Say "create a file called test.txt containing hello". Claude asks for permission. The status bar and tray say **Needs permission**.
- [ ] **5.2** While the prompt is showing, press the hotkey and say "yes, do it". The overlay says it's waiting for you, with "Not sent yet", and nothing appears in Claude's prompt. Claude is still asking.
- [ ] **5.3** Press the hotkey once more to try again: still nothing is sent. Press Esc to discard it.
- [ ] **5.4** Answer the prompt by hand with **No**. The status bar says **Paused**, because Claude sends no hook after a No, and the hotkey sends nothing. Choosing **Re-arm voice** from the tray makes voice work again.
- [ ] **5.5** The queue is on by default. Say "create five files called one.txt to five.txt, one at a time", and while Claude works, say a second command: it shows as queued in the status bar. When a permission prompt appears, the queued text stays queued and isn't typed. Answer **Yes** by hand each time: once Claude has finished, the queued command is sent.

## 6. Failures that need real hardware

TECH_SPEC §6.6 lists every failure and its automated test. These need the real thing.

- [ ] **6.1 Microphone blocked.** In Windows Settings > Privacy > Microphone, turn off **Let desktop apps access your microphone**. Press the hotkey: VoiceUp says **Windows is blocking the microphone**, and names that setting. It may say **The microphone could not start** instead, which gives the same setting. Write down which one showed: S3.6 never saw this for real. Turn it back on.
- [ ] **6.2 Microphone unplugged.** During a recording, untick **Audio Input** in VirtualBox (Devices > Audio), or unplug a USB mic. VoiceUp says **No microphone found**, and the recording stops.
- [ ] **6.3 Offline turn.** Disconnect the network and say a command. VoiceUp says **Claude couldn't answer**, and Claude's own error shows in the terminal. Reconnect: the next command works. Write down Claude's error text: S7.2 has not recorded it.
- [ ] **6.4 Extension off.** In Chrome, turn off the Claude extension and ask Claude to open a page. VoiceUp says **Claude can't reach your browser**, with the `/chrome` fix. Turn it back on.
- [ ] **6.5 API key.** Restore **Clean**, set a user environment variable `ANTHROPIC_API_KEY=not-a-real-key`, install, and reach Sign in. The wizard warns that an API key bills the API, and still lets you continue. Remove the variable afterwards.

## 7. Tray, startup and updates

- [ ] **7.1** Close the terminal with X. A notice says **VoiceUp is still running**, the tray icon stays, and the hotkey still works. Clicking the tray icon brings the window back (S7.1).
- [ ] **7.2** Tick **Pause listening** in the tray menu: the hotkey does nothing, and the tooltip says listening is paused. Untick it: the hotkey works again.
- [ ] **7.3** Turn on **Start with Windows** in Settings, sign out and back in. VoiceUp starts in the tray, with no window, and the hotkey works.
- [ ] **7.4 Update.** Install the previous release, then publish this one. Start the old copy: within a minute, a notice says **VoiceUp <version> is ready**, and the tray has **Restart to update to <version>** (S7.4).
- [ ] **7.5** Choose **Restart to update**. VoiceUp closes, updates with no installer window, and starts again: Help → Open logs folder, and `main.log` says `VoiceUp <version> starting`. Settings, folder and model are kept.
- [ ] **7.6** No SmartScreen or UAC prompt appeared during 7.5 (S6.7). Write down what showed if one did.

## 8. Uninstall

- [ ] **8.1** Quit VoiceUp from the tray. In Settings > Apps, uninstall VoiceUp. It asks whether to also delete your settings, speech models and logs. Answer **No**: `%APPDATA%\VoiceUp` is still there.
- [ ] **8.2** Reinstall and start it: it skips the wizard and keeps your folder and model.
- [ ] **8.3** Uninstall again and answer **Yes**: `%APPDATA%\VoiceUp` is gone. The Start menu entry is gone too, and so is the `app.voiceup.desktop` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` if Start with Windows was on.
- [ ] **8.4** Claude Code, Chrome and the extension are still installed. VoiceUp never removes what it didn't install itself.

## 9. Phone connection (v1.2, home network)

- [ ] **9.1** In `server/`, run `mix phx.server`. Allow `erl.exe` on private networks if Windows asks. In VoiceUp, Settings → Phone → turn on **Phone connection**: the status says **Waiting for the phone** (S10.2).
- [ ] **9.2** On the phone, on the same Wi-Fi, open `http://<the address in Settings, with http:// in place of ws://>/phone-test`, type the PC ID and tap **Connect**. Within a few seconds the page says **Connected: data channel 'voiceup' open**, and Settings says **Phone connected**. `main.log` has the route, such as `route host to host over udp`.
- [ ] **9.3** Turn the phone's Wi-Fi off, then on again within 5 s. Within 10 s of it coming back, the page says the channel is open again, or tap **Connect** once and it does. Write down which.
- [x] **9.5** The phone app instead of the page: install it (`./gradlew installDebug` in `android/`), enter the address and PC ID from Settings and tap **Save**. Within a few seconds it says **Connected to your PC** (S11.3). Switch to another app and back: it says connected again within a few seconds.
- [x] **9.6** Voice from the phone without the phone app (S12.2): open `http://127.0.0.1:4000/phone-test` in a browser on the PC itself, type the PC ID, tap **Connect**, then **Record a voice clip**, say a short command and tap **Stop and send**. VoiceUp shows the preview and types the command into Claude, as with the hotkey; `main.log` has `Phone: clip of … ms` and `Sending phone voice`.
- [x] **9.7** Two at once (S12.3): on the page from 9.6, send a clip, then a second one while the first is still being transcribed or previewed. The page logs `"code":"BUSY"` from the PC for the second, the first still reaches Claude, and `main.log` has `Phone: busy, clip refused`.
- [x] **9.8** Feedback (S12.4): on the page from 9.6, connect, then send a clip. The page logs `state` on connect, then `transcriptPreview` with the words, `result` `sent` when the countdown ends, and `state` `busy` then `idle`, each within 500 ms of the matching line in `main.log`.
- [x] **9.9** Voice from the phone (S11.4): with the phone app connected, tap **Speak a command** (allow the microphone the first time), say a short command and stop talking. It sends by itself after about 1.5 s of quiet and says "Sent to your PC."; the PC shows the preview and the command reaches Claude, and `main.log` has `Phone: clip of …` then `Sending phone voice`. A second tap sends at once; saying nothing for 8 s sends nothing.
- [x] **9.10** Status and preview on the phone (S11.5): with the phone connected it shows "Claude is ready."; a spoken command shows "The PC is transcribing…", then the words with "Sends to Claude in N s" and **Cancel**, then "Sent to Claude." A second command cancelled during its preview shows "Cancelled. Nothing was sent." and never reaches Claude.
- [x] **9.11** Screen on the dev page (S10.2 video): connect the page from 9.6. It shows the PC's screen live, logs `screen 1280x720`, and still gets `state` from the PC; `main.log` has `Phone connection: sharing the screen`.
- [x] **9.12** Screen on the phone (S11.3 video): with the phone connected, tap **Watch the PC screen**. The phone turns to landscape and shows the PC's screen live; pinch-zoom and pan move only the picture, double tap resets, **Speak** sends a command, and Back returns. A screenshot of the app comes out black (`FLAG_SECURE`).
- [x] **9.13** Screen quality (S10.3): set **Screen quality on the phone** to 500, connect, and fill the screen with motion. The received video stays at the cap (2026-12-05, dev page: 500 kbit/s at 1280 px with random noise on screen). The out-of-range message "Choose from 500 to 2500 kbit/s." is covered by `settingsEdit.test.ts`.
- [x] **9.14** Screen pause (S10.4): while the phone watches, Ctrl+Shift+F12 turns it black and back; Win+L turns it black and unlocking brings the picture back; the tray's **Pause screen on phone** does the same. Voice keeps working while paused (2026-12-05, Honor 600 Pro).
- [ ] **9.4** Turn **Phone connection** off: the page shows the channel closed, and Settings says **Off**.

## Results

Copy this into the release notes.

| | |
| --- | --- |
| VoiceUp version | |
| Date | |
| VM: Windows edition and build | |
| Claude Code version | |
| Failed checks, with what happened | |
| 2.5: session continued after login? | |
| 4.3: hotkey in exclusive fullscreen? | |
| 6.1: message for a blocked microphone | |
| 6.3: Claude's error when offline | |
