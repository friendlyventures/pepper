# Voice and video acceptance on one and two homes

## Native builds

The native Rust crate builds Opus from source through CMake. Use the checked-in Cargo locks and package `LICENSE-VOICE.txt` with each app. Existing mobile binaries need a native update before calls can be enabled.

- **Apple** uses the existing Rust and Xcode build phases. Set `CMAKE` to the absolute executable path and include its directory in `PATH`. Pass the build setting through to `xcodebuild` when the build environment filters shell variables. CMake 3.30.5 was verified on both Mac architectures, arm64 iOS and the arm64 simulator.
- **Android** uses SDK packages `cmake;3.30.5` (including Ninja) and `ndk;27.1.12297006`. Gradle resolves the SDK path. The ARM64 bridge targets API 24 and requires 16 KiB segment alignment.
- **Windows** uses MSVC, the Windows SDK and CMake. From `apps/desktop/windows`, run `cargo build --locked --manifest-path transport/Cargo.toml --features voice` and the corresponding `cargo test`. The resulting `pepper-transport.exe --voice-version` must print `pepper-voice/1`. Adding `--observation --home` must print `pepper-voice/1+observation+home`. Packaging needs the same feature on the release helper. Omitting it leaves calling unavailable.

The Apple and Android bridges expose foreground one-to-one voice without a separate build switch. All clients still check node and contact support. Private forwarding requires [operator configuration](../../apps/node/README.md). The `approved-home-loopback` feature is for isolated tests only.

## Optional capabilities

Passing the isolated call tests does not enable any capability. Check the advertised capability and native surface on both devices. The visual exchange requires a direct connection. A private home only carries voice.

| Platform | Review build behavior | Activation requirements |
| --- | --- | --- |
| Mac | Camera, screen selection and viewing on compatible hardware | Check the purpose strings and the camera and audio-input entitlements on both signed architectures. Verify explicit picker selection and cancellation. |
| iOS | Camera and viewing from iOS 16.4. Send with PepperBroadcast on 16.4–26 or the system ScreenCaptureKit picker on 27+. | Check camera, microphone and screen capture purposes, ScreenCaptureKit weak linkage, audio and screen-capture background modes and the live call lease. Verify the embedded extension and isolated App Group after an upgrade. |
| Android | Camera and viewing where codecs and hardware support them. Screen sending on Android 14+ in continuation builds. | Verify microphone and mediaProjection service types and permissions in the merged app. Exercise fresh system selection with a visible notification, denial, screen resize, cancellation and stop. |
| Windows | Video and sharing with the `visual-call` feature and supported hardware | Run `--visual-self-test` at both executable paths. Confirm the presenter can decode, resize, hide and exit under a new isolated profile. Probe `--visual-version` separately on the installed machine and check `--camera-present` before offering video. |

Group voice is independent of camera support. Apple, Windows and Android clients support foreground groups of exactly three people. All three accounts must have compatible foreground sessions, a common authenticated home and the same verified roster. Every new edge needs a fresh identifier and both endpoints’ approval. Each pair can discover public UDP addresses on its own media sockets after both people join. An invitation alone must never start discovery. Group audio is direct only.

## Local voice checks

Run from the repository root on macOS with Python 3, Node.js 22.18+ with TypeScript support, Rust, Xcode command-line tools and CMake on PATH. Both Rust dependency sets must already be cached. Cargo runs offline with two build jobs and the committed locks.

```fish
set -lx SDKROOT (xcrun --sdk macosx --show-sdk-path)
set -lx PATH /usr/bin $PATH
set -lx CC /usr/bin/clang
set -lx CXX /usr/bin/clang++
set -lx CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER /usr/bin/clang
set -lx MACOSX_DEPLOYMENT_TARGET 14.0
python3 tests/calling/run.py
```

The runner builds native audio and operator test executables, then runs twelve opt-in tests sequentially. Each uses a local signaling relay. The first eight use two disposable accounts and a second device for the recipient. The first topology has one temporary Pepper home. The federated topology starts two independent node processes. It checks that a token from one home is rejected by the other and that a non-contact invitation leaves no call or history on the recipient. It then pairs the accounts, probes the remote capability and waits for authenticated owner updates.

The third test repeats the federated call with discovery enabled. Two Node.js processes use the actual mobile `createCalls` controller and an `iroh://` URL from each paired account. The harness supplies synthetic consent and delivers owner updates, and pipes the controller's setup commands into the authenticated node API and native voice workers. Both controllers must reach Direct through `voiceConnectObserved`. The harness takes over for the audio phases and teardown.

