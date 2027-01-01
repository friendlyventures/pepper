import React, { useEffect, useState } from 'react';
import {
  DeviceEventEmitter, findNodeHandle, Image, NativeModules, Pressable, processColor, requireNativeComponent,
  StyleSheet, Text, TextInput, UIManager, View,
  type PressableProps, type TextInputProps, type ViewProps, type ViewStyle,
} from 'react-native';

import { avatarUri } from '../../../mobile/avatarUri';
import { avatarSwatch } from '../../shared/avatar';
import { colorsById, isDarkTheme, useAppearance, wordmarkInk } from '../../../mobile/appearance';
import { groupAvatarInitials, groupAvatarTiles } from '../../../mobile/groups';
import type { Person } from '../../../mobile/model';

export function useColors() {
  return colorsById[useAppearance().active];
}

export const MenuAnchor = requireNativeComponent<ViewProps & {
  menuOptions: Record<string, unknown>;
  onMessageAction: (event: { nativeEvent: { action?: string; offset?: number; href?: string } }) => void;
}>('PepperMessageAnchor');

const ScrollAnchor = requireNativeComponent<ViewProps & { thumbColor: string }>('PepperScrollAnchor');
export function OverlayScroller() {
  return <ScrollAnchor thumbColor={useColors().muted} style={{ position: 'absolute', width: 1, height: 1 }} />;
}

// Each pane paints its own background beneath the transparent title bar.
export const TitleBarHeight = React.createContext(0);

export function useTitleBarHeight() {
  const [height, setHeight] = useState<number>(NativeModules.MacWindow.titleBarHeight ?? 32);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('PepperTitleBarHeight', setHeight);
    return () => sub.remove();
  }, []);
  return height;
}

export function Mark({ size = 56 }: { size?: number }) {
  const source = isDarkTheme(useAppearance().active) ? require('../../../mobile/assets/splash-icon-dark.png')
    : require('../../../mobile/assets/splash-icon.png');
  return <Image source={source} style={{ width: size, height: size }} />;
}

export function Wordmark() {
  const ink = isDarkTheme(useAppearance().active) ? wordmarkInk.dark : wordmarkInk.light;
  return <Image source={require('../../../mobile/assets/wordmark.png')} accessibilityRole="header"
    accessibilityLabel="Pepper" tintColor={ink} resizeMode="contain" style={{ width: 96, height: 27 }} />;
}

const symbols = new Map<string, Promise<string | null>>();
export function Glyph({ name, color, size = 16 }: { name: string; color: string; size?: number }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const key = name + ':' + size + ':' + color;
    if (!symbols.has(key)) symbols.set(key, NativeModules.MacWindow.symbol(name, size, processColor(color)));
    symbols.get(key)!.then(value => { if (live) setUri(value); });
    return () => { live = false; };
  }, [name, size, color]);
  // An AppKit image can intercept clicks at the center of its parent button.
  const style = { width: size, height: size, pointerEvents: 'none' as const };
  return uri ? <Image style={style} resizeMode="contain" source={{ uri }} /> : <View style={style} />;
}

export function Avatar({ person, size = 36, radius = size / 2 }: { person: Person; size?: number; radius?: number }) {
  const c = useColors();
  const shape = { height: size, width: size, borderRadius: radius, pointerEvents: 'none' as const };
  if (person.saved) {
    return <View style={[s.center, shape, { backgroundColor: c.primary }]}>
      <Glyph name="bookmark.fill" color={c.onPrimary} size={Math.round(size * 0.54)} />
    </View>;
  }
  if (person.photo && !person.deleted) {
    return <Image source={{ uri: avatarUri(person.photo) }} style={shape} />;
  }
  if (person.group && !person.deleted) {
    const tiles = groupAvatarTiles(person);
    const initials = tiles.length ? '' : groupAvatarInitials(person);
    return <View accessibilityElementsHidden
      style={[s.center, shape, { backgroundColor: c.selection, overflow: 'hidden' }]}>
      {tiles.length ? tiles.map(tile => (
        <View key={tile.person.id} style={{ position: 'absolute', left: size * tile.x, top: size * tile.y }}>
          <Avatar person={tile.person} size={size * tile.size} />
        </View>
      )) : initials ? (
        <Text style={{ color: c.primary, fontWeight: '600', fontSize: Math.round(size * 0.38) }}>{initials}</Text>
      ) : <Glyph name="person.2.fill" color={c.primary} size={Math.round(size * 0.56)} />}
    </View>;
  }
  const words = person.name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : '']
    .map(word => Array.from(word ?? '')[0]).join('').toUpperCase();
  return <View style={[s.center, shape, { backgroundColor: person.deleted ? c.surface : c[avatarSwatch(person.id)] }]}>
    <Text style={{ color: c.text, fontWeight: '600', fontSize: Math.round(size * 0.38) }}>
      {person.deleted ? '–' : initials}
    </Text>
  </View>;
}

