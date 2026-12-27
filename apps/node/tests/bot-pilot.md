# Bot acceptance tests

Run the disposable test from the repository root.

```fish
cargo test --locked --manifest-path apps/node/Cargo.toml --test node bot_acceptance::bot_pilot -- --exact --nocapture
```

This launches a local relay and a temporary node, enrolls an owner, links a second device, runs two isolated pilots and verifies both removals after restart. No live credentials are needed.

## Unattended owner snapshot on Linux

Use this mode to test a real owner archive without sending messages to production clients or needing a phone. It runs an isolated copy on the node host. The owner must be active, have a passkey and have an initialized, empty bot registry. The test never grants access to the running server. Use the optional live run below only when testing the phone's actual pairing prompt.

Build from the same commit as the installed node. The example targets a Linux x86-64 host. Choose `linux/arm64` for an ARM server.

```fish
set out (mktemp -d)
docker build --platform linux/amd64 -f apps/node/tests/snapshot/Dockerfile --output "type=local,dest=$out" .
cd "$out"
shasum -a 256 bot-pilot run.sh
```

Transfer only these two artifacts to a private directory on the node host and verify the hashes there. Set `PEPPER_IMAGE` to the locally verified node image, preferably by digest. Run the synthetic test first. It enrolls a disposable owner and checks rejection of a mismatched identity, restoration of existing messages and a group, and recovery of a database with an outstanding write-ahead log.

```fish
set -x PEPPER_IMAGE ghcr.io/friendlyventures/pepper-node:0.47.0
./run.sh --self-test
```

Create a fresh, immutable filesystem snapshot that includes the archive and any SQLite write-ahead logs at the same instant. Keep it on the node host. Never copy files sequentially from an active database or pass the running service's data directory. Supply the owner's verified public ID and the absolute path to the snapshot directory containing `node.sqlite` and `bots.sqlite`. The normal image user (UID 10001) must be able to read both. The private tmpfs needs room for both databases and working space. Its default limit is 1 GiB.

```fish
set -x PEPPER_PILOT_OWNER (docker exec "$CONTAINER" pepper-node id --data /data)
./run.sh "$SNAPSHOT_ARCHIVE"
```

The launcher mounts the snapshot read-only and runs with an isolated loopback network. The harness expects the production binary at `/build/apps/node/target/x86_64-unknown-linux-gnu/release/pepper-node` on x86-64 (or the corresponding `aarch64` path). The launcher links this path to `/usr/local/bin/pepper-node` and links the setup directory to `/setup`. Only the two databases and their WALs enter the private copy. No member archives, external attachment files or bot key files are copied.

The harness verifies the owner and registers two temporary devices using the test fixture in the private copy. It runs two pilots over local Iroh, checks both dry runs before either purge, restarts the copied node, compares synced conversations and unread state, verifies the original device list and checks that both temporary tokens fail. The container discards the copy and diagnostics on exit or crash. A watchdog stops it after 260 seconds. Remove the temporary filesystem snapshot after the run and verify that the production service and paired devices remain unchanged.

## Optional owner-approved run on macOS

Use this only on a node whose owner has agreed to the test and scheduled a brief stop for cleanup. Back up the node before testing. Keep its setup UI private. The harness uses the stock relays and a temporary paired device with ordinary desktop access. It pages through sync in memory and logs only test progress and pilot identifiers. Two groups and their messages may appear on other paired clients until cleanup. Avoid interacting with these groups or assigning the test bots elsewhere.

1. Build both binaries on the operator Mac. Set `PEPPER_PILOT_OWNER` to the exact public owner ID from `pepper-node people` and `PEPPER_PILOT_ORIGIN` to the private HTTPS setup origin without a trailing slash. Record device IDs with `pepper-node devices` on the node before pairing.
2. Pipe one fresh owner code into the ignored test. The example assumes a local node. For a remote node run just the code producer over trusted SSH, using its own data directory. Never paste a code or token into a command argument or save it to a log.

```fish
set -x CARGO_TARGET_DIR (mktemp -d)
cargo build --locked --manifest-path apps/mobile/modules/pepper-iroh/rust/Cargo.toml --example bot_pilot_link
set -x PEPPER_PILOT_LINK "$CARGO_TARGET_DIR/debug/examples/bot_pilot_link"
cargo test --locked --manifest-path apps/node/Cargo.toml --test node --no-run
pepper-node admin-code --data "$DATA" | cargo test --locked --manifest-path apps/node/Cargo.toml --test node bot_acceptance::live_bot_pilot -- --ignored --exact --nocapture
```

3. Open the private SVG locally and scan it in Link Desktop within two minutes. Only approve if the phone displays the comparison code printed by the test. The helper uses the production Desktop Link listener. The file is mode 0600 and is removed when approval completes or expires.
4. Save each printed `--pilot`, `--bot` and `--owner` tuple for cleanup. On normal completion both pilots are paused and unassigned. The test logs out the temporary device and checks that sync returns 401. Verify the original list of devices. After interruption, revoke only the newly identified test device and use the owner console to pause and unassign any unfinished pilot. Keep the bot registry entry until purge completes.

## Offline cleanup

Stop the node. Run a dry run for every tuple first. If all checks succeed, run each command again with `--apply`.

```fish
pepper-node pilot-purge --data "$DATA" --pilot "$PILOT" --bot "$BOT" --owner "$PEPPER_PILOT_OWNER"
pepper-node pilot-purge --data "$DATA" --pilot "$PILOT" --bot "$BOT" --owner "$PEPPER_PILOT_OWNER" --apply
```

If verification fails, investigate the specific test objects. Never delete unrelated rows or restore an older archive over newer user activity. Restart the node, verify normal account access, and check that the pilot contacts and groups disappear after sync. This cleanup cannot remove copies in backups or previously delivered notifications.
