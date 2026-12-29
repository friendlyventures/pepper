#!/bin/sh
# Run before pod install so CocoaPods can select the right static library slice.
set -eu
cd "$(dirname "$0")"

# CocoaPods only matches resource globs inside the module directory.
mkdir -p ios/CallTones
for cue in incoming connecting ringback connected busy reconnecting disconnected; do
  cp "../../../../packages/call-tones/$cue.wav" ios/CallTones/
done

export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
export IPHONEOS_DEPLOYMENT_TARGET=16.4
# The self-hosted runner can have a non-Apple cc first on PATH.
export CC=/usr/bin/clang CXX=/usr/bin/clang++
export CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER="$CC"
export CARGO_TARGET_AARCH64_APPLE_IOS_LINKER="$CC"
export CARGO_TARGET_AARCH64_APPLE_IOS_SIM_LINKER="$CC"

rustup target add --toolchain stable aarch64-apple-ios aarch64-apple-ios-sim
cargo +stable build --locked --release --manifest-path rust/Cargo.toml \
  --target-dir rust/target --target aarch64-apple-ios --target aarch64-apple-ios-sim

output="$PWD/ios/PepperIrohNative.xcframework"
rm -rf "$output"
xcodebuild -create-xcframework \
  -library "$PWD/rust/target/aarch64-apple-ios/release/libpepper_iroh_native.a" \
  -library "$PWD/rust/target/aarch64-apple-ios-sim/release/libpepper_iroh_native.a" \
  -output "$output"
