# Publishing mobile releases

These steps are for maintainers in the release repository. Run commands from the repository root on a reviewed commit. For local builds, see the [development guide](development.md).

## Choose a release path

Start on merge and follow the [beta delivery targets](launch.md). Record availability separately for each supported runtime and tester group. An upload receipt confirms submission only.

For each platform, review every change since its last distributed revision. Use a signed over-the-air update for JavaScript and assets compatible with the installed runtime. Keep the runtime unchanged for these updates. Ship a new native build for changes to native modules, permissions, extensions, native configuration or the signing certificate. When compatibility is uncertain, choose a native build.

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

Save the upload receipt, workflow run ID, source commit, build number and SHA-256 of the original archive. Keep the publisher revision fixed through nomination. The submission uses the testing notes from the uploaded commit and verifies their digest against the receipt.

Enable automatic distribution to the internal group in App Store Connect for `com.friendlyventures.pepper`. When processing finishes, confirm internal availability and nominate the build for Pepper Public review immediately. Run `testflight-status.yml` with the reviewed public main commit and the original upload details saved above. Use `submit_public=true` for nomination or `false` to check status only. If processing or an earlier review delays submission, check again with the same upload receipt.

Verify external approval and distribution before advertising the build to public testers. Check that the TestFlight link on the [download page](https://peppermessenger.com/download) opens Pepper and offers an approved build. A beta invitation gives access to the app. Joining a node requires a separate invitation or registration.

## Google Play

Follow the [Android release guide](../apps/mobile/ANDROID.md) for signing, Play testing tracks and verification. Check the version offered to testers on each supported track before promoting the update in the app.

## Over-the-air updates

The private operations publisher uses a dedicated R2 S3 key with **Object Read & Write** access to only the `pepper-ota` bucket. Set `PEPPER_R2_ACCOUNT_ID`, `PEPPER_R2_ACCESS_KEY_ID` and `PEPPER_R2_SECRET_ACCESS_KEY` in its `ota` environment. Keep `PEPPER_OTA_KEY_PATH` outside the checkout; only the verification certificate belongs in Git. The bundle and update endpoint are public. Keep credentials out of artifacts and logs.

Dispatch `ota.yml` from private `pepper-ops` with `source_repo=pepper`, the reviewed public `main` SHA and `platform=both`, `ios` or `android`. One hosted runner exports the app without credentials. Another verifies the export and runs the private publisher in the `ota` environment. The publisher reads uploaded assets back before replacing each signed manifest. The operations workflows serialize OTA and News writes to the bucket.

Fetch each platform’s published manifest for the target runtime. Verify the signature and asset digests against the release. If publication stops partway through, check which manifests changed before retrying. To roll back, restore the last known good code for the same runtime through a reviewed revert and publish again.

See the [backend guide](../apps/backend/README.md) for release feeds and Worker deployment.
