import { openDatabaseSync } from 'expo-sqlite';
import { useSyncExternalStore } from 'react';
import { Appearance, useColorScheme } from 'react-native';

import { chooseTheme, isDarkTheme, readThemes, type AppearanceMode, type ThemeId, type ThemeSettings } from '../../packages/brand/themes';

export { default as wordmarkInk } from '../../packages/brand/wordmark.json';
export {
  colorsById, isDarkTheme, isLightPalette, themeIds, themeNames, themeShortNames, type AppearanceMode, type ThemeId,
} from '../../packages/brand/themes';

// App-wide preferences survive clearing an account, including in the demo.
// Both the Expo and Mac adapters reuse the existing mailbox connection.
const db = openDatabaseSync('passkey-mailbox.db');
db.execSync(`
  CREATE TABLE IF NOT EXISTS appearance (
    slot INTEGER PRIMARY KEY CHECK(slot=1),
    mode TEXT NOT NULL CHECK(mode IN ('system','light','dark')),
    dark TEXT NOT NULL CHECK(dark IN ('mocha','dracula'))
  );
  CREATE TABLE IF NOT EXISTS appearance_palette (
    slot INTEGER PRIMARY KEY CHECK(slot=1),
    light TEXT NOT NULL,
    custom_dark TEXT
  );
`);
// Old builds can still read and write their constrained mode/dark row.
// A new dark palette uses Mocha there, so an old client switching to
// Dracula still takes precedence when this build next starts.
let settings = readThemes(db.getFirstSync<ThemeSettings>(`
  SELECT a.mode, p.light, CASE WHEN a.dark = 'mocha' THEN COALESCE(p.custom_dark, a.dark) ELSE a.dark END AS dark
  FROM appearance a LEFT JOIN appearance_palette p ON p.slot = a.slot WHERE a.slot = 1
`));
let preview: ThemeId | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function applyNativeMode() {
  // 'unspecified' is the system reset supported by both RN versions.
  const mode = preview ? isDarkTheme(preview) ? 'dark' : 'light' : settings.mode;
  Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
}
applyNativeMode();

function update(next: ThemeSettings, sample?: ThemeId) {
  if (next.mode !== settings.mode || next.dark !== settings.dark || next.light !== settings.light) {
    const legacyDark = next.dark === 'dracula' ? 'dracula' : 'mocha';
    db.withTransactionSync(() => {
      db.runSync('INSERT OR REPLACE INTO appearance (slot, mode, dark) VALUES (1, ?, ?)', next.mode, legacyDark);
      db.runSync('INSERT OR REPLACE INTO appearance_palette (slot, light, custom_dark) VALUES (1, ?, ?)',
        next.light, legacyDark === next.dark ? null : next.dark);
    });
  } else if (sample === preview) return;
  preview = sample;
  settings = { ...next };
  applyNativeMode();
  for (const listener of listeners) listener();
}

function setMode(mode: AppearanceMode) {
  update({ ...settings, mode });
}

function choose(id: ThemeId) {
  update(chooseTheme(settings, id), settings.mode === 'system' ? id : undefined);
}

function endPreview() {
  if (preview) update(settings);
}

function selected() {
  return settings;
}

export function useAppearance() {
  const { mode, light, dark } = useSyncExternalStore(subscribe, selected);
  const device = useColorScheme();
  const scheme = mode === 'system' ? device : mode;
  const active = preview ?? (scheme === 'dark' ? dark : light);
  return { mode, light, dark, active, setMode, choose, endPreview };
}
