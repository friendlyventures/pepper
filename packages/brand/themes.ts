import pepper from './pepper.json';
import palette from './catppuccin.json';
import dracula from './dracula.json';
import chat from './chat-palettes.json';

export type Colors = Record<keyof typeof palette, string>;
export type AppearanceMode = 'system' | 'light' | 'dark';

function catppuccin(mode: 'light' | 'dark') {
  return Object.fromEntries(Object.entries(palette).map(([key, pair]) => [key, pair[mode]])) as Colors;
}

const light = {
  cayenne: pepper.cayenne,
  latte: catppuccin('light'),
  githubLight: chat.githubLight,
  solarizedLight: chat.solarizedLight,
  ayuLight: chat.ayuLight,
  oneLight: chat.oneLight,
};
const dark = {
  ember: pepper.ember,
  mocha: catppuccin('dark'),
  oneDark: chat.oneDark,
  dracula,
  tokyoNight: chat.tokyoNight,
  gruvbox: chat.gruvbox,
};

export const colorsById = { ...light, ...dark } satisfies Record<string, Colors>;
// The pin sits over full-color map tiles, independent of the app appearance.
export const mapPinInk = colorsById.githubLight.onPrimary;
export type ThemeId = keyof typeof colorsById;
export const themeIds = {
  light: Object.keys(light) as (keyof typeof light)[],
  dark: Object.keys(dark) as (keyof typeof dark)[],
};
export const themeNames: Record<ThemeId, string> = {
  cayenne: 'Cayenne',
  ember: 'Ember',
  latte: 'Catppuccin Latte',
  githubLight: 'GitHub Light Default',
  solarizedLight: 'Solarized Light',
  ayuLight: 'Ayu Light',
  oneLight: 'Atom One Light',
  mocha: 'Catppuccin Mocha',
  oneDark: 'One Dark Pro',
  dracula: 'Dracula',
  tokyoNight: 'Tokyo Night',
  gruvbox: 'Gruvbox',
};
export const themeShortNames = {
  ...themeNames,
  latte: 'Latte',
  mocha: 'Mocha',
  githubLight: 'GitHub Light',
  solarizedLight: 'Solarized',
  oneLight: 'One Light',
};

export function isDarkTheme(id: ThemeId): id is keyof typeof dark {
  return Object.prototype.hasOwnProperty.call(dark, id);
}

export function isLightPalette(colors: Colors) {
  return themeIds.light.some(id => colorsById[id] === colors);
}

export type ThemeSettings = {
  mode: AppearanceMode;
  light: keyof typeof light;
  dark: keyof typeof dark;
};

// Accept old installs with no light preference and recover independently if
// a theme from a newer client is unavailable on this build.
export function readThemes(saved: Partial<Record<keyof ThemeSettings, unknown>> | null, initial: AppearanceMode = 'system'): ThemeSettings {
  const mode = saved?.mode;
  return {
    mode: mode === 'system' || mode === 'light' || mode === 'dark' ? mode : initial,
    light: themeIds.light.find(id => saved?.light === id) ?? 'cayenne',
    dark: themeIds.dark.find(id => saved?.dark === id) ?? 'ember',
  };
}

export function chooseTheme(settings: ThemeSettings, id: ThemeId): ThemeSettings {
  const automatic = settings.mode === 'system';
  return isDarkTheme(id)
    ? { ...settings, dark: id, mode: automatic ? 'system' : 'dark' }
    : { ...settings, light: id, mode: automatic ? 'system' : 'light' };
}
