#!/bin/sh
# Run from a clean checkout after npm ci. Keep the actual signing material out
# of Gradle and Metro. Disable Expo's debug signing and sign both outputs after Gradle exits.
set -eu

# Defaults preserve local builds; the two-CPU hosted runner supplies a smaller
# reviewed profile. Validate before any Expo, Gradle or credential access.
profile_number() {
  name=$1 value=$2 minimum=$3 maximum=$4
  case "$value" in ''|0*|*[!0-9]*) echo "Invalid $name" >&2; exit 1;; esac
  if [ "${#value}" -gt 5 ] || [ "$value" -lt "$minimum" ] || [ "$value" -gt "$maximum" ]; then
    echo "Invalid $name" >&2
    exit 1
  fi
}
workers=${PEPPER_ANDROID_GRADLE_WORKERS-6}
heap_mb=${PEPPER_ANDROID_GRADLE_HEAP_MB-6144}
metaspace_mb=${PEPPER_ANDROID_GRADLE_METASPACE_MB-1024}
profile_number PEPPER_ANDROID_GRADLE_WORKERS "$workers" 1 8
profile_number PEPPER_ANDROID_GRADLE_HEAP_MB "$heap_mb" 1024 8192
profile_number PEPPER_ANDROID_GRADLE_METASPACE_MB "$metaspace_mb" 256 2048
if [ "$#" -eq 1 ] && [ "$1" = --print-profile ]; then
  printf 'workers=%s heap_mb=%s metaspace_mb=%s\n' "$workers" "$heap_mb" "$metaspace_mb"
  exit 0
fi

code=${1:?Pass an increasing Android version code}
case "$code" in ''|0*|*[!0-9]*) echo "Expected a positive version code" >&2; exit 1;; esac
if [ "${#code}" -gt 10 ] || [ "$code" -gt 2100000000 ]; then
  echo 'Expected an Android version code at most 2100000000' >&2
  exit 1
fi
cd "$(dirname "$0")/../apps/mobile"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export PATH="$HOME/.cargo/bin:$PATH"
export NODE_ENV=production
tools="$ANDROID_HOME/build-tools/37.0.0"
if [ "$#" = 2 ] && [ "$2" = "--unsigned" ]; then
  unset PEPPER_ANDROID_KEYS PEPPER_ANDROID_SIGNING_SHA256
elif { [ "$#" = 2 ] && [ "$2" = "--release-build" ]; } || [ "$#" = 1 ]; then
  node ../../ci/mobile-release.mjs
  keys="${PEPPER_ANDROID_KEYS:?Expected a private Android build configuration directory}"
  case "$keys" in /*) ;; *) echo 'Expected an absolute PEPPER_ANDROID_KEYS path' >&2; exit 1;; esac
  if [ "$#" = 1 ]; then
    test -r "$keys/testers.p12" && test -r "$keys/password" || {
      echo "Missing private Android test signing key in $keys" >&2
      exit 1
    }
  else
    unset PEPPER_ANDROID_SIGNING_SHA256
  fi
  test -r "$keys/google-services.json" || {
    echo "Missing Android Firebase client configuration in $keys" >&2
    exit 1
  }
  test -r "$keys/maps-api-key" && grep -q '[^[:space:]]' "$keys/maps-api-key" || {
    echo "Missing Maps SDK for Android key in $keys" >&2
    exit 1
  }
else
  echo 'Expected VERSION_CODE [--unsigned|--release-build]' >&2
  exit 1
fi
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
  --max-workers="$workers" "-Dorg.gradle.jvmargs=-Xmx${heap_mb}m -XX:MaxMetaspaceSize=${metaspace_mb}m" \
  -PreactNativeArchitectures=arm64-v8a :app:assembleRelease :app:bundleRelease
apk=app/build/outputs/apk/release/app-release-unsigned.apk
"$tools/aapt" dump badging "$apk" > "$init/metadata"
grep -F "package: name='com.friendlyventures.pepper' versionCode='$code'" "$init/metadata"
# Check effective APK requirements, including features inferred from permissions.
if grep -E "^[[:space:]]*uses-(implied-)?feature: name='android[.]hardware[.](screen[.](portrait|landscape)|camera([.][^']+)?|microphone)'" "$init/metadata"; then
  echo 'The APK requires an orientation or capture hardware that may exclude tablets.' >&2
  exit 1
fi
if [ "$#" = 2 ]; then
  unzip -p "$apk" assets/index.android.bundle > "$init/index.android.bundle"
  node ../../../scripts/check-mobile-bundle.mjs "$init/index.android.bundle"
  test -s app/build/outputs/bundle/release/app-release.aab
  exit 0
fi
sh ../../../scripts/sign-android-beta.sh "$code"
