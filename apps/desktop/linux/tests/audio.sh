#!/usr/bin/env bash
# Exercise a Linux helper against an isolated server that has no hardware modules.
# Usage: bash apps/desktop/linux/tests/audio.sh path/to/pepper-transport
set -euo pipefail
trap 'echo "Audio check failed on line $LINENO" >&2' ERR
helper=$(realpath "$1")
test -x "$helper"
runtime=$(mktemp -d)
export HOME="$runtime" XDG_RUNTIME_DIR="$runtime" PULSE_SERVER="unix:$runtime/pulse/native"
unset PULSE_SINK PULSE_SOURCE
pulseaudio -n --daemonize=no --exit-idle-time=-1 --log-target=stderr \
  --load="module-native-protocol-unix" \
  --load="module-null-sink sink_name=pepper_out rate=48000" > "$runtime/log" 2>&1 &
daemon=$!
trap 'kill "$daemon" 2>/dev/null || true; wait "$daemon" || true; rm -rf "$runtime"' EXIT
for _ in {1..120}; do
  if pactl info >/dev/null 2>&1; then break; fi
  sleep 0.05
done
pactl info >/dev/null || { cat "$runtime/log"; exit 1; }
test "$("$helper" --voice-version --observation --home --audio)" = pepper-voice/1+observation+home+audio
test "$("$helper" --group-voice-version)" = pepper-group-voice/1
# A null sink's monitor must never be accepted as the default microphone.
pactl set-default-source pepper_out.monitor
probe=$("$helper" --voice-input)
test -z "$probe"
pactl load-module module-remap-source master=pepper_out.monitor source_name=pepper_test
pactl set-default-source pepper_test
# The remap module owns a source-output even without application clients.
# Check for leaked streams against that baseline, ignoring idle/running state.
streams() { pactl list short "$1" | cut -f1-4; }
inputs=$(streams source-outputs)
outputs=$(streams sink-inputs)
test "$("$helper" --voice-input)" = ready
test "$(streams source-outputs)" = "$inputs"
test "$(streams sink-inputs)" = "$outputs"
# Drive a synthetic test through the real native callback boundary.
here=$(dirname "$(realpath "$0")")
# Measure the output-only invitation through the private null speaker.
timeout 12s node "$here/alert.mjs" "$helper"
test "$(streams source-outputs)" = "$inputs"
test "$(streams sink-inputs)" = "$outputs"
cc -std=gnu11 -Wall -Wextra -Werror -O2 "$here/pulse.c" -lpulse -o "$runtime/check"
"$runtime/check"
if [[ ${2:-} == --loopback ]]; then
  outcome=0
  for mode in --direct --group --upgrade; do
    echo "Running native media $mode"
    timeout 25s node "$here/loopback.mjs" "$helper" "$mode" || outcome=1
  done
  test "$outcome" = 0
fi
test "$(streams source-outputs)" = "$inputs"
test "$(streams sink-inputs)" = "$outputs"
