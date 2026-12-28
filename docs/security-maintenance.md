# Security maintenance

## Checks before merge

The required `guard` job checks every tracked Swift, Objective-C and Kotlin source file against local rules. It fails if a file is missed or a rule fails. These checks catch selected API patterns. They cannot verify that the app compiles or trace how data moves through it.

The required `rust-inputs` check validates Cargo manifests and Node Docker inputs. Security CI runs CodeQL for Actions, JavaScript, TypeScript and Python on PRs and pushes to `main`. Weekly and manual dispatches add Rust CodeQL.

Security CI also runs Node authentication and federation tests, Windows Hello self-tests, JavaScript lint and type checks, and Cargo advisory checks. Only a verified PR diff can omit unrelated native tests.

## Weekly audit and manual checks

The weekly reviewer starts these public workflows on `main` and tracks each run to completion. To run one sooner, open **Actions**, select the workflow and choose **Run workflow**. Use this for sensitive native changes or to verify a fix.

| Workflow | Additional checks on dispatch |
| --- | --- |
| Security CI | Full Rust CodeQL and Cargo audit |
| Swift CodeQL | macOS build and Swift analysis |
| Objective-C static analysis | Xcode Clang analyzer |
| Windows C++ CodeQL | Analysis of the native helpers |
| iOS native build | Unsigned device build |
| Android native build | Unsigned APK and Play bundle |
| Verify Node Docker context | Linux AMD64 image build |

Record the commit and run links. Review **Security → Code scanning** even when a workflow succeeds. Track each unresolved finding privately with an owner and a next step. Link a focused fix and verify it with the affected workflow. Keep sensitive details out of public issues. Treat missed, failed or cancelled scans as incomplete coverage and arrange a retry. A problem detectable only by a weekly check can go unnoticed for up to a week, or longer if the audit is missed.

## Dependencies

GitHub Dependabot alerts and the security CI advisory jobs monitor known vulnerabilities. Security updates are not limited by the routine version policy in `.github/dependabot.yml`. Review a new alert promptly, apply the smallest safe fix, and verify the affected build and behavior before release. The weekly Cargo advisory job checks all four Rust lockfiles even when no pull request is open.

Routine Dependabot version updates run weekly with a seven-day cooldown. The root npm workspace takes patch updates automatically because Expo and React Native minor versions must move together with native builds. Other ecosystems take patch and minor updates. Major versions remain a coordinated upgrade task, not independent automated merges.

At least quarterly, review the latest major versions, closed Dependabot upgrade PRs, release notes, and the current vulnerability inventory. Prioritize updates with active advisories. For Expo and React Native, upgrade the SDK family together and test iOS and Android builds, OTA compatibility, and rollback. For the Node Rust crates, test the node build, registration, database migration and rollback, and the published image before shipping. For GitHub Actions, verify pinned commit IDs and run representative workflows.

Record each deferred upgrade with its compatibility reason and revisit it in the next quarterly review. A clean advisory scan means no *known* vulnerabilities in the scanned dependency graph; it does not replace source review or runtime testing.
