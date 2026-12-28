#!/bin/sh
# Sign a previously verified unsigned Android build in a separate job.
set -eu
cd "$(dirname "$0")/../apps/mobile/android"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
tools="$ANDROID_HOME/build-tools/37.0.0"
code=${1:?Pass an increasing Android version code}
case "$code" in ''|0*|*[!0-9]*) echo "Expected a positive version code" >&2; exit 1;; esac
keys=${PEPPER_ANDROID_KEYS:?Expected an absolute PEPPER_ANDROID_KEYS path}
case "$keys" in /*) ;; *) echo 'Expected an absolute PEPPER_ANDROID_KEYS path' >&2; exit 1;; esac
printf '%s\n' "$PEPPER_ANDROID_SIGNING_SHA256" | grep -Eq '^[a-f0-9]{64}$' || {
  echo 'Missing Pepper APK signing certificate fingerprint' >&2
  exit 1
}
test -r "$keys/testers.p12" && test -r "$keys/password" || {
  echo 'Missing private Android test signing key' >&2
  exit 1
}
test -x "$tools/apksigner" && test -x "$tools/zipalign" && test -x "$tools/aapt"
apk=app/build/outputs/apk/release/app-release-unsigned.apk
aab=app/build/outputs/bundle/release/app-release.aab
test -s "$apk" && test -s "$aab"
node ../../../ci/mobile-release.mjs
init=$(mktemp -d)
trap 'rm -rf "$init"' EXIT
"$tools/aapt" dump badging "$apk" > "$init/unsigned-metadata"
grep -F "package: name='com.friendlyventures.pepper' versionCode='$code'" "$init/unsigned-metadata"
mkdir -p ../dist
out="../dist/pepper-$code-arm64.apk"
"$tools/apksigner" sign --ks "$keys/testers.p12" --ks-key-alias testers \
  --ks-pass "file:$keys/password" --v4-signing-enabled false \
  --out "$out" "$apk"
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
  -signedjar "$bundle" "$aab" testers
jarsigner -verify -J-Duser.language=en "$bundle" > "$init/bundle-check"
grep -Fx 'jar verified.' "$init/bundle-check"
unzip -Z1 "$bundle" | grep -Fx 'base/lib/arm64-v8a/libpepper_iroh.so'
check_mobile_bundle "$bundle" base/assets/index.android.bundle
shasum -a 256 "$out" "$bundle"
