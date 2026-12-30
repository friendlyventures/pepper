# Pepper Linux beta repository

The Debian package and launcher are both named `pepper-messenger` to avoid
a name collision with Ubuntu’s `pepper` package. Install with
`sudo apt install pepper-messenger`. The portable
AppImage and the Debian package are GitHub release assets in
`friendlyventures/pepper-linux`. A separate GitHub Pages deployment of the
Debian package and its signed index lets APT handle subsequent upgrades.

Use a clean Linux workspace with Python 3.11+, dpkg, gpgv and Bash. Run
`bash apps/desktop/linux/repository/test.sh` with APT and GnuPG installed
to check the full path with an ephemeral test key and a local package fixture.
The test uses a temporary package database, root directory and APT configuration.

## Stage

Review the tested build and independently check its hashes against the
build run. Place only the selected version's pairs in `out`, for example
`pepper_1.1.1_amd64.deb` and `Pepper-1.1.1-amd64.AppImage`. Include arm64
only when its matching pair has passed the same review. Use the binary export
of the dedicated public signing key and the SHA-256 pin from the reviewed
Pepper download page. Keep private key material away from the builder.

```bash
set -euo pipefail
repo=apps/desktop/linux/repository/repository.py
version=1.1.1
args=(--version "$version" --artifacts out --pages pages
      --keyring pepper-archive-keyring.gpg --key-sha256 "$EXPECTED_KEY_SHA256")
# On subsequent releases, add the previous published .deb files, SHA256SUMS
# and SHA256SUMS.asc under previous/ and enable this line.
# args+=(--previous previous)
python3 "$repo" prepare "${args[@]}"
(cd out && sha256sum -c ../pages/SHA256SUMS)
```

Use a new destination. A release indexes only the current version. Carry
the previous package forward in the pool so cached lists can still fetch
it. Never reuse a version for different bytes. Keep the old deployment
available for recovery.

## Sign separately

Have a trusted release operator inspect `SHA256SUMS` against the expected
filenames and digests, and `dists/beta/Release` against the reviewed
package indexes. Transfer only those two documents to the isolated signer.
Select the dedicated Pepper archive signing key by its verified fingerprint.
Do not execute any software from the build in that environment.

```bash
set -euo pipefail
gpg --local-user "$FINGERPRINT" --digest-algo SHA256 --armor --detach-sign -o SHA256SUMS.asc SHA256SUMS
gpg --local-user "$FINGERPRINT" --digest-algo SHA256 --armor --detach-sign -o Release.gpg Release
gpg --local-user "$FINGERPRINT" --digest-algo SHA256 --clearsign -o InRelease Release
```

Return `SHA256SUMS.asc` to `pages/` and both `Release.gpg` and `InRelease`
to `pages/dists/beta/`. The key is scoped to this source via `Signed-By`.

## Verify and publish

```bash
python3 "$repo" verify "${args[@]}"
```

The verifier reconstructs the expected tree, checks all three signatures and
compares the packaged bytes with the original build. Run it with the same
toolchain used to stage the release. Preserve the validated tree in a versioned
artifact. Attach the two binaries per architecture, `SHA256SUMS` and
`SHA256SUMS.asc` to the draft release. Compare the downloaded files with the
verified originals before publishing. Deploy only the contents of `pages/`
as one Pages artifact, retaining the exact paths and file bytes. Avoid storing
large binary packages in Git history.

Check the remote key digest, signed manifests and installer hashes, then test
the website's actual instructions on clean and previously installed systems.
On a failed check, restore the prior verified Pages deployment and release.
Ship a higher version to repair clients that already installed the update.

The signed index expires after 90 days. Refresh and sign the same reviewed
bytes with a new Release date before expiry if no newer build replaces them.
Keep expiry checking enabled on clients.
