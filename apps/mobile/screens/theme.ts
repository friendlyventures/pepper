import { DarkTheme, DefaultTheme } from 'expo-router';
import { Platform, StyleSheet } from 'react-native';

import { colorsById, isDarkTheme, useAppearance, type ThemeId } from '../appearance';

export const actionSize = Platform.OS === 'android' ? 48 : 44;

// Controls sit over arbitrary footage even when the app is in light mode.
export const mediaControl = { ink: colorsById.latte.background, fill: colorsById.mocha.panel + 'A6' };
export const cameraControl = {
  ink: DefaultTheme.colors.card,
  backdrop: DarkTheme.colors.background,
  recording: DarkTheme.colors.notification,
};

function makeTheme(id: ThemeId) {
  const color = colorsById[id];
  const base = StyleSheet.create({
    screen: { flex: 1, backgroundColor: color.background },
    bar: { paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', minHeight: 58, gap: 8 },
    center: { alignItems: 'center', justifyContent: 'center' },
    heading: { color: color.text, fontWeight: '700', fontSize: 32, letterSpacing: -0.9 },
    title: { color: color.text, fontWeight: '600', fontSize: 17 },
    copy: { fontSize: 15, lineHeight: 21, color: color.muted },
    note: { fontSize: 13, lineHeight: 18, color: color.muted },
    action: { width: actionSize, height: actionSize, borderRadius: actionSize / 2, alignItems: 'center', justifyContent: 'center' },
    pressed: { opacity: 0.58 },
  });
  // The navigator itself is exposed behind rounded scenes during a back swipe.
  const theme = isDarkTheme(id) ? DarkTheme : DefaultTheme;
  const navigation = { ...theme, colors: { ...theme.colors, background: color.background, card: color.background,
    primary: color.primary, text: color.text, border: color.line, notification: color.error } };
  return { id, base, color, navigation };
}

const themes: Partial<Record<ThemeId, ReturnType<typeof makeTheme>>> = {};

export function useTheme() {
  const { active } = useAppearance();
  return themes[active] ??= makeTheme(active);
}

// Build styles once per theme used on this device. Repaint mounted screens
// without remounting the router, the keyboard or a draft in progress.
export function themedStyles<T>(create: (theme: ReturnType<typeof makeTheme>) => T) {
  const styles: Partial<Record<ThemeId, T>> = {};
  return function useStyles() {
    const theme = useTheme();
    const s = styles[theme.id] ??= create(theme);
    return { ...theme, s };
  };
}
