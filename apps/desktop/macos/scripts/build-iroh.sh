#!/bin/sh
set -eu

cd "$(dirname "$0")"
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
export CC=/usr/bin/clang CXX=/usr/bin/clang++
export CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER="$CC"
export CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER="$CC"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-14.0}"

crate="../../../mobile/modules/pepper-iroh/rust"
target_dir="${PROJECT_TEMP_DIR:-$BUILT_PRODUCTS_DIR}/iroh"
library=libpepper_iroh_native.a
mkdir -p "$BUILT_PRODUCTS_DIR"

set --
for arch in ${ARCHS:-$(uname -m)}; do
  case "$arch" in
    arm64) target=aarch64-apple-darwin ;;
    x86_64) target=x86_64-apple-darwin ;;
    *) echo "Unsupported Mac architecture $arch" >&2; exit 1 ;;
  esac
  if ! rustup target list --toolchain stable --installed | grep -qx "$target"; then
    rustup target add --toolchain stable "$target"
  fi
  cargo +stable build --locked --release --manifest-path "$crate/Cargo.toml" \
    --target-dir "$target_dir" --target "$target"
  set -- "$@" "$target_dir/$target/release/$library"
done

if [ "$#" -eq 1 ]; then
  cp "$1" "$BUILT_PRODUCTS_DIR/$library"
else
  xcrun lipo -create "$@" -output "$BUILT_PRODUCTS_DIR/$library"
fi
