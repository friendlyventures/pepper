# Prepare a stable release

Use this checklist when the team chooses a stable candidate. The first stable line is 1.2.x. Odd minor versions such as 1.1.8 go to beta testers.

## Draft the candidate

1. Land the version change, compatibility metadata and release notes through a reviewed PR. The four clients and Pepper Node must agree on the candidate version. Confirm the proposed tag and store builds are unused.
2. Reserve the exact protected `main` commit for the release. Finish other manual scans first to avoid overlapping runs. Work can continue on branches.
3. From a trusted Pepper checkout with the candidate commit fetched, use Python 3.11 or newer and an authenticated GitHub CLI that returns run URLs. The operator needs permission to read the repository and dispatch Actions. No signing keys or publishing credentials are needed.

```sh
git fetch origin main
git rev-parse origin/main
python3 -I scripts/stable-candidate.py draft 1.2.0 <full-commit-sha> ../pepper-1.2.0.json
```

Replace `<full-commit-sha>` with the reviewed 40-character commit. Keep the record outside the checkout. This local draft records the source guard from the main push and dispatches eleven unsigned runs. It creates no GitHub release or tag.

| Checks | Coverage |
| --- | --- |
| Source guard and full Security CI | Public source and manifest checks, JavaScript, Node, Windows, all Rust lockfiles and CodeQL including Rust |
| Native scans | Swift extraction, Clang analysis, Windows C++ CodeQL and mobile Swift and Kotlin rules |
| Native builds | iOS device build, Android APK and Play bundle, Mac build and type checks, Windows installer, parity screens, gallery playback and account changes |
| Node | Linux AMD64 Docker build, disposable nodes, messaging and recovery |

## Verify before tagging

Use the same version, SHA and record after the jobs finish.

```sh
python3 -I scripts/stable-candidate.py verify 1.2.0 <full-commit-sha> ../pepper-1.2.0.json
```

The verifier reads GitHub again, including the first attempt's jobs and required steps. Editing the draft cannot substitute a green run from another commit. A new `main` tip requires a new draft. If a dispatch fails or returns no URL, inspect Actions before starting anything else. Preserve completed IDs. For a missing or failed manual check, dispatch just that workflow on the same tip and record its new run ID under the corresponding key in `runs`. Use `candidate=true` for Swift CodeQL and Node Docker, `gallery_only=true` for `windows-playback` and defaults otherwise. A retry of a job inside an old run cannot establish full coverage. Resolve source guard failures via a new reviewed commit.

## Decide whether to ship

A successful verification covers the unsigned suite. Before approving a tag, record these separate checks against the same commit in the release checklist.

- Review [code scanning and dependency findings](security-maintenance.md) and the coverage reports. A successful upload alone says nothing about open findings.
- Rehearse Node upgrades with representative old data, including restore and rollback. Historical binary tests need their own fixtures. Verify the exact signed images on both architectures and test file previews against the candidate image digest.
- Check store and updater artifacts, signing, provenance, upgrade paths and recovery. Stable Windows distribution requires a trusted timestamped publisher signature. Confirm stable users cannot receive an odd-minor build through an updater or a shared OTA runtime.
- Review the release notes and approve the specific commit. Run `verify` again immediately before creating the tag. If a check fails, stop.

Only the release operator should create the annotated tag on the approved SHA, verify the remote tag resolves to that SHA and publish the release. Submit the approved iOS build separately for App Store review. Keep store processing, approvals and actual availability separate in the release record. Verify each download and update path before updating the [changelog](changelog.md).
