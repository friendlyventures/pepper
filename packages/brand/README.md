# Appearance

Open **Settings → Appearance → Themes** to choose System, Light or Dark. System remembers a separate light and dark theme and starts with Cayenne and Ember. Choosing a theme saves it and previews it immediately. Closing the picker resumes the device’s current appearance. In Light or Dark mode, choosing a theme pins its appearance. Switching modes keeps both choices.

Appearance belongs to the installation because display conditions, brightness and system schedules vary between devices. Choices survive sign-out and restart. iOS, Android, macOS and Electron use the SQLite store in `apps/mobile/appearance.ts`. Older builds read the original mode and supported dark choice from `appearance`, falling back to Mocha for new dark themes. The companion `appearance_palette` row holds the light theme and any newer dark choice. Both rows update atomically. An unknown or mismatched ID falls back to Cayenne or Ember for that side only.

`themes.ts` defines the shared catalog, labels and selection rules. The Pepper pair is in `pepper.json`. The colors in `catppuccin.json`, `dracula.json` and `chat-palettes.json` adapt the following palettes for chat surfaces and contrast.

| Light | ID | Dark | ID |
| --- | --- | --- | --- |
| Cayenne | `cayenne` | Ember | `ember` |
| [Catppuccin Latte](https://catppuccin.com/palette/) | `latte` | [Catppuccin Mocha](https://catppuccin.com/palette/) | `mocha` |
| [GitHub Light Default](https://github.com/primer/github-vscode-theme) | `githubLight` | [One Dark Pro](https://github.com/Binaryify/OneDark-Pro) | `oneDark` |
| [Solarized Light](https://ethanschoonover.com/solarized/) | `solarizedLight` | [Dracula](https://draculatheme.com/contribute) | `dracula` |
| [Ayu Light](https://github.com/ayu-theme/ayu-colors) | `ayuLight` | [Tokyo Night](https://github.com/tokyo-night/tokyo-night-vscode-theme) | `tokyoNight` |
| [Atom One Light](https://github.com/atom/one-light-syntax) | `oneLight` | [Gruvbox](https://github.com/morhetz/gruvbox) | `gruvbox` |

Use `onPrimary` on filled controls and `onOutgoing` and `outgoingNote` on sent messages. Reserve `line` for decorative separators. Use green (`online`) on avatars and Online labels for presence. Keep unread markers in the theme accent (`primary`) and give unread pinned names semibold weight. Keep QR codes black on white. New themes should implement the same roles. Web uses the Pepper pair and follows the system media query.

After editing colors run `node scripts/build-theme.mjs` to update static stylesheets. For changes to the mark run `node scripts/build-icons.mjs`. Keep the splash backgrounds in app.json in sync. Run `node --test apps/mobile/test/theme.test.mjs` to check generated styles, screen literals, and [WCAG contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) for text and the presence indicator.

## Pepper artwork

`mark.mjs` holds the Wide Cutout P and Cutout Sans paths. Reserve the custom lettering for the Pepper wordmark. Use `wordmark.json` for its ink and ivory colors. The horizontal signature uses 24% symbol, 5% spacing and 71% wordmark.

`build-icons.mjs` generates the system-adaptive web marks, Apple Icon Composer layers, Android adaptive layers and notification glyph, Windows ICO, splash art and fallback PNGs. Apple applies its own mask and lighting and supports two gradient stops, so it uses the gradient endpoints. Android keeps the entire P inside its 66 dp safe circle. The Windows installer and taskbar share a nine-size ICO including 20 px and 40 px for 125% scaling. Use Cayenne for single-image destinations and Ember for dark appearances.
