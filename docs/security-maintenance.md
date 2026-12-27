# Dependency security maintenance

GitHub Dependabot alerts and the security CI advisory jobs monitor known vulnerabilities. Security updates are not limited by the routine version policy in `.github/dependabot.yml`. Review a new alert promptly, apply the smallest safe fix, and verify the affected build and behavior before release. The weekly Cargo advisory job checks all four Rust lockfiles even when no pull request is open.

Routine Dependabot version updates run weekly with a seven-day cooldown. The root npm workspace takes patch updates automatically because Expo and React Native minor versions must move together with native builds. Other ecosystems take patch and minor updates. Major versions remain a coordinated upgrade task, not independent automated merges.

At least quarterly, review the latest major versions, closed Dependabot upgrade PRs, release notes, and the current vulnerability inventory. Prioritize updates with active advisories. For Expo and React Native, upgrade the SDK family together and test iOS and Android builds, OTA compatibility, and rollback. For the Node Rust crates, test the node build, registration, database migration and rollback, and the published image before shipping. For GitHub Actions, verify pinned commit IDs and run representative workflows.

Record each deferred upgrade with its compatibility reason and revisit it in the next quarterly review. A clean advisory scan means no *known* vulnerabilities in the scanned dependency graph; it does not replace source review or runtime testing.
