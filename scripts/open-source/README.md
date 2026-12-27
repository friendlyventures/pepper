# Public source snapshot

`friendlyventures/pepper` retains private deployment history and publisher
credentials. Publish a clean commit from this repository into
`friendlyventures/pepper-source`. Never mirror Git history or copy Actions
runs, artifacts, caches, issues, or pull requests.
For the first publication, create one new root commit from the exported files.
Before making that repository public, verify `git rev-list --count main` is `1`,
`git show -s --format=%P main` is empty, and the remote has only the intended
`main` branch with no tags. A matching file tree alone does not prove that
private history was excluded.

Run the export from a reviewed source commit. It reads committed Git blobs,
omits the private Yeet deployment guide, checks for new private host/address
lines and credential filenames, and writes a source commit and tree digest
manifest. Every binary asset has an exact digest in `reviewed-binaries.json`;
a changed or added binary requires metadata review and a manifest update. The
Pepper-owned media in [ASSETS.md](../../ASSETS.md) remain in the snapshot under
Apache 2.0. It rewrites iOS podspec source links to the public repository.
The README and security disclosure links already point there
in the private source. The script refuses an existing nonempty output.

```fish
set snapshot (mktemp -d)
node scripts/open-source/export.mjs $snapshot
node --test scripts/open-source/export.test.mjs
```

Review the generated `.source-export.json` and a diff against the current
public tree. Scan the snapshot for secrets, binary metadata, and dependency advisories, then
submit it as a pull request in the public repository. Its hosted CI and CodeQL
must pass before merge. Never pass the private repository's Git directory,
credentials, signing key, deployment state, or historical commits into the
public checkout.

The public repository's `public-source-guard.yml` runs on pull requests, main,
and daily. Its `guard` job scans the checkout without access to the private
repository, rejecting the excluded guide, newly exposed topology,
credential-like paths, and new or changed binary assets. The separate required
`manifest-integrity` job checks manifest digest self-consistency on every pull request
and on main. An external contribution may fail manifest integrity while it is under
review; merge it only after it has been applied to protected private main and re-exported
with a matching manifest. See [CONTRIBUTING.md](../../CONTRIBUTING.md).

The scheduled export job creates a short-lived artifact for the Pepper security
agent. Select only a successful export run whose `headBranch` is `main` and
whose `headSha` equals the exact protected private-main source commit being
published. Ignore still-retained artifacts from feature-branch dispatches.
Before comparing or copying files, the agent runs `verify-mirror.mjs`
against a clean public `main` checkout. It reads the private repository's
`PEPPER_PUBLIC_MIRROR_COMMIT` variable, fetches public `main`, and refuses to
sync if that commit moved or its previous export digest changed. The agent
then opens a public pull request with its existing authenticated GitHub
session. Before merge, it runs `verify-candidate.mjs` from the private checkout
against the public PR checkout from a clean checkout at the exact current
private `origin/main` commit. This proves that the entire candidate and manifest
equal the reviewed private export. It re-runs `verify-mirror.mjs` just before
merging to catch any concurrent public change. After a verified merge, it advances the
private variable to the new public commit. No cross-repository deploy key or
long-lived write token is needed. Never reset, force-push, or overwrite a
public-only change; stop and port or resolve it first.
