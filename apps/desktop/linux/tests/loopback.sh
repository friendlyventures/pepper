#!/usr/bin/env bash
# Run after building release. This suite creates its own temporary target
# directory, never writing to or launching a distributable executable.
set -euo pipefail
here=$(dirname "$(realpath "$0")")
root=$(realpath "$here/../../../..")
helper=apps/desktop/windows/transport
engine=apps/mobile/modules/pepper-iroh/rust
lab=$(mktemp -d)
trap 'rm -rf "$lab"' EXIT
mkdir -p "$lab/$helper" "$lab/$engine" "$lab/target/release"
cp -R "$root/$helper"/{Cargo.toml,Cargo.lock,build.rs,src} "$lab/$helper/"
cp -R "$root/$engine"/{Cargo.toml,src} "$lab/$engine/"
ln -s "$root/packages" "$lab/packages"

# Cargo compiles the native library without cfg(test) when it is a dependency.
# Select the existing unit-test branch in the isolated copy, never via a
# feature or environment override in app code. This bypasses WAN discovery.
python3 - "$lab/$engine/src/voice.rs" <<'PY'
from pathlib import Path
import sys
file = Path(sys.argv[1])
source = file.read_text()
key = "(self.visual.get().is_some(), cfg!(test))"
if source.count(key) != 1 or "VoiceEndpoint::bind_video_loopback(" not in source:
    raise SystemExit("Review the loopback bind before running this test.")
file.write_text(source.replace(key, "(self.visual.get().is_some(), true)"))
PY

# Reuse dependencies, but never use a hard link or a shared package target.
cache=${CARGO_TARGET_DIR:-"$root/$helper/target"}/release
for sub in deps build .fingerprint; do
  if test -d "$cache/$sub"; then
    cp -a --reflink=auto "$cache/$sub" "$lab/target/release/"
  fi
done
# Force Cargo to recompile both changed paths even on restored fresh caches.
rm -rf "$lab"/target/release/.fingerprint/pepper-{iroh-native,transport}-*
cargo build --manifest-path "$lab/$helper/Cargo.toml" --locked --offline \
  --target-dir "$lab/target" --release --features linux-visual --bin pepper-transport
echo "$lab/target/release/pepper-transport" > "$lab/target/release/pepper-transport.loopback"
bash "$here/audio.sh" "$lab/target/release/pepper-transport" --loopback