The production owner omits loopback candidates. The test needs an advertised IPv4 address. In the test only, the harness uses the authenticated grant's IPv4 port on `127.0.0.1` because the fixture owner listens on all IPv4 interfaces. It preserves the independently pinned account ID. The returned address must exactly match the native worker's original media socket. The test rejects pre-answer requests, sibling access, repeated grants, mismatched generations or endpoints, unpaired observers and replayed reports.

## Private fallback

The fourth test starts two fresh node processes, each with synthetic paired devices. Only the recipient's home hosts a private forwarding listener. Its key must differ from both account IDs. To use the node’s test-only loopback listener, the runner temporarily links its checked-in sources, manifest, lock and fixtures under `apps/node/target` and compiles `operator.rs` as an integration test. It removes the links after building.

Two mobile controllers negotiate the same grant through `startHomeTrials` and pass it to the native worker before blocking on connect. The workers keep the authenticated peer IDs but replace direct IPs with reserved loopback UDP sockets that never respond. The caller must see the peer’s home and the recipient must see their own. The fixture checks pre-answer and sibling denials, an unrelated host ID and incorrect listener keys. It also checks that addresses appear only after both sides approve.

After the audio phases, the recipient withdraws the grant. The other controller’s grant cannot renew. Both native workers must report a missing route and stop playout within three seconds, before either device closes its handle. Only then does the test advance each controller’s clock to verify that it stays in Reconnecting at 29,999 ms and closes at 30,000 ms. The printed withdrawal time includes these simulated ticks. The harness owns the final end request and verifies history on all three devices. This case exercises one home with unreachable direct candidates. It does not simulate changing networks, two competing homes or a grant renewal during a long call.

## Recovering a direct path

The fifth test repeats the private call through the three audio phases, then keeps the home available while the first direct handshake times out naturally. Each controller ticks in real time, checks native liveness, renews its home grant and receives an authenticated owner update for the peer’s next offer. The test requires fresh generation 2 endpoint IDs, exact loopback offers from the other account and a change to Direct on both controllers. It rejects a second permission request, native open or connect. No addresses are redirected for this second handshake.

The fixture then withdraws the private grant, checks renewal denial and sends a fourth second of duplex tones through the same native handles. Both must still report a live direct path. All three devices must see one completed call. The reported time to Direct includes the initial timeout and the audio phases. This verifies recovery with reachable loopback candidates. It does not measure audio gaps during the switch, real roaming or NAT traversal. Owner address discovery is exercised separately in the third test.

## Video invitation and sharing

The sixth test uses two distinct homes and two real `createCalls` controllers with synthetic permission responses. Each owner advertises `callsMedia: 1`, and the two homes negotiate `pepper/calls/3`. The caller chooses Video. The recipient’s voice-only sibling must not ring. The selected recipient chooses Voice and receives the caller’s capabilities in the initial acceptance response. Waiting for a later update would miss a regression where the controller committed to an audio-only transport. The recipient must never request camera permission or publish a camera frame.

This case simulates an older native bridge by omitting the dual-track fields and using unscoped source commands. The caller chooses sharing while the camera is on. Pepper must stop the camera before publishing the screen. After they stop sharing, the recipient presents. At each step both controllers and both homes must agree on who is publishing. The test rejects overlapping presenters and stale submissions from a stopped source. It compares the received H.264 access unit byte for byte and checks its source, dimensions, generation and current remote epoch. The embedded test inputs are 16×16 x264 Baseline Annex B keyframes generated from solid blue for camera and red for screen, with SEI removed. FFmpeg is unnecessary at run time.

Both workers exchange synthetic Opus throughout the source switches. Each active source stays selected for at least 400 ms. After the first ten frames, each direction must recover the remote tone in at least 90% of 20 ms intervals with at most five consecutive misses. The reported time includes controller startup, the scripted holds and shutdown. All three devices must see a single completed video entry. The fixture exercises transport and control, with no capture, OS permissions, video rendering, network handover or sustained video quality measurement.

## Voice to simultaneous cameras and screen sharing

The seventh test starts a voice call between two homes. The controllers first enable their cameras one at a time, then stop and enable them together. Each new publication must deliver the expected H.264 keyframe to the opposite worker. Both homes must report the correct local and remote camera states while the original call timer and duplex Opus continue.

With both cameras active, each person takes a turn sharing. Both homes must still report both cameras, and only the presenter can publish a screen. Each turn verifies ten samples per track on the original handles. The two tracks from the presenter alternate opposing colors. The receiver checks the interleaved frames against the expected bytes, timestamps and per-track epochs. Stopping the first share leaves both cameras live. The second presenter stops their camera during sharing, continues sending screen frames, then stops sharing and stays off. The workers synchronize samples to avoid superseding unread keyframes. This tests independent delivery and consent, not throughput or display frame rate.

## Background continuation

