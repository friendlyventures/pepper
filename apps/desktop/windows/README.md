# Pepper for Windows

The Electron renderer reuses the shared mailbox, passkey flows, sync, themes and Mac layout rules. The sandboxed preload exposes fixed operations backed by SQLite, Electron safeStorage, a persistent Rust transport and a separate Windows WebAuthn helper. Session credentials use Windows user encryption. Message history is stored in local SQLite.

## Desktop parity

Shared locations use the same card size, viewer layout, pin tracking and actions as macOS. Apple supplies the map through native MapKit on Mac and [MapKit JS in an isolated frame](map/README.md) on Windows. Only visible cards load map previews. Windows uses the SDK's marker and attribution so the preview needs no server-side signing of shared coordinates. The two SDKs size the marker and arrange the zoom controls differently.

Both desktop apps use the shared models in `../shared` for layout, photo stacks, bot permissions and the quick switcher. Keep geometry, ranking and keyboard behavior there. Windows uses Ctrl+K and native window controls. Pressing Escape or clicking outside the switcher returns focus to the previous control. Recent chat visits stay in this desktop session. Frequent chats are derived from locally available sent messages.

The Electron renderer uses the [Liquid Glass engine](https://github.com/bilalgursen/liquid-glass) under MIT. The source lives in `src/vendor/liquid-glass` and its notice ships from `public/liquid-glass-LICENSE.txt`. One WebGL 2 engine draws the lenses while Chromium blurs the backdrop. The controls keep their layout and input behavior if WebGL is unavailable or the user requests reduced motion, reduced transparency or forced colors.

Keep keyboard focus visible on Windows. The gallery has edge arrows for mouse and keyboard use. Keep the playback bar outside the zoomable video so the timeline and volume controls remain reachable at any scale. When a slider has focus, arrow keys adjust its value. Transcript date chips use a CSS backdrop and edge lighting so long histories do not need a separate canvas for each day.

After building, run `node scripts/switcher-smoke.cjs` for narrow and wide keyboard, draft and scroll restoration checks. Run `npm start -- --smoke-test` for the full demo. Both use temporary profiles. Run `node scripts/parity-smoke.cjs` for the screen matrix with disposable data, including emulated 100%, 125%, 150% and 200% display scaling around the layout breakpoints. Review the Windows workflow’s `windows-screenshots` artifact against the macOS demo before publishing.

## Sign in with a phone

On a signed-in iPhone or Android phone, open **Settings → Link desktop** and scan the code on your own computer. Check the six digits on both screens and approve with your phone’s passkey. You can also scan with your phone’s camera. Never approve a code someone sends you.

The QR expires after two minutes and the desktop receives its own session. Windows doesn’t need Bluetooth or a password manager for phone sign-in. To use your PC’s passkey or join with an invitation instead, select **Use a passkey or invitation**.

## Passkeys

Enable your password manager as a passkey provider in Windows Settings and unlock its desktop app. A browser extension alone does not register a Windows provider. Open a Pepper sign-in link or enter your public node ID and select the manager before creating an account or signing in. If Windows only suggests a USB key, cancel the prompt and select the manager directly in Pepper. **Choose in Windows** keeps the system picker available.

On [WebAuthn API 9 or newer](https://learn.microsoft.com/en-us/windows/win32/api/webauthn/nf-webauthn-webauthngetauthenticatorlist), Pepper asks Windows for available providers and refreshes the list when the app regains focus. Older systems use the system picker. Provider selection stays on the PC. The helper checks the selected provider again before each request. The build downloads a pinned Microsoft header, verifies its SHA-256 digest and loads WebAuthn from Windows at runtime.

If a manager is missing, expand **Missing a passkey provider?** and choose **Refresh providers**. Compare the count Windows returned to this app with the number listed. An entry without a usable authenticator ID can only be tried through **Choose in Windows**. The counts stay on the PC. Windows supplies opaque IDs of variable length. Only a fixed-size lookup key reaches the picker. The helper retrieves the current ID again before each use.

To test with a real manager, use a disposable account. Register, log out, reopen the same node link, choose the same manager and confirm the original archive opens. Repeat with a synced passkey created on another device. Check cancellation and an account from a different node. Never include credential data or node invitation links in test reports.

## Calls on Windows

Voice packages use the `voice` Cargo feature. Keep the existing `--voice-version --observation --home` probe. The helper uses the default Windows communications microphone and output. Minimizing preserves voice. Closing to the tray, locking or suspending releases the call. If Windows invalidates a live audio endpoint, this build ends the session. Pick the new communications device before redialing.

Camera and screen controls require a separate `--visual-version` probe. They are disabled even in a `visual-call` development build while restricted presentation awaits Windows verification. The broker handles the first available camera or a window or display chosen in the system picker. Stop the current source before starting another. Hiding or minimizing the app stops capture. Only geometry and control messages cross the Electron bridge. The native presenter decodes the remote picture and camera preview in a zero-capability AppContainer. Windows adds pan buttons outside the native window because it may intercept drag events. The keyboard controls match Mac.

For sensor-free checks, use the Windows toolchain below with CMake, Media Foundation and the Windows graphics components installed. From this directory run

```cmd
node --test tests/voice.test.cjs
cargo test --locked --manifest-path transport/Cargo.toml --features visual-call --bin pepper-transport -- --test-threads=1
cargo build --locked --manifest-path transport/Cargo.toml --features visual-call
transport\target\debug\pepper-transport.exe --voice-version --observation --home
transport\target\debug\pepper-transport.exe --visual-version
```

Expect `pepper-voice/1+observation+home` and exit code 2 without a visual capability string from the final command. These checks exercise synthetic media and leave capture disabled.

Before enabling video, verify the signed helper and its restricted child at the actual install location. The `Pepper.CallPresenter` profile must already exist. Verify the child's identity, empty capability list, one-process job, read-only input pipe and signal-only acknowledgement. Test parenting, display scaling, resizing, hide acknowledgements, blocked pickers and worker loss with synthetic pictures. If the restricted child cannot open its image, decode or render, keep video unavailable. Never broaden ACLs or move decoding into Electron or the broker.

## Run locally

Use a Windows x64 Visual Studio developer prompt with the Windows 11 SDK, Rust stable MSVC and Node 24. From this directory run

```cmd
npm ci
cargo build --release --locked --manifest-path transport/Cargo.toml
call passkeys\build.cmd
npm run build
npm run typecheck
npm test
npm start
```

Use `npm start -- --smoke-test` for an isolated invitation, demo send and resize check. Use `npm run package` to build the per-user NSIS installer. The installed shortcut and the process share the same application ID for Windows notifications. Alerts require a running session. Closing the window leaves the tray process connected. Quit exits the process.

Alerts start off. Choose Previews, No previews or Off in Settings. Later dismisses the prompt and keeps alerts off. Like macOS, each account remembers its choice on this device through restarts and sign-ins. Other devices and accounts choose independently.

Verify inline replies with a test account and Previews enabled. Close the window to the tray, receive one direct and one group notification from the same author, then reply to each from Notification Center. Check that the window stays hidden and each reply reaches only its originating chat once. Generic alerts should have no input field. Confirm that opening an alert still navigates to its chat, and that reading elsewhere or quitting clears the alerts.

Direct beta installers have no Authenticode signature, so Windows can show an unknown publisher warning on first install. A checksum from the same download location does not establish the publisher's identity. The app verifies an Ed25519 signature on the update manifest and checks the installer digest before launching subsequent updates. Publisher-signed releases additionally require a trusted Authenticode signature naming Friendly Ventures LLC and a timestamp. Contributors can test the Rust transport locally with `cargo test --locked --manifest-path transport/Cargo.toml`; maintainers also run it in the private release workflow.

## Publish a direct installer update

Keep the Pepper Ed25519 verifier in `electron/update-public.pem` stable. Existing clients trust this key for future updates.

1. Increment the version here with `npm version patch --no-git-tag-version`, then merge the reviewed change to public main.
2. Maintainers build and smoke-test that exact public commit in the private `friendlyventures/pepper-ops` Windows workflow. Its `windows-x64` artifact is an unsigned beta. The opt-in `beta_sign` job compares the installer and blockmap with the same run's build digests, signs the updater manifest with the dedicated Windows Ed25519 key, and checks the uploaded four-file artifact again. It does not publish a release. The separate `release_ready` job requires a trusted Authenticode publisher and timestamp; it cannot be used as a fallback for an unsigned beta.
3. Follow the private ops `scripts/windows/BETA-PUBLISHING.md` handoff to create a draft in [Pepper Windows releases](https://github.com/friendlyventures/pepper-windows/releases). Label the first installer **unsigned beta** in the title and notes. Compare the draft's installer, blockmap, `windows.json` and `SHA256SUMS` byte-for-byte with the verified ops artifact before publishing. Keep prior releases and blockmaps available for differential updates.
4. After publication, verify the anonymous latest update and release assets from a credential-free checkout with `node scripts/verify-release.cjs --public`. If verification fails, restore the prior latest release and return the new release to draft. `node scripts/verify-release.cjs --latest` independently checks the currently published updater without requiring this checkout's version.

The beta signer stays disabled until the protected release environment has the reviewed update key and readiness flag. A green build alone does not make a downloadable update. The public download page and installed app use the published, signed manifest after the release handoff.

The publisher-signed path will fail until trusted signing is configured; the unsigned beta path remains available. One route is [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart): create a paid Public Trust account, complete organization identity validation for Friendly Ventures LLC, create a Public Trust certificate profile, then grant an Entra service principal the Certificate Profile Signer role and federate it with the private release workflow. Add an OIDC signing step before the gate; do not upload a self-signed installer or sign the finished NSIS file without regenerating its blockmap. [Microsoft's action](https://github.com/Azure/artifact-signing-action) supports Windows runners and OIDC. An alternative is [SignPath Foundation](https://signpath.org/terms) after the project is publicly established; its certificate identifies SignPath Foundation as publisher, so using it requires a deliberate publisher policy change. Neither service is configured by this repository change.

The per-user installer registers only `pepper:`. Pepper.exe and its shortcuts share the application ID `com.friendlyventures.pepper`. Keep that ID and NSIS GUID `7941aec9-41be-500f-958a-b01980a0188d` stable. Packaged sessions and the single-instance lock use `%APPDATA%\Pepper`, development uses `%APPDATA%\Pepper Development` and signed updates use `%LOCALAPPDATA%\pepper-windows-updater`. The encrypted pending contact review is local to this PC until dismissed, completed or expired. It contains no node registration grant.

The direct installer checks the signed manifest at launch and every four hours. Switching away or closing to the tray lets Pepper prepare the update in the background. A normal quit installs a ready update without reopening the app. Drafts, edits and recordings block automatic installation. Choose **Update** in the title bar and **Update anyway** to restart once despite unsent changes. New work or switching away during the download defers the restart. Pepper reuses cached bytes where possible and verifies the installer again before launching it. Manifest signing is mandatory.

On nodes with in-app updates, owners and admins can check for and install signed node updates in Settings. Only the owner can schedule automatic updates. If both updates are available, **Update** runs the node update first.
