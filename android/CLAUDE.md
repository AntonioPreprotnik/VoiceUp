# android/

VoiceUp's phone app (Kotlin, Jetpack Compose). Spec: `docs/TECH_SPEC.md` §9.6; plan: E11 in `docs/PLAN.md`.

Since 2026-11-30 it's built for Antonio's own use on his home network: a debug APK, set up once with the server address and the PC's ID. Pairing, Keystore keys, the signed release APK and distribution are deferred (PLAN.md, Milestones). Don't add them back without a story.

## Commands (inside `android/`)
- `./gradlew ktlintCheck detekt testDebugUnitTest lintDebug assembleDebug`: everything CI runs. Lint warnings fail the build, except the "newer version available" checks (versions are pinned on purpose).
- `./gradlew ktlintFormat`: fix formatting.
- `./gradlew installDebug`: install on the phone connected through `adb` (USB or wireless debugging).

Needs JDK 21 (`JAVA_HOME`) and the Android SDK (`ANDROID_HOME`, platform `android-37.2`, build-tools 37.0.0). The Gradle wrapper pins Gradle 9.9.3 with its SHA-256.

## Shape
- One `app` module for now, package `com.antoniopreprotnik.voiceup`. The `rtc`, `audio` and `protocol` modules (TECH_SPEC §9.6) are added by the stories that need them.
- `protocol/`: the data-channel messages (`Message.kt`), tested against `protocol/fixtures` at the repo root, the same files the PC tests.
- `settings/`: `ConnectionSettingsValidator` (pure, unit-tested; same `pc_id` rule as the server), `SettingsStore` (DataStore).
- `rtc/`: the connection to the PC (S11.3). `PhoenixFrame`, `Signal` and `ConnectionPolicy` are pure and unit-tested; `SignalingSocket`, `PhonePeer` and `PhoneLink` wrap OkHttp and WebRTC around them. `PhoneLink.run` is one loop: every callback becomes a `LinkEvent`, so nothing races. It runs while the activity is started.
- `audio/`: voice commands (S11.4). `Endpointer` (when the user stopped talking) and `VoiceController` (the mic button's states) are pure and unit-tested; `VoiceRecorder` wraps `AudioRecord`. `protocol/ClipFrames.kt` splits a clip into the messages the PC expects.
- `feedback/`: `PcFeed` (pure, unit-tested) holds what the PC reported: Claude's state and the last command's progress (S11.5).
- `ui/ScreenViewer` and `ScreenRenderer`: the PC's screen (S11.3 video), view-only; zoom is local to the phone.
- `ui/`: Compose screens. Logic that can be tested without Android goes in plain Kotlin classes with JUnit tests.

## Rules
- Exact versions in `gradle/libs.versions.toml`. compileSdk 37.2, targetSdk 37, minSdk 30 (Android 11, S9.1).
- Cleartext `ws://` is allowed only because the server runs on the home network for now.
- The app never sends input events to the PC (view-only by construction).
- Nothing is backed up (`res/xml/*_rules.xml`).