The eighth test backgrounds both controllers during an answered video call. Each paired home must advertise `callsContinuation: 1`. The fixture simulates the native lease timer and requires a positive budget of at most 45 seconds for the exact call ID. The controllers must turn off the camera, keep exchanging synthetic audio and renew only the answered call. Wrong-call and sibling requests must return no live call. On foreground return the camera must stay off. After hangup the recipient checks the caller’s video eligibility before the caller refreshes history. This exercises controller and node behavior without suspending a device or running an OS background service.

## Three-person voice

The ninth test enrolls Alice, Bob and Carol on one home, recovers a second Alice device and creates a real group through the authenticated API. Three independent `withGroupCalls(createCalls, …)` controllers use the returned rosters and owner wake revisions. Each starts its own native worker only after explicit synthetic consent. The test checks the unavailable third device, unsupported group video and rejected sibling takeover.

While Carol joins, the harness delays Bob’s next sync until the Alice–Carol edge is ready. Carol must receive silence throughout the pending phase and Alice and Bob must continue hearing each other. Once all three are admitted, each native worker feeds a different synthetic tone into its single capture input. After ten settling frames, at least 45 of the next 50 mixed frames must contain all expected remote tones together, with no unexpected participant audible. The test mutes and unmutes Bob, removes Carol, checks continuity of the original edge and call timers, then verifies completed history on all four devices. Bob cancels a second invitation. Opening Alice’s call history must clear the missed count on her other device without a message, while Carol’s missed count stays at one.

The worker uses the group C ABI and real direct loopback media. The test simulates permission, lease timers and user actions. It does not exercise OS audio hardware, app UI, cross-home group calls or network handover.

## Incoming calls on a sleeping device

See the [incoming voice call reliability review](RINGING.md) for the design references, failure cases and limits of these checks.

Run `python3 tests/calling/run.py --ring` for just the three incoming voice cases. They create a trusted pair and a third account with one-way contact membership on a disposable home. The recipient registers one device for ringing without sending a foreground call sync. The home substitutes an in-memory event channel for the notification gateway. The harness checks the exact event fields and verifies that an untrusted caller cannot ring the recipient or see their availability. A ring credential cannot read the mailbox or call history.

The first case starts a fresh native process with only the paired account ID, scoped credential, opaque event and original deadline. The caller must remain unconfirmed after native resolution. Two simulated presentation callbacks on the same handle produce a single aggregate indication without revealing the scoped event or answering. A simulated system answer connects two real Iroh media workers. Audio stays unavailable until activation. The test checks both directions with generated Opus tones, caller mute and resume, denies a late answer and a visual upgrade from a second device, then verifies one completed entry on every device. After the winning device returns to the foreground, its authenticated visual grant permits both workers to enable cameras on the existing voice handles. Each must receive ten alternating red and blue keyframes in order while still exchanging tones.

The second case checks cancellation, a stale event during a newer call, a foreground sibling winning, and logout. It withholds the stop notification and resolves a duplicate near the end of the original 30 seconds. Both the native engine and call history must honor the original deadline.

The recovery case uses Pepper’s foreground caller controller and the same native receiver. The caller dials a silent UDP socket for the first direct attempt. Both devices must approve the recipient’s loopback home, and the caller must show the peer’s home while audio travels through it. The next attempt exchanges fresh direct offers. After the caller reports Direct, the fixture withdraws the home grant, rejects its renewal and checks another second of duplex audio on the original handles. The elapsed times include controller startup and the three scripted tone phases before recovery.

These cases simulate delivery and system actions. They never contact APNs or FCM, suspend an app, activate a microphone or test a physical lock screen. They leave production ringing disabled.

## Audio and timing

Only the first answer may exchange media offers. The two native workers exchange their addresses through the authenticated calls API. Test media endpoints bind to loopback and disable Iroh relays. Before connecting, the caller verifies that the authenticated offer with all IP candidates removed cannot start media. No microphone, speakers, app installation, personal accounts or external services are required.

Each worker injects a different synthetic tone into the production capture ABI. The first five tests and the sleeping-device audio case check decoded remote audio via the playout ABI during three one-second phases. They skip ten 20 ms frames after each transition for jitter and codec settling. Of the next 40 frames, at least 30 must arrive and carry the expected remote frequency when audible. In the muted direction every received frame must have low RMS and no significant remote tone. The reverse stream continues throughout. The three direct voice cases also end twice and check for a single completed history entry without media offers.

The output reports elapsed time from invite to both workers connecting, including local test RPCs, and time from the start of each phase to detection of the remote tone in playout. Discovery and private fallback start their timers before launching both controllers, so their setup times include Node.js startup. The first duplex measurement covers software audio on loopback. It excludes hardware latency, system audio processing, user response time, NAT traversal, public networks and the UI.
