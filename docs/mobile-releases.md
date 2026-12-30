# Publishing mobile releases

These steps are for maintainers in the release repository. Run commands from the repository root on a reviewed commit. For local builds, see the [development guide](development.md).

## Choose a release path

Start on merge and follow the [beta delivery targets](launch.md). Record availability separately for each supported runtime and tester group. An upload receipt confirms submission only.

For each platform, review every change since its last distributed revision. Use a signed over-the-air update for JavaScript and assets compatible with the installed runtime. Keep the runtime unchanged for these updates. Ship a new native build for changes to native modules, permissions, extensions, native configuration or the signing certificate. When compatibility is uncertain, choose a native build.

Before a native change, increment the affected runtime in [app.json](../apps/mobile/app.json). Use `expo.runtimeVersion` for iOS (`pepper-ios-X.Y.Z`) and `expo.android.runtimeVersion` for Android (`pepper-android-X.Y.Z`). Bump both for shared native changes. Ship the new builds before publishing JavaScript that depends on them. Older builds continue to use the manifest for their runtime.

Both OTA runtimes must match the app’s major and minor versions. Patch numbers can differ by platform. Run `node ci/mobile-release.mjs` before signing.

## Review incoming voice calls before enabling them

Review the final signed build, its services and the published [privacy policy](https://peppermessenger.com/privacy.html) together. Use a new native runtime. Keep the feature off if the app, home or notification gateway lacks support. Leave ordinary messages and foreground calls usable when someone declines notification permission.

- **Reviewer access.** Supply working, disposable accounts and a trusted contact on a test node through the private review channel. Show notification setup with Incoming voice calls selected by default and the system microphone prompt. Verify an eligible upgrade with an existing message subscription and OS grants, a device that previously opted out, and a pending device using Allow calls in Chats or Finish setup under Settings → Notifications. Show how to turn ringing off. Include instructions for placing the call from a second supported device. Test a locked screen, Answer, Decline, Mute, End, timeout, caller cancellation and another paired device answering. Verify that disabling calls preserves ordinary notifications.
- **Apple.** Explain why the app needs VoIP and background audio. Only actual incoming calls use PushKit. The native host reports them to CallKit, and starts the microphone after a winning answer and system audio activation. Verify the production VoIP topic, ordinary alert delivery and App Attest enrollment on a distributed build. Account for [background use and notification consent](https://developer.apple.com/app-store/review/guidelines/) and [PushKit reporting](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit).
- **Apple privacy answers.** Compare [App Privacy definitions](https://developer.apple.com/app-store/app-privacy-details/) to the developer’s actual retention and that of its partners. Check linked user and device identifiers, delivery registrations, contact relationships, call activity and App Attest processing. Assess IP addresses by use. Distinguish saved voice messages from real-time encrypted audio. Check whether any operator keeps logs beyond delivery before claiming transient processing. Review the app and SDK privacy manifests with the final archive.
- **Google Play.** Check [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469) for the actual distribution tracks. An internal-only test exemption does not extend to closed, open or production distribution. Google includes retained call history under Contacts. Check user IDs, device or other IDs including the Firebase installation, app interactions and the handling of live audio and network metadata. This feature needs no access to the system call log. Describe the purpose, optionality, retention, sharing and deletion of each data type.
- **Android service review.** Check `MANAGE_OWN_CALLS` and verify the Telecom binding requires `BIND_TELECOM_CONNECTION_SERVICE`. Keep the microphone and projection services private. Inspect the merged manifest and [declare the microphone and media projection foreground service types](https://support.google.com/googleplay/android-developer/answer/13392821) for the applicable release. Provide the user benefit, impact of interruption and a video showing explicit Answer, ongoing notification, background audio, system screen selection, Stop sharing and ending the call. The current design uses a user action on a call notification. It requests neither a full-screen intent nor a Telecom phone-call service. Verify notification channels, denied permissions, Do Not Disturb and audio focus loss on the signed build.

## Check iOS update offers

The 1.0 beta is an exception. From 1.1 onward, odd minor versions are unstable (1.1) and even minor versions are stable (1.2). The feed should update each offer automatically as soon as its audience can install the release. Never edit it by hand.

| Installed channel | When to offer an update | Open |
| --- | --- | --- |
| Internal TestFlight | The internal group can install the build | TestFlight |
| Public TestFlight | The approved build is available through the Pepper Public group | TestFlight |
| App Store | The stable version is live on the App Store | App Store |

Check the live feed against store availability. Use client tests or a simulator to verify that an older installation sees the right update and opens the right destination before reporting delivery. An App Store installation must stay on the stable channel even if the user previously tested a beta. If internal eligibility is unclear on TestFlight, use the public offer. No physical device is required.

## TestFlight

Screen sharing on iOS 16.4 through 26 requires the embedded PepperBroadcast upload extension. Build a new native runtime. Verify the app and extension have access to their dedicated broadcast App Group, and check that PepperShare and NotificationPreview retain their original grants. Verify all three extension IDs, versions and build numbers in the archive. Repeat after extraction before export.

Check both a clean install and an upgrade from a build without PepperBroadcast. Sign-in, the phone’s incoming call choice, notification previews and the share sheet should survive the upgrade. Test the system broadcast button, cancellation and stopping from Pepper or iOS during a direct call. A separate system broadcast launch must never attach to a call without an active request. On iOS 27 and later the system ScreenCaptureKit picker remains the in-app path.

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
