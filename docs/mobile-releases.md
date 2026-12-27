# Publishing mobile releases

These steps are for maintainers in the release repository. Run commands from the repository root on a reviewed commit. For local builds, see the [development guide](development.md).

## Choose a release path

Use a signed over-the-air update for JavaScript and assets that work with an installed runtime. Changes to native modules, native configuration or the signing certificate need a new app build.

Before a native change, increment the affected runtime in [app.json](../apps/mobile/app.json). Use `expo.runtimeVersion` for iOS (`pepper-ios-X.Y.Z`) and `expo.android.runtimeVersion` for Android (`pepper-android-X.Y.Z`). Bump both for shared native changes. Ship the new builds before publishing JavaScript that depends on them. Older builds continue to use the manifest for their runtime.

## TestFlight

The [iOS workflow](../.github/workflows/ios.yml) runs on request from main. Leave **Upload to TestFlight** unchecked for unsigned validation. For a release, update [What to Test](../apps/mobile/TESTFLIGHT.md), review export compliance if encryption changed, and run

```sh
gh workflow run ios.yml --ref main -f testflight=true
```

The workflow run number becomes the build number. The signing runner needs `PEPPER_APP_STORE_CONNECT_API_KEY_PATH`, `PEPPER_APP_STORE_CONNECT_API_KEY_ID` and `PEPPER_APP_STORE_CONNECT_ISSUER_ID`. In App Store Connect, use the app record for `com.friendlyventures.pepper` and enable automatic distribution to the internal group.

After processing, verify that internal testers can install the build. The [release feed workflow](../.github/workflows/release-feed.yml) nominates the build for Pepper Public review and enables tester notification. Scheduled checks retry if processing or a previous review delays submission. To retry immediately, run

```sh
gh workflow run release-feed.yml --ref main -f check_play=false -f nominate_ios=true
```

Verify external approval and distribution before advertising the build to public testers. Check that the TestFlight link on the [download page](https://peppermessenger.com/download) opens Pepper and offers an approved build. A beta invitation gives access to the app. Joining a node requires a separate invitation or registration.

## Google Play

Follow the [Android release guide](../apps/mobile/ANDROID.md) for signing, Play testing tracks and verification. Check the version offered to testers on each supported track before promoting the update in the app.

## Over-the-air updates

On the build Mac, authenticate the Cloudflare CLI for the `pepper-ota` bucket. Set `PEPPER_OTA_KEY_PATH` to the private signing key outside the checkout. Only the verification certificate belongs in Git. The bundle and update endpoint are public. Keep secrets out of them.

Run `npm run ota` for both platforms or `npm run ota:ios` or `npm run ota:android` for one. The [publisher](../apps/backend/scripts/publish-ota.mjs) uploads content-addressed assets first, then publishes a signed manifest for each platform and runtime.

Verify each platform independently on an installed build. If publication stops partway through, check which manifests changed before retrying. To roll back, republish the last known good source for the same runtime.

See the [backend guide](../apps/backend/README.md) for release feeds and Worker deployment.
