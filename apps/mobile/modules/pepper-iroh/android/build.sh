#!/bin/sh
set -eu
cd "$(dirname "$0")"
target=aarch64-linux-android
case "$(uname -s)" in
  Darwin) host=darwin-x86_64 ;;
  Linux) host=linux-x86_64 ;;
  *) echo 'Unsupported Android build host' >&2; exit 1 ;;
esac
tools="$NDK/toolchains/llvm/prebuilt/$host/bin"
export ANDROID_NDK_HOME="$NDK" ANDROID_PLATFORM=android-24 ANDROID_STL=c++_static
export CMAKE="${CMAKE:-$NDK/../../cmake/3.30.5/bin/cmake}"
export PATH="$(dirname "$CMAKE"):${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
export CC_aarch64_linux_android="$tools/aarch64-linux-android24-clang"
export AR_aarch64_linux_android="$tools/llvm-ar"
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$CC_aarch64_linux_android"
cargo +stable build --locked --release --manifest-path ../rust/Cargo.toml \
  --target-dir ../rust/target --target "$target"
mkdir -p "$1/arm64-v8a"
"$CC_aarch64_linux_android" -shared -fPIC -O2 -Wall -Werror -Wl,-z,defs \
  -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,-soname,libpepper_iroh.so \
  -o "$1/arm64-v8a/libpepper_iroh.so" bridge.c \
  "../rust/target/$target/release/libpepper_iroh_native.a" -lm -ldl -llog
