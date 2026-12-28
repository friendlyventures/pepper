# Signed node bundles

After manual signing, the publisher starts a public availability check. It waits for the signed manifest and container tags to agree before advancing the app feed. If the release is public but the check failed, retry only the check with `gh workflow run release-feed.yml -R friendlyventures/pepper --ref main -f node_only=true`. Never republish a signed version.

The node workflow builds and tests by default. Publication requires the trusted repository and release variables in the [release configuration](../../apps/backend/README.md), the `publish=true` workflow input, and `PEPPER_NODE_KEY_PATH` pointing to the matching local private key. Before uploading either image tag the job tests signing and checks for an existing or newer release. A repository without any releases requires a minimum equal to the current version.

For automatic bundle publication, set `PEPPER_NODE_RELEASE_TOKEN` to a token scoped to Contents write on `friendlyventures/pepper-node` only. Keep general operator credentials off Actions.

For an operator-managed launch, leave that secret unset and explicitly choose `publish=true` and `manual_bundles=true`. The job checks the public release list with its built-in token, verifies signing and publishes the container. On the same trusted Mac, verify the workflow revision, both published architecture digests and the local image digest against the push log. From a clean checkout of that exact revision, run the publisher with the operator’s authenticated GitHub CLI in a temporary environment. Run `--check` first. Do not print tokens or enable shell tracing.

```fish
begin
    set -lx GH_TOKEN (gh auth token --hostname github.com)
    set -lx PEPPER_NODE_KEY_PATH ~/.config/pepper/node-release.pem
    set version (node -p "require('./scripts/node-release/compatibility.json').version")
    node scripts/node-release/publish.mjs "$version" --check
    and node scripts/node-release/publish.mjs "$version"
end
```

Before dispatching the node workflow, update `compatibility.json` alongside Cargo. Set the minimum to the oldest version tested for both a direct upgrade and a binary downgrade on current data, including messages and grants created after activation. For a container-only change, set it equal to the new version. The trusted release Mac needs GitHub CLI write access to the public node repository and its dedicated local signing key. For automatic publication, after testing and publishing the Docker images, the workflow runs `node scripts/node-release/publish.mjs VERSION`. It extracts the same executables from the local multi-platform image, signs the bundles and verifies the draft downloads before promotion. If promotion is interrupted, inspect the draft and verify all three assets before continuing. Never reissue changed code under the same version.

Generate a dedicated Ed25519 private key once on the signing machine, outside the checkout. Use Node 24 or newer.

```fish
umask 077
set key ~/.config/pepper/node-release.pem
node -e 'const {privateKey}=require("node:crypto").generateKeyPairSync("ed25519");require("node:fs").writeFileSync(process.argv[1], privateKey.export({format:"pem",type:"pkcs8"}), {flag:"wx",mode:0o600})' $key
node -e 'console.log(require("node:crypto").createPublicKey(require("node:fs").readFileSync(process.argv[1])).export({format:"jwk"}).x)' $key > apps/node/src/bin/launcher/public.key
```

Commit only the public key (JWK x, base64url without padding). Include it in the Docker build context. Supply both bare node executables, not the launcher, from the tested Linux images. The second version is the oldest running release approved for a direct upgrade and subsequent binary rollback on the current archive.

```fish
node scripts/node-release/sign.mjs 0.63.1 0.63.0 $key /tmp/bundles /tmp/amd64-node /tmp/arm64-node apps/setup
```

Before signing a release that changes stored message formats, exercise the rollback window with two disposable nodes. While the candidate is checking its health, send ordinary text and try the new format in both directions. Roll back and verify that sync still works and that the text appears once. Repeat with a successful upgrade and retry the media without restarting either client.

During this window the public status can already show the candidate version. The launcher journal records the last committed version. Pepper uses that version to decide which media formats it can advertise and store. Extended media requires 0.69.0, paired media requires 0.71.0 and standard videos above 64 MiB require 0.77.0. Until the launcher commits 0.77.0, the node withholds both the device flag and the federation capability for larger videos.

Upgrade all participating nodes before sending a larger clip. The sender checks every current recipient, including group members, before accepting it. Once a group has a large video in its history, new members need a compatible node to replay it. Keep a compatible node version for recovery.

Upload all three files (`node-update.json`, `node-amd64.bin`, `node-arm64.bin`) to one GitHub release tagged `v0.63.1` in `friendlyventures/pepper-node`, then promote it to latest. Never reuse a version for different contents. Use an empty output directory each time. Check the target and rollback binaries on an archive fixture before signing. If the new archive format cannot be opened safely by older binaries, set the minimum equal to the release version so that existing installations cannot self-update to it.

The manifest signs the fixed file order, byte lengths, SHA-256 hashes, version range and validity dates with Ed25519. It expires after 90 days for new downloads. To extend availability without a version bump, re-sign the **same** binaries and setup files with the same minimum and replace only the manifest. The launcher rejects older versions than it has seen, earlier metadata for a version and changes to signed content under an existing version. Recovery and offline startup verify the local files independently of manifest expiry. A key change requires a new container image with the replacement trust key and a built-in release at least as recent as the active slot. Keep the private key outside the image, test build contexts and release assets.

## Disposable tests

Run `node scripts/test-node-updates.mjs pepper-update-test:0.63.0 /path/to/fixture.pem /path/to/linux-node-0.63.1` from the checkout with Docker Desktop running. The harness serves a local feed, registers two devices for one owner and a member, then tests installation, rollback, restart and scheduled installation. Run it again with `PEPPER_TEST_INTERRUPT=1` to kill the disposable container after a trial release accepts a message. Both paired devices must recover that message exactly once on the prior release.

In a separate build context generate a temporary keypair and replace `public.key` with its JWK x. Build the fixture twice, setting the package and lockfile node versions to 0.63.0 for the starting image and 0.63.1 for the candidate executable. Both must use the same Linux architecture. Extract the latter from `/usr/local/lib/pepper/pepper-node` in its own image. A patched version string may pass the CLI probe while the compiled health endpoint reports the old version. Build the test launcher with the compile-time variable `PEPPER_TEST_UPDATE_BASE=http://host.docker.internal:18765` set during cargo build only. The harness hosts the signed releases and manifest on port 18765 for the test and removes the containers on exit. Production has no runtime key or feed overrides.
