# Pepper release checks

Run these checks against the release revision. Record the build, commit, artifact digest, OS and device for each platform. Leave passkeys, tokens, invitation payloads and message contents out of the log.

For each app, over-the-air or node release, [publish the changelog entry](changelog.md) after verifying availability. Run `npm run check:changelog:live` after deploying the website.

## Run the read-only checks

Use Node 24 or newer and GitHub CLI with read access to the Friendly Ventures repositories and Actions variables. Use the same [passkey association settings](../apps/backend/README.md#passkey-associations) as the Worker deployment. No provider or signing credentials are required.

```fish
scripts/pepper-preflight
scripts/pepper-preflight --published
```

The first command verifies release identities, repository metadata, DNS, TLS, web routes, push configuration, update routes, GIF service, map viewer and both app association files. The second also checks the public TestFlight link, all four download pages, documentation, node and Windows release assets, both node image architectures, the release index and the Mac feed.

Exit 1 means a check failed. A GitHub 404 can also mean insufficient access. Complete the manual checks below before announcing availability.

## Provisioning

- Verify name availability, support contacts, privacy disclosures and approved beta audiences. Check domain renewal, registrar lock, DNS and TLS ownership.
- Confirm private repositories `friendlyventures/pepper`, `pepper-hermes` and `dot-pepper-bridge`, and public repositories `pepper-node` and `pepper-windows`. Verify each checkout's remote before publishing.
- Register the app identities and profiles. Review the scope of developer credentials. Use distinct signing material for Pepper OTA, Sparkle, Windows updates and node bundles. Protect and test recovery of keys outside the source tree.

### Hosting and release isolation

For staggered beta launches, set the Actions variable `PEPPER_NODE_RELEASE_PENDING=true` only until the first node release. Remove it immediately after publication. The release feed always checks successful node workflows and any already advertised node. Scheduled Play checks may skip a missing `PEPPER_PLAY_READER_PATH` only before the first public Android entry. Android builds and manual `check_play=true` runs always require the reader.

- Keep `PEPPER_RELEASES_ENABLED` off during setup. Protect `main`, restrict runner access and use the private Pepper repository's numeric `PEPPER_REPOSITORY_ID` in **both** GitHub Actions variables and the backend deployment. Confirm the exact publisher in [releaseFeed.js](../apps/backend/src/releaseFeed.js). Restrict releases to approved workflows. Review runner access to each signing file without copying credentials into workflow logs.
- Deploy the [backend configuration](../apps/backend/cloudflare.config.ts) under `pepper`. Route `peppermessenger.com`, `updates.`, `media.` and `docs.` on that domain. Keep control of every subdomain. Verify the same-account `tenor-api` binding. Create isolated R2 bucket `pepper-ota` and initialize **only a missing** `releases.json` with `{}` before the first promotion. A GET can return an empty object even when the backing object is missing. Check read-back after the first promotion.
- Publish the Pages artifact from the Pepper repository at `https://friendlyventures.github.io/pepper/`. The Worker serves the Sparkle feed and files under `https://updates.peppermessenger.com/macos/` and the public `/bots/` reference and `/llms.txt` on `docs.peppermessenger.com`. Verify privacy, help, setup, download and media routes from an independent network.
- [Push](../apps/push/cloudflare.config.ts) uses `pepper-push` at `push.peppermessenger.com` with fresh Installation state and `PEPPER_ROUTE_KEY` (32 random bytes encoded as lowercase hex), `PEPPER_APNS_KEY`, `PEPPER_APNS_KEY_ID`, `PEPPER_FCM_EMAIL` and `PEPPER_FCM_KEY`. GET `/v1/health` tests local configuration only. Check each new device registration and delivery with the app locked and unlocked.
- [Windows map viewer](../apps/desktop/windows/map/cloudflare.config.ts) uses `pepper-map` on `maps.peppermessenger.com`. Issue a browser token restricted to that domain as `PEPPER_MAPKIT_TOKEN`. Verify an actual map and pin in the packaged app.
- Pin a reviewed 40-character commit of the public node repository as `composeRevision` in [publicConfig.js](../apps/backend/src/publicConfig.js). Exercise the exact Compose instructions on a fresh host. Verify anonymous pulls of the node image and authorized access to private worker images. Check package ownership, source provenance and each supported architecture.

### Native builds and distribution

**Apple.** Team `W2M45J7495` needs `com.friendlyventures.pepper` with `.preview` and `.share` extensions for the applicable platforms. Verify the signed production app and extensions, APNs topic, communication notifications, associated domains `applinks:peppermessenger.com` and `webcredentials:peppermessenger.com`, preview keychain group `W2M45J7495.com.friendlyventures.pepper.preview-key` and the share groups below.

- iOS group `group.com.friendlyventures.pepper.share`. Create a new App Store Connect record and SKU. Set `PEPPER_APP_STORE_ID` to the numeric ID. Configure `PEPPER_APP_STORE_CONNECT_API_KEY_PATH`, `PEPPER_APP_STORE_CONNECT_API_KEY_ID` and `PEPPER_APP_STORE_CONNECT_ISSUER_ID` for the trusted runner. Verify the public TestFlight group belongs to Pepper. Set `PEPPER_TESTFLIGHT_LINK_ID` to its eight-character join code in Actions and load the same value for each backend deployment with `set -x PEPPER_TESTFLIGHT_LINK_ID (gh variable get PEPPER_TESTFLIGHT_LINK_ID --repo friendlyventures/pepper)` in fish. Leave the binding empty to disable public enrollment.
- Mac group `W2M45J7495.com.friendlyventures.pepper.share`. Review the [Mac workflow](../.github/workflows/macos.yml) for certificate, profile, notarization and Sparkle secrets prefixed with `PEPPER_`. Verify the team, production entitlements and nested signatures. Use `publish=true` with `first_release=true` only for an empty Pepper feed. Check notarization, Gatekeeper, both architectures and a subsequent signed Sparkle update.

**Android.** Register `com.friendlyventures.pepper` in Play and Firebase project `fv-pepper-push`. Set up a fresh Play record, app signing, internal testing audience and opt-in link. Provide `PEPPER_ANDROID_KEYS` as an absolute runner directory with `testers.p12`, `password`, `google-services.json` and `maps-api-key`. Give the app-scoped Play reader a separate `PEPPER_PLAY_READER_PATH`. Verify the Firebase sender and grant the push service account only the required send access. Existing Maps billing may be reused with approval and a dedicated Maps SDK key restricted to the new package and actual SHA-1 signing digests.

- `PEPPER_ANDROID_SIGNING_SHA256` is the runner's APK signing certificate in lowercase hex without separators. Obtain the **installed Play** certificate digests independently. Include a private APK certificate in public trust only if that distribution is intentional. Never allow debug certificates.
- Pin approved SHA-256 fingerprints as uppercase colon-separated values in `androidFingerprints` in `publicConfig.js`. Pin those same bytes as comma-separated `android:apk-key-hash:` plus unpadded base64url values in `OFFICIAL_ANDROID_ORIGINS` in [accounts.rs](../apps/node/src/accounts.rs). A node's `PEPPER_ANDROID_ORIGINS` replaces the entire list. Test an unmodified self-hosted node and Play-installed client.

**Mobile updates.** Enable updates in `apps/mobile/app.json` with `codeSigningCertificate` set to `./certs/pepper.pem`, the fresh public RSA certificate. Keep the private key at `PEPPER_OTA_KEY_PATH` on the publisher. Run [the same check as CI](../ci/mobile-release.mjs) before building. Verify signed updates independently on the `pepper-ios-*` and `pepper-android-*` runtimes. Test rejection of the wrong runtime and signer.

**Windows.** Use direct Electron/NSIS distribution, app ID `com.friendlyventures.pepper`, GUID `7941aec9-41be-500f-958a-b01980a0188d` and isolated `%APPDATA%\Pepper`. Provision the Ed25519 public key in `apps/desktop/windows/electron/update-public.pem`. Review the [publisher](../apps/desktop/windows/scripts/prepare-release.cjs) and distinguish installer signing from updater signing. Verify the installed app, protocol handler, notifications, `windows.json`, installer and blockmap on a second Windows host. Verify uninstall and a signed update between Pepper versions.

**Node.** Pin the dedicated Ed25519 public key as unpadded base64url in `apps/node/src/bin/launcher/public.key`. Configure `PEPPER_NODE_KEY_PATH`. Choose `manual_bundles=true` for local bundle publication or configure a scoped `PEPPER_NODE_RELEASE_TOKEN` for automatic publication. Review [compatibility and rollback](../scripts/node-release/README.md) against the candidate. The [node workflow](../.github/workflows/node.yml) needs `publish=true` for publication. Verify signatures and image digests for amd64 and arm64 and a failed-update rollback.

## Verify before announcing availability

1. Confirm that only Pepper opens `/contact`, `/invite`, `/pair` and `/connect` on installed builds. Keep `/bot` for admin handling. Opening a contact must never enroll someone on a node.
2. Set up two disposable nodes. Register a passkey, sign in again and link a second device. Check cancellation, retry, expiry, replay and wrong-account attempts. Verify owner and member permissions.
3. Exercise all four clients. Check history, media, groups, contacts, pin order, synced settings, push notifications and direct and relayed delivery between nodes. Verify bot replies and retries with one consumer per bot.
4. Verify a complete backup and restore on an isolated copy. Include identity keys, databases and media. Never restore a stale snapshot over acknowledged writes.
5. Confirm store eligibility and installation with a tester on each platform. Maintain the reviewed Android and desktop destinations in [publicConfig.js](../apps/backend/src/publicConfig.js). The download pages read the published release index. Android requires a published Play build. iPhone requires an external `ios` build and the TestFlight group binding. Internal builds leave public enrollment closed. Check `/get/iphone` and `/download#ios` after approval, verify the correct group with `scripts/pepper-preflight --published` and try joining with an external account.
