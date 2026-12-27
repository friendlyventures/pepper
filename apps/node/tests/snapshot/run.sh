#!/bin/sh
# Launch only the stock node and the fixed snapshot tests. Require administrator
# access to Docker locally, never mount a Docker socket in the container.
set -eu
cd "$(dirname "$0")"
: "${PEPPER_IMAGE:?Set PEPPER_IMAGE to the locally verified release image}"
case "${1:-}" in
  --self-test)
    test_name=client::synthetic_snapshot
    set -- --tmpfs /snapshot:ro,size=1m
    ;;
  /*)
    : "${PEPPER_PILOT_OWNER:?Set PEPPER_PILOT_OWNER to the expected public owner ID}"
    test_name=client::owner_snapshot
    set -- --mount "type=bind,src=$1,dst=/snapshot,readonly" --env PEPPER_PILOT_OWNER
    ;;
  *) echo 'Usage: run.sh --self-test | /absolute/path/to/immutable/archive' >&2; exit 2 ;;
esac
exec docker run --rm --pull=never --network none --read-only --no-healthcheck \
    --cap-drop=ALL --security-opt no-new-privileges --ulimit core=0 \
    --tmpfs /data:uid=10001,gid=10001,mode=0700,size=1g \
    --tmpfs /build:uid=10001,gid=10001,mode=0700,size=1m \
    --env TMPDIR=/data --mount "type=bind,src=$PWD/bot-pilot,dst=/bot-pilot,readonly" \
    "$@" --entrypoint /bin/sh "$PEPPER_IMAGE" -ec '
    umask 077
    target="/build/apps/node/target/$(uname -m)-unknown-linux-gnu/release"
    mkdir -p "$target"
    ln -s /setup /build/apps/setup
    ln -s /usr/local/bin/pepper-node "$target/pepper-node"
    pepper-node --version
    # Keep test diagnostics (including disposable pilot IDs) inside tmpfs.
    if timeout -k 5s 260s /bot-pilot --exact "$1" --ignored > /data/result 2>&1 &&
       grep -q "test result: ok. 1 passed; 0 failed" /data/result; then
        echo "Verified two private bot groups, two-device sync, DM retry, grants, rotation, purge, restart, preserved history and device revocation."
    else
        echo "Snapshot pilot failed. All changes discarded." >&2
        exit 1
    fi
    ' run "$test_name"
