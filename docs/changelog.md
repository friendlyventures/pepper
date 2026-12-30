# Writing Pepper release notes

The [changelog](https://peppermessenger.com/changelog) answers two questions. What changed on my device? Does my node need an update?

## Write for someone scanning by date and platform

Lead with any action readers must take. Then cover new capabilities and fixes in order of impact. Use one complete sentence per bullet, in the present tense, with a capital letter and a period. Let the heading carry the platform and version.

| Change | Example |
| --- | --- |
| Feature | You can send a contact request from a group member’s profile. |
| Fix | When you open a chat with one unread message, it appears above the composer. |
| Requirement | Both nodes need Pepper Node 0.76.0 or later to exchange contact requests through a group. |

Use exact control names and paths such as Settings → Invitations. Describe the symptom and when it occurred. Call out changes to defaults, compatibility or access. Skip generic promises, commit titles and work readers can’t observe. Use only approved wording for security disclosures.

## Publish with the release

1. Compare the shipped changes with the previous release **for each audience**. Give store testers steps to try, keep download summaries current and reserve [Pepper News](../scripts/news/README.md) for features worth showing. The changelog keeps the dated record, including fixes.
2. Verify [release evidence](../apps/backend/README.md) and actual install access for each affected channel. Check TestFlight and Play eligibility, desktop updaters and installers, or the signed node manifest and published images. For mobile over-the-air updates, verify each signed manifest on a compatible installed runtime. Label restricted access explicitly.
3. Add verified entries to [changelogData.js](../apps/backend/src/changelogData.js) by UTC release date, newest first. Give each a unique, stable lowercase ID. Group identical changes across builds released together. Keep node releases separate. Record a later rollout on its own date. For backfills, confirm the original publication date.
4. In `builds`, use `ios`, `android`, `mac`, `windows`, `linux` or `node`. Give the exact version or build label. Use “App update” for a signed over-the-air update without a new build. Write `changes` in plain text. The site supplies headings and permalinks.
5. Run `npm run check:changelog` from the root. Review the page and feed. After landing, follow the [deployment checklist](launch.md) and run `npm run deploy -w backend` from the approved checkout.
6. Run `npm run check:changelog:live` from the deployed revision. It checks the current public versions, desktop downloads, release links and [RSS](https://peppermessenger.com/changelog.xml). Open the new entry on the live page and confirm its scope and wording.

Correct mistakes in place, preserving IDs and dates so subscribers don’t get duplicates. Record a rollback as a new event with the affected versions and what readers should do.
