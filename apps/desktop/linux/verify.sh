#!/usr/bin/env bash
# Run as the desktop user inside a temporary D-Bus session on an isolated CI VM.
set -euo pipefail
cd "$(dirname "$0")"
test "$(id -u)" != 0
export HOME XDG_RUNTIME_DIR XDG_CURRENT_DESKTOP=GNOME
HOME=$(mktemp -d)
XDG_RUNTIME_DIR=$(mktemp -d)
trap 'rm -rf "$HOME" "$XDG_RUNTIME_DIR"' EXIT
unset XDG_DATA_HOME XDG_CACHE_HOME XDG_CONFIG_HOME
umask 077

# Always use the real Secret Service in the test session, without an existing wallet.
head -c 32 /dev/urandom | base64 | gnome-keyring-daemon --unlock --components=secrets
printf 'test-value' | timeout 10 secret-tool store --label=PepperSmoke pepper fixture
test "$(secret-tool lookup pepper fixture)" = test-value
desktop-file-validate /usr/share/applications/com.friendlyventures.pepper.desktop
test "$(readlink -f /usr/bin/pepper-messenger)" = /opt/Pepper/pepper
test "$(stat -c '%u:%g:%a' /opt/Pepper/chrome-sandbox)" = 0:0:4755
helper=/opt/Pepper/resources/pepper-transport
case "${1:-}" in
  "") cmp ../windows/transport/target/release/pepper-transport "$helper" ;;
  --installed) dpkg-deb -f out/*.deb Package Version Architecture Depends ;;
  *) exit 2 ;;
esac
test "$("$helper" --voice-version --observation --home --audio --visual)" = pepper-voice/1+observation+home+audio+visual
test "$("$helper" --visual-version)" = pepper-visual/1

# Test the installed desktop link path without pairing or contacting a live account.
node --input-type=module - "$helper" <<'NODE'
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const payload = JSON.stringify({path: '/local/link/poll', body: {endpoint: '0'.repeat(64)}});
const input = JSON.stringify({id: 1, op: 'request', endpoint: 'desktop-link', payload}) + '\n';
const result = JSON.parse(execFileSync(process.argv[2], {input, timeout: 15000, encoding: 'utf8'}));
assert.equal(result.id, 1);
assert.deepEqual(JSON.parse(result.value), {status: 200, body: {state: 'expired'}});
NODE

# These run the production renderer and disposable chat fixtures. Never disable
# the Chromium sandbox or change runner policy for the portable app.
timeout 65 /usr/bin/pepper-messenger --smoke-test
if [[ -z ${1:-} ]]; then
  timeout 65 out/Pepper-*.AppImage --appimage-extract-and-run --smoke-test
fi
sha256sum out/*.deb out/*.AppImage
