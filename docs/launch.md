# Pepper release checks

For a 1.1.x beta or later odd minor, check what changed on each platform and verify delivery to its testers. Run the full checklist for a stable candidate starting with 1.2.0. Record the commit, build, artifact digest and audience for each platform. Leave passkeys, tokens, invitation payloads and message contents out of the log.

Start beta delivery on merge. Record the merge time and the first verified availability time for each channel. Target at most 2 minutes for signed over-the-air updates and under 10 minutes for all other unstable releases. Include queueing, processing and review in elapsed time. Report provider delays separately, even when they account for the entire miss.

Use CI, simulators and emulators for regression checks. Physical device tests are optional for both release lines. Record provider results separately from simulated behavior.

For each app, over-the-air or node release, [publish the changelog entry](changelog.md) after verifying availability. Run `npm run check:changelog:live` after deploying the website.

## Run the read-only checks

Use Node 24 or newer and GitHub CLI with read access to the public Friendly Ventures repositories. Use the same [passkey association settings](../apps/backend/README.md#passkey-associations) as the Worker deployment. No provider or signing credentials are required.

```fish
scripts/pepper-preflight
scripts/pepper-preflight --published
```

The first command verifies release identities, repository metadata, DNS, TLS, web routes, push configuration, update routes, GIF service, map viewer and both app association files. The second also checks the public TestFlight link, all four download pages, documentation, node and Windows release assets, both node image architectures, the release index and the Mac feed.

Exit 1 means a check failed. A GitHub 404 can also mean insufficient access. Confirm the release is available to its intended audience before announcing it.

## Provisioning

- Verify name availability, support contacts, privacy disclosures and approved beta audiences. Check domain renewal, registrar lock, DNS and TLS ownership.
- Confirm the public source repositories `friendlyventures/pepper`, `pepper-node`, `pepper-windows`, `pepper-hermes` and `dot-pepper-bridge`. Release maintainers also need access to the private `pepper-ops` publisher. Verify each checkout's remote before publishing.
- Register the app identities and profiles. Review the scope of developer credentials. Use distinct signing material for Pepper OTA, Sparkle, Windows updates and node bundles. Protect and test recovery of keys outside the source tree.

### Hosting and release isolation

The private `pepper-ops` release feed verifies signed Node offers and can check the Windows updater. Verify [TestFlight](mobile-releases.md#testflight) and [Google Play](../apps/mobile/ANDROID.md) availability separately. Keep provider credentials in their respective private environments.

- Keep `PEPPER_RELEASES_ENABLED` off during setup. Protect the private operations `main` branch and set the backend's numeric `PEPPER_REPOSITORY_ID` to that repository only after its hosted OIDC publisher is verified. Confirm the exact publisher in [releaseFeed.js](../apps/backend/src/releaseFeed.js). Restrict publication to reviewed workflows and short-lived hosted jobs. Keep signing files out of source and logs.
- Deploy the [backend configuration](../apps/backend/cloudflare.config.ts) under `pepper`. Route `peppermessenger.com`, `updates.`, `media.` and `docs.` on that domain. Keep control of every subdomain. Verify the same-account `tenor-api` binding. Create isolated R2 bucket `pepper-ota` and initialize **only a missing** `releases.json` with `{}` before the first promotion. A GET can return an empty object even when the backing object is missing. Check read-back after the first promotion.
- Stage the signed Mac archive and bot guides in the `pepper-assets` bucket, with the appcast promoted last after readback. The Worker serves Sparkle files under `https://updates.peppermessenger.com/macos/` and the public `/bots/` reference and `/llms.txt` on `docs.peppermessenger.com`. Verify privacy, help, setup, download and media routes from an independent network.
- [Push](../apps/push/cloudflare.config.ts) uses `pepper-push` at `push.peppermessenger.com` with fresh Installation state and `PEPPER_ROUTE_KEY` (32 random bytes encoded as lowercase hex), `PEPPER_APNS_KEY`, `PEPPER_APNS_KEY_ID`, `PEPPER_FCM_EMAIL` and `PEPPER_FCM_KEY`. GET `/v1/health` tests local configuration only. For optional live checks, exercise registration and delivery with the app locked and unlocked.
- [Windows map viewer](../apps/desktop/windows/map/cloudflare.config.ts) uses `pepper-map` on `maps.peppermessenger.com`. Issue a browser token restricted to that domain as `PEPPER_MAPKIT_TOKEN`. Verify an actual map and pin in the packaged app.
- Pin a reviewed 40-character commit of the public node repository as `composeRevision` in [publicConfig.js](../apps/backend/src/publicConfig.js). Exercise the exact Compose instructions on a fresh host. Verify anonymous pulls of the node image and authorized access to private worker images. Check package ownership, source provenance and each supported architecture.

### Native builds and distribution

**Apple.** Team `W2M45J7495` needs `com.friendlyventures.pepper` with `.preview` and `.share` extensions for the applicable platforms. Verify the signed production app and extensions, APNs topic, communication notifications, associated domains `applinks:peppermessenger.com` and `webcredentials:peppermessenger.com`, preview keychain group `W2M45J7495.com.friendlyventures.pepper.preview-key` and the share groups below.

- iOS group `group.com.friendlyventures.pepper.share`. Create an App Store Connect record and SKU. Set the numeric `PEPPER_APP_STORE_ID` and the eight-character public `PEPPER_TESTFLIGHT_LINK_ID` in the private operations `ios` environment, and set the same link ID in the backend deployment. Its hosted signing job reconstructs the App Store Connect key from a protected environment secret. Verify the public TestFlight group belongs to Pepper; leave the backend binding empty to disable public enrollment.
- Mac group `W2M45J7495.com.friendlyventures.pepper.share`. Review the maintainer Mac publisher for certificate, profile, notarization and Sparkle credentials. Verify the team, production entitlements and nested signatures. Check notarization, Gatekeeper, both architectures and a subsequent signed Sparkle update.

**Android.** Register `com.friendlyventures.pepper` in Play and Firebase project `fv-pepper-push`. Set up a Play record, app signing, internal testing audience and opt-in link. The hosted build receives only app-embedded Google Services and Maps configuration from the private `android-build` environment. A separate `android` job receives the signing P12 and password. Verify the Firebase sender and grant the push service account only the required send access. Restrict the Maps SDK key to the package and actual SHA-1 signing digests.

- `PEPPER_ANDROID_SIGNING_SHA256` is the APK signing certificate in lowercase hex without separators. Obtain the **installed Play** certificate digests independently. Include a private APK certificate in public trust only if that distribution is intentional. Never allow debug certificates.
- Pin approved SHA-256 fingerprints as uppercase colon-separated values in `androidFingerprints` in `publicConfig.js`. Pin those same bytes as comma-separated `android:apk-key-hash:` plus unpadded base64url values in `OFFICIAL_ANDROID_ORIGINS` in [accounts.rs](../apps/node/src/accounts.rs). A node's `PEPPER_ANDROID_ORIGINS` replaces the entire list. Test an unmodified self-hosted node and Play-installed client.

**Mobile updates.** Enable updates in `apps/mobile/app.json` with `codeSigningCertificate` set to `./certs/pepper.pem`, the public RSA certificate. The private operations `ota` environment holds the signing key and a bucket-scoped R2 S3 publisher key; its hosted job writes the signing key to a temporary file only after the unsigned export passes. Run [the same check as CI](../ci/mobile-release.mjs) before building. Verify signed updates independently on the `pepper-ios-*` and `pepper-android-*` runtimes. Test rejection of the wrong runtime and signer.

**Windows.** Use direct Electron/NSIS distribution, app ID `com.friendlyventures.pepper`, GUID `7941aec9-41be-500f-958a-b01980a0188d` and isolated `%APPDATA%\Pepper`. Keep the Ed25519 public key in `apps/desktop/windows/electron/update-public.pem` stable. Follow the [Windows release process](../apps/desktop/windows/README.md#publish-a-direct-installer-update) and distinguish installer signing from updater signing. Verify the installed app, protocol handler, notifications, `windows.json`, installer and blockmap in an isolated Windows environment. Verify uninstall and an update authenticated by the signed manifest between Pepper versions.

**Node.** Pin the dedicated Ed25519 public key as unpadded base64url in `apps/node/src/bin/launcher/public.key`. Keep the matching private key outside source. Review [compatibility and rollback](../scripts/node-release/README.md) against the candidate. The maintainer Node publisher needs an approved exact public commit and `publish=true` for publication. Verify signatures and image digests for amd64 and arm64 and a failed-update rollback.

## Verify before announcing availability

1. Confirm that only Pepper opens `/contact`, `/invite`, `/pair` and `/connect` on installed builds. Keep `/bot` for admin handling. Opening a contact must never enroll someone on a node.
2. Set up two disposable nodes. Register a passkey, sign in again and link a second device. Check cancellation, retry, expiry, replay and wrong-account attempts. Verify owner and member permissions.
3. Exercise all four clients. Check history, media, groups, contacts, pin order, synced settings, push notifications and direct and relayed delivery between nodes. Verify bot replies and retries with one consumer per bot.
4. Verify a complete backup and restore on an isolated copy. Include identity keys, databases and media. Never restore a stale snapshot over acknowledged writes.
5. Confirm the version and audience in each store or update feed. Maintain the reviewed Android and desktop destinations in [publicConfig.js](../apps/backend/src/publicConfig.js). The download pages read the published release index. Android requires a published Play build. Public TestFlight enrollment requires an external `ios` build and the TestFlight group binding. Internal builds leave public enrollment closed. Check `/get/iphone` and `/download#ios` after approval, verify the correct group with `scripts/pepper-preflight --published` and record whether external testing is active.
