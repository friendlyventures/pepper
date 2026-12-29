# Voice acceptance on one and two homes

## Native builds

The native Rust crate builds Opus from source through CMake. Use the checked-in Cargo locks and package `LICENSE-VOICE.txt` with each app. Existing mobile binaries need a native update before calls can be enabled.

- **Apple** uses the existing Rust and Xcode build phases. Set `CMAKE` to the absolute executable path and include its directory in `PATH`. Pass the build setting through to `xcodebuild` when the build environment filters shell variables. CMake 3.30.5 was verified on both Mac architectures, arm64 iOS and the arm64 simulator.
- **Android** uses SDK packages `cmake;3.30.5` (including Ninja) and `ndk;27.1.12297006`. Gradle resolves the SDK path. The ARM64 bridge targets API 24 and requires 16 KiB segment alignment.
- **Windows** uses MSVC, the Windows SDK and CMake. From `apps/desktop/windows`, run `cargo build --locked --manifest-path transport/Cargo.toml --features voice` and the corresponding `cargo test`. The resulting `pepper-transport.exe --voice-version` must print `pepper-voice/1`. Adding `--observation --home` must print `pepper-voice/1+observation+home`. Packaging needs the same feature on the release helper. Omitting it leaves calling unavailable.

The Apple and Android bridges expose their methods without a separate build switch. All clients still check node and contact support. Private forwarding requires [operator configuration](../../apps/node/README.md). The `approved-home-loopback` feature is for isolated tests only.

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

The runner builds native audio and operator test executables, then runs five opt-in tests sequentially. Each uses a local signaling relay, two disposable accounts and a second device for the recipient. The first topology has one temporary Pepper home. The federated topology starts two independent node processes. It checks that a token from one home is rejected by the other and that a non-contact invitation leaves no call or history on the recipient. It then pairs the accounts, probes the remote capability and waits for authenticated owner updates.

The third test repeats the federated call with discovery enabled. Two Node.js processes use the actual mobile `createCalls` controller and an `iroh://` URL from each paired account. The harness supplies synthetic consent and delivers owner updates, and pipes the controller's setup commands into the authenticated node API and native voice workers. Both controllers must reach Direct through `voiceConnectObserved`. The harness takes over for the audio phases and teardown.

The production owner omits loopback candidates. The test needs an advertised IPv4 address. In the test only, the harness uses the authenticated grant's IPv4 port on `127.0.0.1` because the fixture owner listens on all IPv4 interfaces. It preserves the independently pinned account ID. The returned address must exactly match the native worker's original media socket. The test rejects pre-answer requests, sibling access, repeated grants, mismatched generations or endpoints, unpaired observers and replayed reports.

## Private fallback

The fourth test starts two fresh node processes, each with synthetic paired devices. Only the recipient's home hosts a private forwarding listener. Its key must differ from both account IDs. To use the node’s test-only loopback listener, the runner temporarily links its checked-in sources, manifest, lock and fixtures under `apps/node/target` and compiles `operator.rs` as an integration test. It removes the links after building.

Two mobile controllers accept the first-call notice, negotiate the same grant through `startHomeTrials` and pass it to the native worker before blocking on connect. The workers keep the authenticated peer IDs but replace direct IPs with reserved loopback UDP sockets that never respond. The caller must see the peer’s home and the recipient must see their own. The fixture checks pre-answer and sibling denials, an unrelated host ID and incorrect listener keys. It also checks that addresses appear only after both sides approve.

After the audio phases, the recipient withdraws the grant. The other controller’s grant cannot renew. Both native workers must report a missing route and stop playout within three seconds, before either device closes its handle. Only then does the test advance each controller’s clock to verify that it stays in Reconnecting at 29,999 ms and closes at 30,000 ms. The printed withdrawal time includes these simulated ticks. The harness owns the final end request and verifies history on all three devices. This case exercises one home with unreachable direct candidates. It does not simulate changing networks, two competing homes or a grant renewal during a long call.

## Recovering a direct path

The fifth test repeats the private call through the three audio phases, then keeps the home available while the first direct handshake times out naturally. Each controller ticks in real time, checks native liveness, renews its home grant and receives an authenticated owner update for the peer’s next offer. The test requires fresh generation 2 endpoint IDs, exact loopback offers from the other account and a change to Direct on both controllers. It rejects a second privacy prompt, permission request, native open or connect. No addresses are redirected for this second handshake.

The fixture then withdraws the private grant, checks renewal denial and sends a fourth second of duplex tones through the same native handles. Both must still report a live direct path. All three devices must see one completed call. The reported time to Direct includes the initial timeout and the audio phases. This verifies recovery with reachable loopback candidates. It does not measure audio gaps during the switch, real roaming or NAT traversal. Owner address discovery is exercised separately in the third test.

## Audio and timing

Only the first answer may exchange media offers. The two native workers exchange their addresses through the authenticated calls API. Test media endpoints bind to loopback and disable Iroh relays. Before connecting, the caller verifies that the authenticated offer with all IP candidates removed cannot start media. No microphone, speakers, app installation, personal accounts or external services are required.

Each worker injects a different synthetic tone into the production capture ABI. The test checks decoded remote audio via the playout ABI during three one-second phases. It skips ten 20 ms frames after each transition for jitter and codec settling. Of the next 40 frames, at least 30 must arrive and carry the expected remote frequency when audible. In the muted direction every received frame must have low RMS and no significant remote tone. The reverse stream continues throughout. The three direct cases also end twice and check for a single completed history entry without media offers.

The output reports elapsed time from invite to both workers connecting, including local test RPCs, and time from the start of each phase to detection of the remote tone in playout. Discovery and private fallback start their timers before launching both controllers, so their setup times include Node.js startup. The first duplex measurement covers software audio on loopback. It excludes hardware latency, system audio processing, user response time, NAT traversal, public networks and the UI.
