# Release discovery and update routes

Pepper's backend Worker serves the public release index, signed Mac updates and bot documentation. A private operations workflow checks TestFlight, Google Play and the signed Node release hourly after those channels are enabled. It verifies the latest signed Windows release separately. A maintainer can request an immediate check from the operations repository with the reviewed public main SHA. GitHub can delay scheduled jobs, so monitor the workflow and the public download page after a manual rollout.

TestFlight and signed Node releases warn within 14 days of expiry. Renew early and verify both the public feed and install link from an eligible device.

The [public release index](https://updates.peppermessenger.com/releases) is the single source of advertised mobile and node versions. iPhone and Android check on cold start and each return from the background. They retry failed checks after reconnecting. The index cannot change a download URL or install software.

| Channel | Evidence required to advance |
| --- | --- |
| TestFlight | Public offers require a valid, unexpired build approved and in testing for Pepper Public. Internal offers also include builds available to the automatic internal group before external submission or during review. |
| Google Play | The internal track has one published release with one active version code. A signed bundle or upload alone is insufficient. |
| Node | The Cargo.toml version and latest have the same public registry digest with Linux amd64 and arm64 images. The public node manifest has the matching version and a valid Pepper signature and is in date. The publishing workflow checks each binary before pushing. This never upgrades a running node. |
| macOS | The [release job](../desktop/macos/RELEASE.md) publishes the signed Sparkle feed and checks the public page, appcast, ZIPs and deltas against the verified package. |
| Windows | The [publisher](../desktop/windows/README.md) verifies the signed public updater manifest and installer. The scheduled workflow independently checks the latest signed release. The reviewed site configuration controls the download link. |

The optional `X-Pepper-TestFlight-Review` header records the latest pre-public build, upload time and last verification time in milliseconds. Its offer expires after 24 hours. `X-Pepper-TestFlight-History` retains up to 16 verified intervals, including overlapping reviews, solely to identify earlier internal installs. Both headers keep the public JSON compatible with older clients.

An internal-only build or evidence of installing or opening a build during its verified interval lets Pepper remember internal access on that installation across upgrades and sign-outs. A shared build number alone is ambiguous. Unknown installations receive public offers only. No Apple identity or install date goes to the server. TestFlight controls actual access.

## Access and failures

Set `PEPPER_REPOSITORY_ID` in the Worker build environment to one private publisher repository ID. The current production binding is the private `friendlyventures/pepper` ID; after the operations publisher passes its identity probe, change it to the private `friendlyventures/pepper-ops` ID. The Worker accepts exactly one ID at a time. A missing or unknown ID leaves promotion disabled. Seed `releases.json` in the `pepper-ota` bucket with an empty JSON object exactly once. A missing or corrupt index blocks writes to protect internal tester history.

The Worker uses separate custom domains for updates, media, documentation and the public site. Its `/macos/` and bot guide routes read exact signed-release assets from the private `pepper-assets` R2 bucket.

### Mac update and bot guide storage

The Worker serves signed Mac updates at `updates.peppermessenger.com/macos/` and bot guides at `docs.peppermessenger.com`. The production `PEPPER_MAC_ASSETS_SOURCE=r2` binding reads only reviewed paths from `pepper-assets`. A missing object fails closed. The Pages source setting remains a temporary rollback while the old Pages site exists.

After Pages is retired, the trusted Mac publisher first verifies the signed app, feed, archives and deltas with `apps/desktop/macos/scripts/release.py`. In an isolated Python environment, install `scripts/mac-assets/requirements.txt` with its pinned hashes. Set `PEPPER_ASSETS_R2_ACCOUNT_ID`, `PEPPER_ASSETS_R2_ACCESS_KEY_ID` and `PEPPER_ASSETS_R2_SECRET_ACCESS_KEY` from a token scoped to the `pepper-assets` bucket. The account ID is not a secret; keep the access keys in the publisher environment. Then run `python3 scripts/mac-assets/sync-r2.py dist/artifact.tar --signed-artifact --stage --verify-production` on that exact artifact. This mode uses R2's S3 API, validates the artifact allowlist, Sparkle enclosure names, lengths and signature fields, uses the reviewed MIME map, checks the current R2 feed to prevent rollback, reads every object back, and publishes the appcast last. The production check compares exact GET and HEAD bytes and MIME types at both live domains, plus 206 and 416 responses for the feed and latest archive. The script does not cryptographically verify Sparkle signatures itself, so it must run only in the trusted publisher after `release.py` succeeds. A scheduled read-only `--signed-artifact --verify-r2` can catch later drift.

Run `--verify-production` after every signed Mac publication to check live GET and HEAD for the feed and guides, a ZIP byte range (206), an unsatisfiable range (416), Content-Type and the signed appcast. The R2 route has already passed these checks against the current signed release. Reverting the source setting to `pages` restores the old upstream only while that Pages site exists.

To test a routing change before production, deploy the separate [staging Worker](../../scripts/mac-assets/wrangler.staging.jsonc) in the Friendly Ventures account. It exposes only copied public assets through `/updates/macos/` and `/docs/` on a temporary workers.dev name. Run the staging script with `--staging-url` to compare its responses and bytes with the trusted artifact, then delete the probe with `wrangler delete pepper-assets-staging`. It has no production routes or release secrets.

Configure `PEPPER_APP_STORE_ID` and `PEPPER_TESTFLIGHT_LINK_ID` in the private `ios` release environment. The App Store Connect client verifies that the numeric ID belongs to `com.friendlyventures.pepper` before reading or changing a build. The hosted job reconstructs `PEPPER_APP_STORE_CONNECT_API_KEY_PATH` in temporary storage from its environment secret. The public link ID selects the verified external group. Internal testing can start without that group. The iOS update button uses `https://testflight.apple.com/v1/app/6852238584`.

The Android workflow checks an unsigned build by default. Request `sign=true` to retain signed APK and AAB files. Both mobile release jobs require the Pepper signing certificate at `apps/mobile/certs/pepper.pem`, enabled updates and a `pepper-ios-X.Y.Z` or `pepper-android-X.Y.Z` runtime. Keep the private key outside the checkout and set `PEPPER_OTA_KEY_PATH` only on the OTA signing machine. Never reuse another app’s runtime or bucket.

The hosted `android-play` job reconstructs a mode-600 service account file at `PEPPER_PLAY_READER_PATH` from its environment secret. Enable the Android Publisher API and grant the identity read-only app information access to Pepper only. Missing or invalid credentials fail the Play check and leave Android unchanged. See [Android distribution](../mobile/ANDROID.md) for APK limitations.

The Worker checks the short-lived GitHub identity against the configured private publisher's `release-feed.yml` workflow on `main`. It updates only the index in R2, preserves internal build history, rejects racing writes and ignores older versions during normal promotion. The job reads the public response back. A failed provider check leaves its channel alone while other checks proceed. [Signed mobile over-the-air updates](../../docs/mobile-releases.md#over-the-air-updates) use separate manifests and signing keys.

## Changelog

Record each verified release in [the release history](src/changelogData.js). Follow the [editorial and publishing checklist](../../docs/changelog.md) and run `npm run check:changelog` at the repository root. The [website](https://peppermessenger.com/changelog) and [RSS feed](https://peppermessenger.com/changelog.xml) use the same entries. Download eligibility still comes from the release index.

## Pepper News

The existing Worker serves a public, read-only channel at `https://updates.peppermessenger.com/news.json`. The home node syncs each account’s subscription and highest read post. It never sends a subscriber list to the publisher. The client waits for the authenticated subscription before checking the feed. While subscribed it checks on first use, then at most every 30 minutes in the foreground, with a shorter retry after failures. Cloudflare sees ordinary HTTPS requests, including the device’s IP. Requests contain no Pepper account or node identifiers. Leaving the channel stops news checks on that device and syncs to the others. It has no effect on software updates.

### Preparing a post

Follow [the Pepper News editorial guide](../../scripts/news/README.md) for post selection, visual style, the looping video review and publication checks. See [the emoji demo](../../scripts/news/emoji.md) for a reproducible capture.

1. Add the screenshot or video poster to `news-media/`. Optionally pair it with a silent H.264 MP4, same dimensions, fast start, up to 15 seconds and 3 MiB. Keep posters under 1 MiB. Supply useful alt text. Check each frame for personal data.
2. Append to `news.json` with a higher integer ID and a UTC publication time. Never reuse IDs. Use plain text. Keep the most recent 60 posts in the served index.
3. In `apps/backend` run `npm run news` with FFmpeg installed to validate the edition. Use `npm run news -- --local` to stage the index and files in local R2.
4. After editorial approval and release verification, use one publisher at a time. Run `npm run news -- --publish` with a dedicated `pepper-ota` bucket-scoped R2 S3 key (`PEPPER_R2_ACCOUNT_ID`, `PEPPER_R2_ACCESS_KEY_ID`, `PEPPER_R2_SECRET_ACCESS_KEY`). The script uploads content-addressed media, reads it back, replaces the index last and checks the public response. Check the new card, playback and read state on a paired test account.

## Passkey associations

By default only Pepper can use passkeys for `peppermessenger.com`. To authorize another first-party app for passkeys, review its installed signing identity and set its public identifiers in the Worker build environment and the shell that runs [preflight](../../docs/launch.md). Keep these values in the deployment configuration for every release while access is required. A Worker deploy requires `PEPPER_REPOSITORY_ID`, `PEPPER_TESTFLIGHT_LINK_ID` and all four `PEPPER_CREDENTIAL_*` variables to be present in the shell; set optional values explicitly to an empty string when disabled. The deploy fails before upload if any is absent. Verify the live association files after changing a grant.

- Apple uses `PEPPER_CREDENTIAL_APPLE_ID`, the complete application identifier including the team prefix.
- Android requires both `PEPPER_CREDENTIAL_ANDROID_PACKAGE` and `PEPPER_CREDENTIAL_ANDROID_CERTS`. Supply the latter as comma-separated SHA-256 fingerprints in uppercase colon-separated hex. Use only the approved installed signing certificates for that package.

### Android passkey manager compatibility

Leave `PEPPER_CREDENTIAL_ANDROID_LINK_SCOPE` empty by default. Some passkey managers also check `delegate_permission/common.handle_all_urls`. This grants real URL handling authority. Before enabling it, verify that **every distributed build** of the companion has no matching `VIEW` intent filter for `peppermessenger.com`, including broad or wildcard filters. Repeat this check before each release.

For an approved exception, set the scope to the literal `package@fingerprint1,fingerprint2` with the exact package and complete set of approved fingerprints sorted lexicographically in uppercase colon-separated hex, without spaces. Pin this value independently at review time. Never derive it automatically during deployment. A missing or mismatched scope leaves a valid companion with credential access only. Preflight blocks mismatches.

To remove URL authority, clear the scope and redeploy, leaving the package and certificates in place for passkeys. Allow for cached associations to refresh. Verify both association files before and after deployment and check passkey use and link routing with both apps installed. Only Pepper should open Pepper links.

## Confirmed withdrawals

An expired public TestFlight build, its disabled public group link, or an expired signed node manifest can withdraw the matching version. If Play returns a lower published version, the job checks the track twice before replacing the old offer. A withdrawal names the exact previous version. A newer publication wins a race. The job verifies the public response after updating.

Failed requests and ambiguous or empty store results preserve the existing offer. Investigate failed discovery, including a missing Play release or a TestFlight build without confirmed public eligibility. Check the actual tester group and the download page. Use the manual procedure if an unavailable version is still advertised.

## Emergency withdrawal

Disable the release workflow and wait for active promotions to finish. Download the live index with `curl -fsS https://updates.peppermessenger.com/releases -o /tmp/pepper-releases.json`. Remove or correct only the affected entry. From the repository root with a dedicated `pepper-ota` bucket-scoped R2 S3 key, run `npm run releases -w backend -- --restore /tmp/pepper-releases.json` and verify the public response. Resolve the underlying release before re-enabling the workflow so it cannot reannounce the withdrawn version.
