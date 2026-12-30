# Pepper for Linux

The Linux beta targets x86-64 desktops. Linux and Windows build the same Electron renderer and Rust transport in [../windows](../windows). Both use the [desktop controllers](../shared) and the mobile models that macOS uses. Keep interaction rules, account state and navigation in the shared layers. Keep the window frame, shortcuts, notifications, credential storage and media devices in platform adapters. The macOS host depends on AppKit.

## Link a computer

Start with a current Pepper phone and Pepper Node 1.1.7 or later. From **Settings → Link desktop**, scan the desktop QR code and compare the six digits before approving. The node identifies the device as Linux. New accounts and node invitations start on the phone because the local Electron origin cannot use the website's passkeys.

Unlock Secret Service or KWallet before opening Pepper. Pepper refuses to save credentials with Electron's `basic_text` fallback. It uses the same private XDG profile across installations. Keep your wallet when moving between installation methods.

## Desktop behavior

- Close the window or press Ctrl+Q to quit. Minimize for calls and notifications. Some desktop environments hide the tray or omit badges. Click a message notification to return to its conversation. Focused messages have an 800 ms read grace period. An active call invitation uses Pepper’s own ring when the window has focus. With notifications enabled, a background voice or video call shows one generic notification that opens Pepper without answering. Linux desktop environments control the alert sound and its duration, so a notification can be silent or make a single sound even when Windows would loop its ringtone.
- Save shared files to a chosen directory and copy text from Pepper. Linux has no single share picker for the mix of text and files handled by the Windows Share UI. Opening an unfamiliar document reveals it in the file manager for you to choose the application.
- Voice uses PulseAudio or PipeWire's PulseAudio server. Choose a microphone in system settings. The call's output picker uses the connected outputs. A sink monitor cannot be the microphone.
- Direct video and screen sharing require working H.264 encoding and decoding. Capture and playback use separate sandboxed processes. On Wayland, screen sharing needs PipeWire and a working desktop portal. X11 uses an explicit source picker. Check that sharing stops on lock with your desktop environment, especially if using a custom screen locker.

## Choose an installation method

Use the [Linux download page](https://peppermessenger.com/get/linux) and check the package requirements for the current beta.

- **Debian and Ubuntu** can use the signed beta APT repository for normal package manager updates. A standalone .deb also installs the launcher but does not add a repository. The package and command are both named `pepper-messenger`. The name `pepper` belongs to an unrelated package in some distributions.
- **AppImage** runs as a standalone file. Make the verified file executable and replace it with the next verified release to update. It requires unprivileged user namespaces. On systems that restrict them, use the Debian package where available. Keep Chromium sandboxing and system security policies enabled.
- **Nix** uses the same reviewed Debian package pinned by digest and installs it with Nix-provided libraries. Update the profile entry or the input in the system flake.

## Build and verify

Build on an isolated Ubuntu 22.04 worker. Verify the same .deb on Ubuntu 24.04 as well. See [the workflow](../../../.github/workflows/linux.yml) for the exact toolchain and dependencies. From the repository root, run the following using Node 24 and Rust with edition 2024 support.

```sh
(
  cd apps/desktop/windows
  npm ci
  npm run typecheck
  npm run build
  node --test ../shared/*.test.mjs
  npm test
  cd transport
  cargo test --locked --release --features linux-visual
  cargo build --locked --release --features linux-visual
)
bash apps/desktop/linux/tests/audio.sh apps/desktop/windows/transport/target/release/pepper-transport
bash apps/desktop/linux/tests/loopback.sh
bash apps/desktop/linux/package.sh
```

The portable build needs a host that permits Chromium to use unprivileged user namespaces. Use the workflow to install and test the system package and the extracted AppImage as an ordinary desktop user. The smoke test uses a disposable keyring and synthetic conversations. The loopback test uses separate temporary helper builds so tests can use local endpoints without making that behavior configurable in the released binary.

Before publishing, follow [repository preparation and verification](repository/README.md). Use the exact tested artifacts from the reviewed source. Compare release downloads against the signed checksums and test both a clean install and an upgrade. Check the final Nix pin, APT key digest and minimum glibc version before updating the website. Linux updates are handled outside the application.
