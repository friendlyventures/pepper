#!/usr/bin/env bash
# Supply a booted simulator UDID. No app installation or Photos access.
set -euo pipefail
cd "$(dirname "$0")/../ios"
device=${1:?Pass the UDID of a booted iOS simulator}
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
xcrun --sdk iphonesimulator swiftc -swift-version 5 \
  -target "$(uname -m)-apple-ios16.4-simulator" -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  DraftPhoto.swift DraftVideo.swift DraftMedia.swift PhotoJPEG.swift MotionAttachment.swift MotionPhoto.swift \
  OriginalDocuments.swift ImagePaste.swift RecentAssetProvider.swift ../tests/DraftMediaTest.swift -o "$tmp/check"
if command -v ffmpeg >/dev/null; then
  ffmpeg -loglevel error -f lavfi -i testsrc2=s=1280x720:r=24:d=1 \
    -f lavfi -i anullsrc=r=44100:cl=stereo:d=1 -c:a aac \
    -metadata title=PRIVATE-FIXTURE -threads 2 -c:v libx264 "$tmp/input.mp4"
  ffmpeg -loglevel error -stream_loop 4 -i "$tmp/input.mp4" -c copy "$tmp/long.mp4"
  if [[ -z "${SIMCTL_CHILD_PEPPER_HLG_INPUT:-}" ]] && ffmpeg -hide_banner -encoders 2>/dev/null | grep -w libx265 >/dev/null; then
    ffmpeg -loglevel error -f lavfi -i testsrc2=s=320x240:r=24:d=2 -pix_fmt yuv420p10le \
      -threads 1 -c:v libx265 -tag:v hvc1 -color_primaries bt2020 -color_trc arib-std-b67 -colorspace bt2020nc \
      -x265-params 'colorprim=9:transfer=18:colormatrix=9:pools=none:frame-threads=1:log-level=error:bframes=0' "$tmp/hlg.mp4"
    export SIMCTL_CHILD_PEPPER_HLG_INPUT="$tmp/hlg.mp4"
  fi
  SIMCTL_CHILD_TMPDIR="$tmp/" xcrun simctl spawn "$device" "$tmp/check" "$tmp/input.mp4" "$tmp/long.mp4"
else
  SIMCTL_CHILD_TMPDIR="$tmp/" xcrun simctl spawn "$device" "$tmp/check"
  echo "Skipped video fixture because ffmpeg is unavailable."
fi
xcrun --sdk macosx swiftc DraftPhoto.swift ../tests/gain-map/main.swift -o "$tmp/map"
"$tmp/map"
