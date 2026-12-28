# Android private beta

The current build targets ARM64 Android phones. Android 9 or later with a compatible password manager is required for passkeys. The mobile app uses the same Iroh transport, accounts and message archive as iOS. Use [Google Play internal testing](https://support.google.com/googleplay/android-developer/answer/9845334) for private installs and native updates.

Pepper verifies [over-the-air updates](../../docs/mobile-releases.md#over-the-air-updates) using the public certificate at `apps/mobile/certs/pepper.pem`. Keep the private signing key outside the repository. Publish compatible JS and assets with `npm run ota:android` from the repository root. For a native change, bump `expo.android.runtimeVersion` within the `pepper-android-X.Y.Z` namespace in `app.json` and ship a new Play build before publishing JS that depends on it.

## Build and distribute

In the private `pepper-ops` repository, choose **Actions → Android private beta → Run workflow** on main. Enter the exact reviewed public source repository and main SHA, an increasing version code, and select **Sign**. A hosted Ubuntu job builds the unsigned Android App Bundle (`.aab`) and companion APK with app-embedded client configuration. A separate hosted job receives only the upload signing key, checks the build artifact and signs both files. The private artifacts expire after seven days. The workflow does not upload to Play; release through Play Console separately.

1. Open Pepper in the FriendlyVentures Play Console. Under **Testing → Internal testing**, create a draft release with the AAB. Confirm the package is `com.friendlyventures.pepper`.
2. Under **App integrity → Play App Signing**, verify the app signing SHA-256 fingerprints. Google signs installs with [Play signing keys](https://developer.android.com/studio/publish/app-signing). The workflow signs uploads with a separate key.
3. Register each Pepper device signing certificate with both the [Digital Asset Links](https://peppermessenger.com/.well-known/assetlinks.json) service and the node’s `OFFICIAL_ANDROID_ORIGINS` list in `apps/node/src/accounts.rs`. For each SHA-256 digest, use colon-separated hex for Android and `android:apk-key-hash:` followed by unpadded base64url of the 32 raw bytes for the node. Include the private APK signing certificate only if you distribute the APK. Keep debug certificates out of both lists. Verify both services before rollout.
4. Select the approved testers by Google account email, release to **Internal testing**, then send the opt-in link to those testers. They join once and install from Play. Future internal releases update through Play. Test both an invitation and passkey recovery from that install.

Use the signed APK for local testing. A forwarded APK can be installed by others. If the Play signing key differs, moving from the APK to Play requires uninstalling the local build, which erases local data. Confirm passkey recovery and sync first.

### Testing tracks and the update button

Leave the repository variable `PEPPER_PLAY_TEST_RELEASE` unset while only the internal test is active. Before admitting closed testers, publish the same version code on the default closed track and verify full availability in Play Console. Set the variable to `alpha:7` for closed testing of version code 7, or `beta:7` for open testing of that build. Use the actual published code on each promotion. The shared update feed checks Play and holds the previous offer if the release is missing or ambiguous. Keep internal testing at or ahead of the advertised build.

To withdraw an offer, confirm the replacement has fully rolled out and set the variable to its lower version code on the same track. The feed reads both tracks twice and replaces the previous offer only if both readings agree and internal testers can still get that build or newer. This changes the update prompt. It does not downgrade installed apps.

Testers who joined the internal test must leave it and opt into the [closed test](https://support.google.com/googleplay/android-developer/answer/9845334) separately. Track eligibility in Play Console using the opted-in count, independent of email list size.

## Reproduce on the Mac runner

Use a disposable checkout of main. The script runs Expo prebuild and writes the verified APK and AAB to `apps/mobile/dist/`. Install Temurin 21, Rust stable with the `aarch64-linux-android` target, Android SDK platform 37.0, Build Tools 37.0.0 and 36.0.0, NDK 27.1.12297006 and CMake 3.30.5.

```fish
set -gx JAVA_HOME (mise where java@temurin-21)
set -gx PATH "$JAVA_HOME/bin" $PATH
# Set PEPPER_ANDROID_KEYS and PEPPER_ANDROID_SIGNING_SHA256 as described below.
npm ci
sh scripts/android-beta.sh 2
```

For local builds, set `PEPPER_ANDROID_KEYS` to an absolute directory outside the checkout containing the Pepper PKCS#12 keystore `testers.p12` with alias `testers`, a one-line `password` file and the Maps and Firebase client files below. In `pepper-ops`, the client files belong only to the `android-build` environment; the keystore and password belong only to the separate `android` signing environment. Set `PEPPER_ANDROID_SIGNING_SHA256` to the private APK certificate’s SHA-256 digest in lowercase hex without separators. Keep those files out of source control, artifacts and logs. Preserve the signing key to deliver in-place updates. The signed Android package is `com.friendlyventures.pepper`.

## Maps

The release runner reads the Maps SDK for Android key from `$PEPPER_ANDROID_KEYS/maps-api-key`. Store just the key in this file with mode 600. Google Maps embeds the key in the APK. Restrict it to Maps SDK for Android, package `com.friendlyventures.pepper` and the SHA-1 fingerprints of the Play signing certificates and the private test APK certificate. Add new signing certificates before rotating them. Keep the Play release reader and Firebase credentials separate.

## Push notifications

Put the Firebase client configuration for package `com.friendlyventures.pepper` in project `fv-pepper-push` at `$PEPPER_ANDROID_KEYS/google-services.json` on the runner. The [local module](modules/pepper-push/android/build.gradle) reads only the app ID, sender ID, project ID and Android API key. Never use a service account file here. Local development builds without client configuration hide the **Notifications** row in Settings. Beta builds require it. See [gateway setup](../../PUSH.md).

## Test on a device

1. Install via Google Play internal testing on an approved account. Use the separately signed APK for local checks. Check light and dark mode, open **Try a demo**, send a message and leave the demo.
2. Open a node invitation or scan a private QR. Create an account, save the passkey and send a message to an iPhone contact.
3. Sign out, open `https://peppermessenger.com/connect#node=<64 lowercase hex digits>` for the same node and verify recovery. Also check contact, invite and desktop pairing links open their respective review screens. Bot administration links stay in the browser. Try a passkey for a different node and confirm it is rejected.
4. Install a later build in place and confirm the session and messages are still present.
