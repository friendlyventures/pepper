# Developing Pepper

## Run two nodes locally

On macOS or Linux, install Node.js 26 with npm, stable Rust and a C compiler. From the repository root, run

```sh
npm ci
npm run demo
```

Open each link in a separate browser tab. Select the other account and send a message. The links contain device credentials for the demo. Keep them private.

The [launcher](../scripts/pilot.mjs) starts two nodes, a private Iroh relay and the [demo web client](../apps/web) on loopback ports 17940–17942. Set `PEPPER_PORT` to choose a different starting port. Press Ctrl-C to stop the demo and delete both temporary archives.

## Find the code

| Area | Start here |
| --- | --- |
| Account storage, device API and federation | [Rust node](../apps/node/src) · [Operator guide](../apps/node/README.md) |
| iOS, Android and shared messaging logic | [Mobile app](../apps/mobile) · [Native modules](../apps/mobile/modules) |
| macOS and Windows | [Shared desktop code](../apps/desktop/shared) · [Mac build guide](../apps/desktop/macos/RELEASE.md) · [Windows build guide](../apps/desktop/windows/README.md) |
| Themes and artwork | [Brand assets](../packages/brand/README.md) |
| Notifications | [Push architecture](../PUSH.md) |
| Website, invitations and update feeds | [Cloudflare Worker](../apps/backend/README.md) |

The apps use the same device API as the demo. Message traffic travels between nodes over Iroh. The Worker serves the website and update feeds. It doesn't relay conversations.

On Mac, a separate authenticated Iroh connection (`pepper/wake/1`) listens for changes using the last `wakeRevision` from sync. A change wakes the app even when another window has focus. Periodic sync catches missed updates.

## Build the mobile apps

Run `npm ci` at the repository root if you haven't installed dependencies yet. Expo generates the native projects from [app.json](../apps/mobile/app.json) and config plugins. Rebuild after changing native code or dependencies.

### iOS

On an Apple silicon Mac, install Xcode with the iOS SDK, CocoaPods and Rust via rustup. Build the device and simulator libraries before installing pods.

```sh
apps/mobile/modules/pepper-iroh/build-ios.sh
npm run ios
```

This launches the development client in the simulator and starts Metro. For later JavaScript or TypeScript changes, run `npm run mobile` and open the development build. For a physical device, configure signing in Xcode and run `npm run ios -- --device`. For a Release simulator build, use `ARCHS=arm64 ONLY_ACTIVE_ARCH=YES` and leave signing enabled for Keychain access.

### Android

The [Android guide](../apps/mobile/ANDROID.md) lists SDK and toolchain requirements. To check a release build without publisher credentials, use a disposable checkout with dependencies installed and run

```sh
sh scripts/android-beta.sh 1 --unsigned
```

For local development with an emulator or connected device, run `npm run android -w mobile`.

### Tablet layouts

Open a conversation on iPad or an Android tablet. Drag the divider to resize the chat list or tap it to switch between names and avatars. Rotate the device, then narrow the window until the list hides. Check that the same conversation and draft stay open and that Back returns to the list.

The sidebar width stays on the device because it depends on the display. Pepper fits the saved width to the current window and restores it when space allows. A physical hinge fixes the split.

## Check your changes

Choose checks for the areas you changed. Run these from the repository root. The desktop apps have separate lockfiles and checks in their build guides.

```sh
npm run lint
npm run typecheck
node --test apps/backend/test/*.test.js apps/mobile/test/*.test.mjs
cargo test --locked --manifest-path apps/node/Cargo.toml
npm run test:nodes
```

The last command runs disposable nodes and tests exchange, recovery and media delivery across restarts. For shared UI changes, compare [client behavior](client-parity.md) across all four platforms.

See [publishing mobile releases](mobile-releases.md) for TestFlight, Google Play and signed over-the-air updates.
