#!/bin/sh
# Run from a clean checkout after npm ci. Keep the actual signing material out
# of Gradle and Metro. Disable Expo's debug signing and sign both outputs after Gradle exits.
set -eu
cd "$(dirname "$0")/../apps/mobile"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$HOME/.cargo/bin:$PATH"
export NODE_ENV=production
tools="$ANDROID_HOME/build-tools/37.0.0"
if [ "$#" = 2 ] && [ "$2" = "--unsigned" ]; then
  unset PEPPER_ANDROID_KEYS PEPPER_ANDROID_SIGNING_SHA256
elif [ "$#" = 1 ]; then
  node ../../ci/mobile-release.mjs
  keys="$PEPPER_ANDROID_KEYS"
  case "$keys" in /*) ;; *) echo 'Expected an absolute PEPPER_ANDROID_KEYS path' >&2; exit 1;; esac
  printf '%s\n' "$PEPPER_ANDROID_SIGNING_SHA256" | grep -Eq '^[a-f0-9]{64}$' || {
    echo 'Missing Pepper APK signing certificate fingerprint' >&2
    exit 1
  }
  test -r "$keys/testers.p12" && test -r "$keys/password" || {
    echo "Missing private Android test signing key in $keys" >&2
    exit 1
  }
  test -r "$keys/google-services.json" || {
    echo "Missing Android Firebase client configuration in $keys" >&2
    exit 1
  }
  test -r "$keys/maps-api-key" && grep -q '[^[:space:]]' "$keys/maps-api-key" || {
    echo "Missing Maps SDK for Android key in $keys" >&2
    exit 1
  }
else
  echo 'Expected VERSION_CODE [--unsigned]' >&2
  exit 1
fi
code=${1:?Pass an increasing Android version code}
case "$code" in ''|0*|*[!0-9]*) echo "Expected a positive version code" >&2; exit 1;; esac

# Expo generates android/ from app.json. Override the version for this build
# without rewriting project configuration or committing generated files.
npx --no-install expo prebuild --platform android --no-install
cd android
init=$(mktemp -d)
trap 'rm -rf "$init"' EXIT
cat > "$init/version.gradle" <<'GRADLE'
allprojects { project ->
  project.pluginManager.withPlugin("com.android.application") {
    project.androidComponents.finalizeDsl { dsl ->
      dsl.buildTypes.release.signingConfig = null
      dsl.defaultConfig.versionCode = Integer.parseInt(System.getenv("PEPPER_VERSION_CODE"))
    }
  }
}
GRADLE
PEPPER_VERSION_CODE="$code" ./gradlew --init-script "$init/version.gradle" \
  --max-workers=6 '-Dorg.gradle.jvmargs=-Xmx6g -XX:MaxMetaspaceSize=1g' \
  -PreactNativeArchitectures=arm64-v8a :app:assembleRelease :app:bundleRelease
if [ "$#" = 2 ]; then
  apk=app/build/outputs/apk/release/app-release-unsigned.apk
  "$tools/aapt" dump badging "$apk" > "$init/metadata"
  grep -F "package: name='com.friendlyventures.pepper' versionCode='$code'" "$init/metadata"
  unzip -p "$apk" assets/index.android.bundle > "$init/index.android.bundle"
  node ../../../scripts/check-mobile-bundle.mjs "$init/index.android.bundle"
  exit 0
fi
mkdir -p ../dist
out="../dist/pepper-$code-arm64.apk"
"$tools/apksigner" sign --ks "$keys/testers.p12" --ks-key-alias testers \
  --ks-pass "file:$keys/password" --v4-signing-enabled false \
  --out "$out" app/build/outputs/apk/release/app-release-unsigned.apk
"$tools/apksigner" verify --print-certs "$out" > "$init/check"
# Check the private test signer independently of Play App Signing.
test "$(awk '/certificate SHA-256 digest:/ { print $NF }' "$init/check" | sort -u)" = \
  "$PEPPER_ANDROID_SIGNING_SHA256"
"$tools/zipalign" -c -P 16 4 "$out"
"$tools/aapt" dump badging "$out" > "$init/metadata"
grep -F "package: name='com.friendlyventures.pepper' versionCode='$code'" "$init/metadata"
unzip -Z1 "$out" | grep -Fx 'lib/arm64-v8a/libpepper_iroh.so'

check_mobile_bundle() {
  unzip -p "$1" "$2" > "$init/index.android.bundle"
  node ../../../scripts/check-mobile-bundle.mjs "$init/index.android.bundle"
}
check_mobile_bundle "$out" assets/index.android.bundle

# Google Play verifies the upload signature, then signs device installs with
# the separate Play app signing key. Never distribute the upload key.
bundle="../dist/pepper-$code.aab"
jarsigner -keystore "$keys/testers.p12" -storepass:file "$keys/password" \
  -signedjar "$bundle" app/build/outputs/bundle/release/app-release.aab testers
jarsigner -verify -J-Duser.language=en "$bundle" > "$init/bundle-check"
grep -Fx 'jar verified.' "$init/bundle-check"
unzip -Z1 "$bundle" | grep -Fx 'base/lib/arm64-v8a/libpepper_iroh.so'
check_mobile_bundle "$bundle" base/assets/index.android.bundle
shasum -a 256 "$out" "$bundle"
