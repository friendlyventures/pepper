# Pepper client and node changes

Prefer platform controls for standard interactions, including menus and their gestures. Use custom controls when an intentional Pepper design or an unsupported interaction requires them. Keep navigation and actions consistent across platforms.

## Swift

When Point-Free Way skills are available, read `pfw` and the skills relevant to the Swift change. For example, use `pfw-testing` and `pfw-dependencies` to make timing and side effects controllable in tests. Keep the skills in each developer’s personal installation. Contributors and builds must be able to work without them.

Follow the existing native architecture. Prefer explicit dependencies and deterministic tests for observable behavior. Evaluate new libraries separately from the change that prompted the suggestion.

## Project README

Write the root `README.md` for someone discovering Pepper today. Explain what it does, how the apps and nodes connect, who can read stored data, how to get started and where to contribute. Keep it short and use plain language.

Edit it only when that introduction needs to change or a claim, command or link needs correcting. Verify changes against the current code and published downloads. Link to the relevant user, operator or developer guide for detailed instructions. Put upgrade steps in the operator guide and changes by version in release notes. Skip routine release edits, feature lists and project history.

## Release follow-through

Own bug fixes and features through review, merge, delivery and verification on every affected platform. Respect explicit holds and requests limited to research, design or review. The parent thread integrates forked work and verifies the remote commit. Keep branch protections and signing checks in place. Never require physical device testing to ship. Use CI, simulators, emulators and store or updater evidence.

### Beta releases

Starting at 1.1.0, odd minor versions are unstable betas. Start delivery on merge. Never wait for an hourly batch. Measure from each merge until the intended audience can get the update. The targets are **at most 2 minutes** for signed over-the-air updates and **under 10 minutes** for every other unstable release.

- Compare the reviewed commit with the last version distributed on each platform. Test affected paths and run broader checks for shared or uncertain changes. Keep [weekly scans](docs/security-maintenance.md) running independently.
- Build independent platforms in parallel. Ship a required Node update before clients depend on it. Keep the source and publisher revisions fixed through signing. If signing is in progress, prepare the next build immediately and preserve each merge’s original timestamp.
- Follow the [mobile release guide](docs/mobile-releases.md). Use signed updates for compatible JavaScript and assets. Ship a native build first if compatibility is uncertain. Verify each audience separately, including internal and public TestFlight and the active Google Play tracks.
- Publish a signed, notarized macOS build. For Windows betas, sign the updater manifest, verify the installer and blockmap, and keep the unsigned installer warning visible.
- Confirm what the store or updater offers and check the public download page. Report upload, review and verified availability for each audience. Show provider delays separately, include them in elapsed time and flag every missed target. Retry only after checking what already shipped.

### Stable releases

Reserve even minors starting at 1.2.0 for deliberate stable releases. Draft a candidate from one reviewed commit. Verify the full CI suite, native builds, dependency and security scans, upgrade and rollback paths, and signing requirements. Missing or skipped required checks leave the candidate unverified. Repeat verification if the commit changes. Tag only the exact tested commit after approval. Keep beta updates out of stable channels. Stable distribution requires platform approval where applicable and a signed Windows installer.

## Release notes and changelog

Verify the [iOS update offers](docs/mobile-releases.md#check-ios-update-offers) independently. The feed should advance automatically when internal testers can install a build, when Pepper Public can install it, and when a stable version goes live on the App Store. Never edit the feed by hand. Before reporting delivery, check the version and destination an older client sees in each affected channel. Use automated checks or a simulator without waiting for hardware.

The agent shipping a release updates the [changelog](docs/changelog.md) without a separate request. This includes iOS, Android, macOS, Windows, signed over-the-air updates and Pepper Node. Compare each platform with its last available release. Draft short notes for the people using the app or running the node. Name the behavior, the conditions and any action they need to take.

After confirming availability, update [the release history](apps/backend/src/changelogData.js) and run `npm run check:changelog`. Deploy the site and verify the live entry and RSS feed as part of the release. Respect publication holds. Follow up on pending platforms as they become available. Report the live entry link or the specific blocker. Keep release history out of the project README.

Before a signed iOS release, refresh `apps/mobile/TESTFLIGHT.md` with short, accurate testing instructions. Distribute every signed TestFlight upload to the automatic internal group and nominate it for Pepper Public review as soon as Apple allows. Leave validation builds unsigned.

## Pepper News

Make an editorial decision whenever a user-facing change lands, including node changes. The person integrating the work owns this decision. Ask who would benefit, what they could do differently in their next chat, and whether seeing it once would help them discover it. Capture promising examples before the test data disappears. Include the recommendation and a short reason in the handoff so a later release can pick it up.

Protect the reader’s attention. Feature a useful new capability or a meaningful change in how someone uses Pepper. Group related changes into one story. Routine fixes, polish, refactors and platform catch-up usually belong in release notes alone. At release, revisit staged stories against actual availability. Choose a still when the result speaks for itself and a loop when the gesture matters. A release with no News post is a good outcome when there’s nothing useful to teach.

During feature work, capture a demo while the relevant build and sample data are available. Follow [the Pepper News editorial guide](scripts/news/README.md) for selection, copy, art direction, playback, review and publication. Do this as part of the release without waiting for a separate marketing request.

For each feature worth demonstrating, prepare one Pepper News post with a real screenshot or a silent, seamless video loop. Use the emoji completion post as the visual reference. Review the encoded result at chat size through two passes, including the moment it repeats. A reset must never look like an action the user needs to take. Skip a post when there is nothing worth showing.

Publish once when publishing is authorized and the feature is available to the audience named in the post. Check the existing feed first, then verify the public post and media. Report what went live and any drafts still waiting on availability or approval. Never turn a release into an unsolicited direct message.

## Synced state

Treat conversation organization, including pins and their order, as account state by default. Before adding a setting or action, decide whether the user should have to repeat it on another device. Sync account state through the authenticated home node across iOS, Android, macOS and Windows. Keep hardware and OS preferences device-specific.

For changes to synced state, verify that a second paired client sees the result without a new message. Check offline edits, retries and upgrades from older local data. Document any intentional device-only behavior.

## Client parity

Match the destination, available actions and return path for the same gesture across mobile and desktop. For example, selecting a group sender’s avatar opens their full member profile. Back returns directly to the same spot in the conversation. Adapt the controls to the platform and document any reason to change the behavior.

## Desktop parity

Use macOS as the reference for both desktop apps. Implement the same actions, navigation, layout rules, editing and delivery behavior on Windows. Put shared desktop state, geometry and interaction rules in `apps/desktop/shared` and reuse the existing cross-platform models. Keep rendering, accessibility, window controls, system integrations and shortcuts native to each platform. Document the reason for any intentional difference.

For desktop changes, compare the affected flow in both clients, including narrow and wide windows, keyboard navigation and restoring drafts and scroll position. Floating dialogs should dismiss on a backdrop click or Escape without activating the underlying view. Keep pending actions protected. Run both desktop typechecks and the relevant shared tests.
