# Publishing mobile releases

These steps are for maintainers in the release repository. Run commands from the repository root on a reviewed commit. For local builds, see the [development guide](development.md).

## Choose a release path

Use a signed over-the-air update for JavaScript and assets that work with an installed runtime. Changes to native modules, native configuration or the signing certificate need a new app build.

Before a native change, increment the affected runtime in [app.json](../apps/mobile/app.json). Use `expo.runtimeVersion` for iOS (`pepper-ios-X.Y.Z`) and `expo.android.runtimeVersion` for Android (`pepper-android-X.Y.Z`). Bump both for shared native changes. Ship the new builds before publishing JavaScript that depends on them. Older builds continue to use the manifest for their runtime.

Both OTA runtimes must match the app’s major and minor versions. Patch numbers can differ by platform. Run `node ci/mobile-release.mjs` before signing.

## Check iOS update offers

The 1.0 beta is an exception. From 1.1 onward, odd minor versions are unstable (1.1) and even minor versions are stable (1.2). The feed should update each offer automatically as soon as its audience can install the release. Never edit it by hand.

| Installed channel | When to offer an update | Open |
| --- | --- | --- |
| Internal TestFlight | The internal group can install the build | TestFlight |
| Public TestFlight | The approved build is available through the Pepper Public group | TestFlight |
| App Store | The stable version is live on the App Store | App Store |

Check the live feed against store availability. Use client tests or a simulator to verify that an older installation sees the right update and opens the right destination before reporting delivery. An App Store installation must stay on the stable channel even if the user previously tested a beta. If internal eligibility is unclear on TestFlight, use the public offer. No physical device is required.

## TestFlight

The private `pepper-ops` iOS workflow runs on request from main. Leave **TestFlight** unchecked for unsigned validation. For a release, update [What to Test](../apps/mobile/TESTFLIGHT.md), review export compliance if encryption changed, select an increasing build number, and run (replace the SHA with the exact reviewed public main commit):

```sh
gh workflow run ios.yml --repo friendlyventures/pepper-ops --ref main \
  -f source_repo=pepper -f source_sha=REVIEWED_PUBLIC_MAIN_SHA \
  -f build_number=NEXT_BUILD_NUMBER -f testflight=true
```

The upload records the source commit, build number and digest of the testing notes in a private artifact. Older artifacts can name the repository `friendlyventures/pepper-source`. The [metadata reader](../apps/backend/scripts/nominate-ios.mjs) accepts that historical name because the repository kept its numeric ID (`1514285265`) when it became `friendlyventures/pepper`. It checks the run ID and verifies the notes at the recorded commit against the upload digest. Use `pepper` for new builds.

Enable automatic distribution to the internal group in App Store Connect for `com.friendlyventures.pepper`. Once Apple finishes processing, verify that internal testers can install the build. Run `testflight-status.yml` in `pepper-ops` with `source_repo=pepper`, the reviewed public `main` SHA and the uploaded `build` number. Leave `submit_public` off to check availability. To request Pepper Public review, set `submit_public=true` and supply the approved testing notes for that build in `whats_new`. If processing or another review delays submission, check again and retry. The release feed does not submit builds.

Verify external approval and distribution before advertising the build to public testers. Check that the TestFlight link on the [download page](https://peppermessenger.com/download) opens Pepper and offers an approved build. A beta invitation gives access to the app. Joining a node requires a separate invitation or registration.

## Google Play

Follow the [Android release guide](../apps/mobile/ANDROID.md) for signing, Play testing tracks and verification. Check the version offered to testers on each supported track before promoting the update in the app.

## Over-the-air updates

The private operations publisher uses a dedicated R2 S3 key with **Object Read & Write** access to only the `pepper-ota` bucket. Set `PEPPER_R2_ACCOUNT_ID`, `PEPPER_R2_ACCESS_KEY_ID` and `PEPPER_R2_SECRET_ACCESS_KEY` in its `ota` environment. Keep `PEPPER_OTA_KEY_PATH` outside the checkout; only the verification certificate belongs in Git. The bundle and update endpoint are public. Keep credentials out of artifacts and logs.

Dispatch `ota.yml` from private `pepper-ops` with `source_repo=pepper`, the reviewed public `main` SHA and `platform=both`, `ios` or `android`. One hosted runner exports the app without credentials. Another verifies the export and runs the private publisher in the `ota` environment. The publisher reads uploaded assets back before replacing each signed manifest. The operations workflows serialize OTA and News writes to the bucket.

Verify each platform independently on an installed build. If publication stops partway through, check which manifests changed before retrying. To roll back, republish the last known good source for the same runtime.

See the [backend guide](../apps/backend/README.md) for release feeds and Worker deployment.
