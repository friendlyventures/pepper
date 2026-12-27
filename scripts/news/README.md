# Pepper News

A reader should finish a post knowing one thing they can try in their next chat. Use [Find an emoji as you type](../../apps/backend/news.json) and its [six-second demo](../../apps/backend/news-media/emoji-1.mp4) as the reference. The [capture recipe](emoji.md) runs against a real Pepper build.

## Choose the story

At release time, [update the changelog](../../docs/changelog.md) for each verified build, node release or over-the-air update. Then choose what to show in Pepper News. Verify the changes in the app, including any required node version, feature flag or beta group. Lead with what people can do or what now works reliably. Leave commit titles, internal names, build numbers and routine maintenance out of the post.

Reserve the channel for useful changes people might miss. One good post is enough. Keep fixes in the release notes unless there’s a visible change worth explaining. Check [the live feed](https://updates.peppermessenger.com/news.json) before drafting so a staggered rollout doesn’t turn into four announcements.

## Write the post

Use a short sentence-case title and one or two sentences. Give a specific example, name the actual control and say what happens. Read it aloud. Cut the introduction, hype, repeated words and anything the demo already makes obvious. State platform limits when they affect the instructions. Someone with motion turned off should still be able to use the feature.

> **Find an emoji as you type**
> Type `:smile` to see matching emoji. Tap one to add it to your message, or use the arrow keys and press Enter.

## Art direction

- Capture the shipping UI with fictional conversations in an isolated profile. Use a believable moment, such as making plans with a friend. Check every visible name, photo, link, notification and reflection. Strip metadata and audio.
- Use a still if it explains the feature at a glance. Use motion when timing, a gesture or a change of state is the point. Pick a poster that teaches the feature by itself. Write alt text describing the action and result.
- Start with Pepper in context. The reference puts a rounded app window on a warm apricot-to-red background with a soft shadow. Keep the real UI, its proportions and its typography. Leave room around the subject. Avoid title cards, decorative text, giant cursors and callouts over controls.
- Aim for a square 900 × 900 frame, 30 fps and about six seconds. Ease in toward the action, soften distracting areas, then let the result sit long enough to read. Use one deliberate camera move. Pull back gently. Keep the focal point steady while the control changes.
- Make the ending flow back into the start. Match framing, lighting, focus and velocity across the join. Hide the reset in the transition after the result is clear. Watch for a disappearing selection, a reverse gesture, or a flash that suggests an undo. If the action cannot loop naturally, use a still.
- The channel plays muted loops while visible. Preserve tap to pause, stop playback offscreen and in the background, and show a still with optional single playback for Reduce Motion. Never bake repeated copies into the published file.

## Review the export

Extract the poster from the first decoded frame of the finished video. Check the handoff from still to playback on a cold open. A poster taken mid-zoom makes the window jump when playback starts.

To correct only the poster of an existing video, keep its ID, date, text and video unchanged. Review the new poster against frame zero. From `apps/backend`, run `npm run news -- --replace-poster=ID:OLD_SHA256` with the post number and the full digest from the live image URL. This keeps the old asset available to cached readers.

Run from the repo root, substituting the new clip path. FFmpeg and ffprobe must be available.

```fish
node scripts/news/review.mjs apps/backend/news-media/emoji-1.mp4
npm run news -w backend
```

The first command writes a sequence, a close look at the join and a two-pass MP4 to a temporary directory. Inspect the decoded frames and play the two passes at normal speed at the width of a phone chat. Watch once without reading the caption. Can you see the trigger, tell what changed and understand where the demo begins again? Check the poster, caption and alt text together. Review the card on light and dark surfaces and check keyboard, touch and reduced-motion playback when changing players. Recut anything misleading. A passing format check says nothing about the edit.

## Publish once

Follow the [publisher instructions](../../apps/backend/README.md#pepper-news) for local staging, limits and the production command. Keep drafts out of the public directory and the release index. Verify real install access for the intended audience before announcing availability. If a platform is waiting for review, scope the copy accurately or hold the post. Preserve published IDs and history.

After an authorized publish, check the live feed, poster, video and seeking. Verify the card in a subscribed client when available. Confirm the release handoff distinguishes a live feed from availability inside each client. Include a link to the demo and any outstanding checks.
