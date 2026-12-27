# Pepper News • Emoji shortcuts

The clip uses real frames from Pepper’s Windows Electron build running on macOS. It opens the built-in River Park demo in an isolated smoke profile, types `:smile`, moves one suggestion to the right, and checks that Enter inserts the emoji. No live account or message is used. The editor retimes the captured states to six seconds and adds a focus pull and camera move.

To reproduce from the repo root with the repo dependencies installed and FFmpeg with libx264 on PATH, run in fish on a Mac with a desktop session.

```fish
npm --prefix apps/desktop/windows run build
set -lx PEPPER_CAPTURE_DIR (mktemp -d)
apps/desktop/windows/node_modules/.bin/electron scripts/news/capture-emoji.cjs
and node scripts/news/render-emoji.mjs --proof
```

Inspect the four numbered PNGs under `$PEPPER_CAPTURE_DIR` at chat size. Check that the keyboard selection, query, and inserted emoji are legible. Then run `node scripts/news/render-emoji.mjs` in that same shell to write the square JPEG and muted H.264 loop to `apps/backend/news-media/`. The script overwrites the local `emoji-1` pair. Use a new file stem for a new edition once this post has gone live.

For a different feature, change the demo interaction and assertions first. Keep the final frame in the same position as the first. Follow the [editorial review](README.md) with the encoded file before publishing. The channel player loops the silent MP4. A standalone video player may stop on the opening pose.
