# Contributing to Pepper

Open bugs and feature proposals in this public source repository. Pull requests
here are welcome. Include the affected app or node version, a small test case
when useful, and how you checked the change. Use test data; never attach real
conversations, invitations, credentials, or signing material. Report a
vulnerability privately through [SECURITY.md](SECURITY.md).

This repository is generated from Pepper's private publisher repository. Your
public pull request is a proposal for review. Maintainers apply accepted
changes to the private source first, run its hosted security CI, and export the
reviewed source back here. **An ordinary public pull request is not merged
directly into `main`.** The required `manifest-integrity` check can be red while your
proposal is being reviewed because its files no longer match the last export
manifest. The separate `guard` check still reports whether the proposal contains
private topology, credential-like paths, or unreviewed binary assets.

For an accepted change, a maintainer or authorized security agent preserves
the original Git author when importing the commits into the private source,
records the public pull request URL, and credits the contributor in the public
integration commit. If your branch can be updated to match the final exported
tree and `.source-export.json` exactly, the original pull request can be
merged. Otherwise, the maintainer opens a public integration pull request and
links it from your proposal before closing it. This takes longer than a normal
direct merge because releases come from the private publisher.

## Maintainer sync procedure

1. Review the public proposal and its hosted checks. Import accepted commits
   into a private feature branch with their original author information; link
   the public pull request in the private commit or pull request. If squashing,
   retain credit with a `Co-authored-by` trailer. Merge only after private CI
   and security review.
2. In a clean checkout of public `main`, run
   `node scripts/open-source/verify-mirror.mjs PATH_TO_PUBLIC_CHECKOUT` from
   the private source checkout. It fetches public `main`, compares its commit
   to the private repository's `PEPPER_PUBLIC_MIRROR_COMMIT` variable, and
   checks the previous export digest. If this fails, stop and reconcile the
   public change before syncing. Never reset or force-push public work away.
3. Export the new private `main`, review the diff, and open or update the
   public integration pull request. Before merging it, run
   `node scripts/open-source/verify-candidate.mjs PATH_TO_PUBLIC_PR_CHECKOUT`
   from the private checkout. Re-run `verify-mirror.mjs` immediately before
   merging, so a concurrent public `main` change cannot slip past the first
   comparison. The public `manifest-integrity` check verifies manifest
   self-consistency; this private-side command requires a clean checkout at
   the current protected private `origin/main` and verifies the exact source
   tree and claimed private commit. Preserve each accepted
   contributor's author or `Co-authored-by` credit and public pull request
   link in the public commit. Require `guard`, `manifest-integrity`, hosted CI, and
   CodeQL before merge.
4. After the public merge is verified, set `PEPPER_PUBLIC_MIRROR_COMMIT` in the
   private repository to the new public `main` SHA. Link that public commit in
   each accepted proposal and close it. If the variable update fails, leave it
   unchanged and stop the next sync until the public commit is reconciled.

The daily export artifact helps an agent prepare these updates. It has no
write token for the public repository; the agent uses its existing authorized
GitHub session and the same checks as a human maintainer.
