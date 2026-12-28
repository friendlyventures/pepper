# Publishing mobile releases

These steps are for maintainers in the release repository. Run commands from the repository root on a reviewed commit. For local builds, see the [development guide](development.md).

## Choose a release path

Use a signed over-the-air update for JavaScript and assets that work with an installed runtime. Changes to native modules, native configuration or the signing certificate need a new app build.

Before a native change, increment the affected runtime in [app.json](../apps/mobile/app.json). Use `expo.runtimeVersion` for iOS (`pepper-ios-X.Y.Z`) and `expo.android.runtimeVersion` for Android (`pepper-android-X.Y.Z`). Bump both for shared native changes. Ship the new builds before publishing JavaScript that depends on them. Older builds continue to use the manifest for their runtime.

## TestFlight

The private `pepper-ops` iOS workflow runs on request from main. Leave **TestFlight** unchecked for unsigned validation. For a release, update [What to Test](../apps/mobile/TESTFLIGHT.md), review export compliance if encryption changed, select an increasing build number, and run (replace the SHA with the exact reviewed public main commit):

```sh
gh workflow run ios.yml --repo friendlyventures/pepper-ops --ref main \
  -f source_repo=pepper-source -f source_sha=REVIEWED_PUBLIC_MAIN_SHA \
  -f build_number=NEXT_BUILD_NUMBER -f testflight=true
```

After the public repository becomes `friendlyventures/pepper`, set `source_repo=pepper`. The workflow records the exact source SHA and chosen build number in a private release metadata artifact after a successful upload. The hosted signing job reconstructs its App Store Connect API key from the `ios` environment; no key is present in the unsigned build job. In App Store Connect, use the app record for `com.friendlyventures.pepper` and enable automatic distribution to the internal group.

After processing, verify that internal testers can install the build. The private operations release feed nominates the build for Pepper Public review and enables tester notification. Scheduled checks retry if processing or a previous review delays submission. For a manual status check or explicit submission, run `testflight-status.yml` in `pepper-ops` with the same public source SHA and the exact build number.

Verify external approval and distribution before advertising the build to public testers. Check that the TestFlight link on the [download page](https://peppermessenger.com/download) opens Pepper and offers an approved build. A beta invitation gives access to the app. Joining a node requires a separate invitation or registration.

## Google Play

Follow the [Android release guide](../apps/mobile/ANDROID.md) for signing, Play testing tracks and verification. Check the version offered to testers on each supported track before promoting the update in the app.

## Over-the-air updates

The private operations publisher uses a dedicated R2 S3 key with **Object Read & Write** access to only the `pepper-ota` bucket. Set `PEPPER_R2_ACCOUNT_ID`, `PEPPER_R2_ACCESS_KEY_ID` and `PEPPER_R2_SECRET_ACCESS_KEY` in its `ota` environment. Keep `PEPPER_OTA_KEY_PATH` outside the checkout; only the verification certificate belongs in Git. The bundle and update endpoint are public. Keep credentials out of artifacts and logs.

From the private `pepper-ops` repository, dispatch `ota.yml` with the reviewed public source repository, its exact main SHA and `platform=both`, `ios` or `android`. It exports without credentials on one hosted runner, then signs and publishes on a separate runner in the `ota` environment. The [publisher](../apps/backend/scripts/publish-ota.mjs) uploads content-addressed assets and reads them back before replacing a signed manifest for each platform and runtime. The operations workflow serializes OTA and news writes to the bucket. A trusted local fallback can run `npm run ota`, `npm run ota:ios` or `npm run ota:android` with the same bucket-scoped credentials.

Verify each platform independently on an installed build. If publication stops partway through, check which manifests changed before retrying. To roll back, republish the last known good source for the same runtime.

See the [backend guide](../apps/backend/README.md) for release feeds and Worker deployment.
