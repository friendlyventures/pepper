# Liquid Glass

`engine.ts` is the unmodified WebGL2 engine from the [Liquid Glass React kit](https://liquidglass.onemorethink.dev/). It is copied locally so the renderer never pulls remote scripts or resources.

- [Installation registry](https://liquidglass.onemorethink.dev/r/liquid-glass.json), SHA-256 `40cf0646c8a809be579c5be0f10d4ea0b602857f2668ff71f092312a7b26a803`
- `engine.ts` SHA-256 `e5619d0f2c2d765098ba43650633b2e7d53beadc46b8ac3e33899b0d60543feb`
- [Upstream MIT license](https://github.com/bilalgursen/liquid-glass/blob/main/LICENSE) and third-party notices ship in [liquid-glass-LICENSE.txt](../../../public/liquid-glass-LICENSE.txt).

`src/Glass.tsx` uses the engine's tinted lens for lighting and the rim. Chromium composites the content behind it using `backdrop-filter`. This keeps message text, media, and drafts out of canvas snapshots and lets the compositor handle scrolling. In contrast to macOS system glass, the Windows material only samples the app window. Repeated transcript elements such as date labels use CSS alone to keep the GPU workload independent of transcript length.

To add a glass control, put `<Glass />` inside the existing button or surface. Keep the host's usual geometry, focus behavior and accessible name. Use the existing `chat-glass` class or set `data-glass` to `control`, `pill` or `panel`. For changes to this adapter, check light and dark themes, multiline input, reduced motion, and WebGL disabled.