// RN macOS 0.83 gates View.focus() behind enableImperativeFocus. Send the
// native view command so AppKit routes keystrokes to the selected control.
export function focusMacControl(view: View | null) {
  const tag = findNodeHandle(view);
  if (tag != null) UIManager.dispatchViewManagerCommand(tag, 'focus', []);
}

// Reuse the hover fill for keyboard focus, or dim custom artwork.
// Transcript media uses Pressable's native focus ring to keep its colors intact.
export function MacPressable({ style, highlight, idleOpacity, onFocus, onBlur, ...props }: PressableProps & {
  highlight?: string; idleOpacity?: number; ref?: React.Ref<View>;
}) {
  const [focused, setFocused] = useState(false);
  const [hover, setHover] = useState(false);
  return <Pressable {...props} enableFocusRing={false}
    onFocus={event => { setFocused(true); onFocus?.(event); }}
    onBlur={event => { setFocused(false); onBlur?.(event); }}
    onHoverIn={event => { setHover(true); props.onHoverIn?.(event); }}
    onHoverOut={event => { setHover(false); props.onHoverOut?.(event); }}
    style={state => [
      typeof style === 'function' ? style(state) : style,
      idleOpacity != null && !focused && !hover && !state.pressed && { opacity: idleOpacity },
      !props.disabled && highlight && (focused || hover) && { backgroundColor: highlight },
      !props.disabled && !highlight && focused && !state.pressed && { opacity: 0.78 },
    ]} />;
}

type ButtonProps = {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; danger?: boolean;
  children?: React.ReactNode; style?: ViewStyle;
};

export function Button({ label, onPress, disabled, primary, danger, children, style }: ButtonProps) {
  const c = useColors();
  return <MacPressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    accessibilityState={{ disabled: !!disabled }} onPress={onPress} focusable={!disabled}
    highlight={primary ? c.primaryHover : c.surface}
    style={({ pressed }) => [s.center, {
      backgroundColor: primary ? c.primary : 'transparent', borderRadius: 8, paddingHorizontal: 10, minHeight: 30,
      opacity: disabled ? 0.45 : pressed ? 0.7 : 1, cursor: disabled ? 'auto' : 'pointer',
    }, style]}>
    {children ?? <Text style={{ color: danger ? c.error : primary ? c.onPrimary : c.primary,
      fontWeight: '600', fontSize: 13 }}>{label}</Text>}
  </MacPressable>;
}

export function fieldFrame(c: ReturnType<typeof useColors>): ViewStyle {
  return { paddingHorizontal: 10, height: 32, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.line, backgroundColor: c.panel };
}

export function Field({ style, ...props }: TextInputProps & { ref?: React.Ref<TextInput> }) {
  const c = useColors();
  return <TextInput enableFocusRing={false} placeholderTextColor={c.muted} autoCorrect={false} autoCapitalize="none"
    accessibilityLabel={props.placeholder} {...props}
    style={[fieldFrame(c), { fontSize: 13, paddingTop: 6, paddingBottom: 3, color: c.text }, style]} />;
}

export function Note({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  const c = useColors();
  return <Text style={{ fontSize: 13, lineHeight: 18, color: error ? c.error : c.muted }}>{children}</Text>;
}

export const s = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  center: { alignItems: 'center', justifyContent: 'center' },
  page: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  form: { width: '100%', maxWidth: 338, gap: 12 },
  title: { fontSize: 21, letterSpacing: -0.45, fontWeight: '700' },
  name: { fontSize: 14, fontWeight: '600' },
  note: { fontSize: 12 },
  tiny: { fontSize: 11 },
});
