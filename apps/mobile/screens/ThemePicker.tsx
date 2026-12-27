import React, { useState } from 'react';
import { Pressable as NativePressable, StyleSheet, Text as NativeText, useWindowDimensions, View, type PressableProps, type TextProps } from 'react-native';

import { colorsById, themeIds, themeNames, themeShortNames, type AppearanceMode, type ThemeId, type ThemeSettings } from '../../../packages/brand/themes';
import { SettingContent, settingRows } from './SettingRow';

type PickerProps = ThemeSettings & {
  active: ThemeId;
  setMode: (mode: AppearanceMode) => void;
  choose: (id: ThemeId) => void;
  desktop?: boolean;
  pressable?: React.ComponentType<PressableProps>;
  label?: React.ComponentType<TextProps>;
  checkmark?: React.ReactNode;
};

const modes = { system: 'System', light: 'Light', dark: 'Dark' };

function MiniChat({ id }: { id: ThemeId }) {
  const c = colorsById[id];
  return <View style={[s.chat, { backgroundColor: c.background }]}>
    <View style={s.row}>
      <View style={[s.avatar, { backgroundColor: c.avatarSky }]} />
      <View style={[s.received, { backgroundColor: c.surface }]}>
        <View style={[s.ink, { backgroundColor: c.text }]} />
      </View>
    </View>
    <View style={[s.sent, { backgroundColor: c.outgoing }]}>
      <View style={[s.ink, { backgroundColor: c.onOutgoing }]} />
      <View style={[s.ink, { backgroundColor: c.onOutgoing, width: '64%' }]} />
    </View>
    <View style={s.row}>
      <View style={[s.field, { backgroundColor: c.panel, borderColor: c.line }]} />
      <View style={[s.avatar, { backgroundColor: c.primary }]} />
    </View>
  </View>;
}

export function ThemePicker({ mode, active, light, dark, setMode, choose, desktop,
  pressable: Pressable = NativePressable, label: Text = NativeText, checkmark }: PickerProps) {
  const c = colorsById[active];
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const fontSize = desktop ? 13 : 14;
  // Measure the actual pane, excluding the Duo rail or desktop sidebar.
  // Prefer two balanced rows over leaving one preview on a row by itself.
  const space = width ? (width + 10) / (fontScale * (desktop ? 87 : 95) + 10) : 3;
  const columns = space >= 5 ? 5 : space >= 3 ? 3 : space >= 2 ? 2 : 1;
  const horizontal = columns === 1;
  const fullNames = horizontal && (width * 0.68 - 12) >= fontSize * fontScale * 6;
  const cardWidth = width ? Math.floor((width + 10) / columns) - 10 : '30%';
  return <View style={s.picker} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={[s.segments, horizontal && s.column, { backgroundColor: c.surface }]}>
      {(['system', 'light', 'dark'] as const).map(value =>
        <Pressable key={value} testID={'appearance-' + value} accessibilityRole="radio"
          accessibilityState={{ checked: mode === value }} accessibilityLabel={modes[value]}
          focusable onPress={() => setMode(value)}
          style={({ pressed }) => [s.segment, !horizontal && s.fill, { minHeight: desktop ? 28 : 44,
            backgroundColor: mode === value ? c.background : 'transparent' }, pressed && s.pressed]}>
          <Text style={{ fontSize, color: mode === value ? c.text : c.muted,
            fontWeight: mode === value ? '600' : '500' }}>{modes[value]}</Text>
        </Pressable>)}
    </View>
    {(['light', 'dark'] as const).map(side =>
      <View key={side} style={s.section}>
        <Text accessibilityRole="header" style={{ fontSize: desktop ? 14 : 17, fontWeight: '600', color: c.text }}>
          {modes[side]}
        </Text>
        <View style={s.cards}>
          {themeIds[side].map(id => {
            const selected = mode === 'system' ? light === id || dark === id : active === id;
            return <Pressable key={id} testID={'theme-' + id} accessibilityRole="radio"
              accessibilityLabel={themeNames[id]} accessibilityState={{ checked: selected }}
              focusable onPress={() => choose(id)}
              style={({ pressed }) => [s.card, { width: cardWidth }, horizontal && s.inline, pressed && s.pressed]}>
              <View pointerEvents="none" style={[s.outline, horizontal && { width: '32%' },
                { borderColor: selected ? c.primary : c.line }]}>
                <MiniChat id={id} />
                {selected && <View style={[s.badge, { backgroundColor: c.primary, borderColor: c.background }]}>
                  {checkmark ?? <View style={[s.check, { borderColor: c.onPrimary }]} />}
                </View>}
              </View>
              <Text style={{ fontSize, fontWeight: selected ? '600' : '400', color: selected ? c.text : c.muted,
                textAlign: horizontal ? 'left' : 'center', flexShrink: 1 }}>
                {fullNames ? themeNames[id] : themeShortNames[id]}
              </Text>
            </Pressable>;
          })}
        </View>
      </View>)}
  </View>;
}

// Mobile pushes a full screen. Desktop keeps the preview alongside Settings.
export function ThemeDisclosure({ endPreview, open, icon, ...props }: PickerProps & {
  endPreview: () => void; open?: () => void; icon?: React.ReactNode;
}) {
  const { mode, active, light, dark, desktop, pressable: Pressable = NativePressable, label: Text = NativeText } = props;
  const [expanded, setExpanded] = useState(false);
  const c = colorsById[active];
  const summary = mode === 'system' ? 'System · ' + themeShortNames[light] + ' / ' + themeShortNames[dark] : themeNames[active];
  const compactSummary = mode === 'system' ? 'System · ' + themeShortNames[active] : themeShortNames[active];
  function toggle() {
    if (open) return open();
    if (expanded) endPreview();
    setExpanded(!expanded);
  }
  return <>
    <Pressable testID="open-themes" accessibilityRole="button" accessibilityLabel="Themes"
      accessibilityValue={{ text: summary }} accessibilityState={open ? undefined : { expanded }}
      focusable onPress={toggle}
      style={({ pressed }) => [desktop ? settingRows.desktop : settingRows.mobile, s.disclosure, pressed && s.pressed]}>
      <SettingContent title="Themes" value={desktop ? summary : compactSummary} icon={icon} color={c}
        desktop={desktop} label={Text} />
      <View style={[s.chevron, { borderColor: c.muted, transform: [{ rotate: expanded ? '45deg' : '-45deg' }] }]} />
    </Pressable>
    {expanded && <View style={{ paddingVertical: 10 }}><ThemePicker {...props} /></View>}
  </>;
}

const s = StyleSheet.create({
  picker: { gap: 18 },
  section: { gap: 9 },
  disclosure: { cursor: 'pointer' },
  chevron: { width: 8, height: 8, borderRightWidth: 1.6, borderBottomWidth: 1.6, marginRight: 4 },
  segments: { flexDirection: 'row', borderRadius: 18, padding: 3 },
  segment: { alignItems: 'center', justifyContent: 'center', borderRadius: 15, cursor: 'pointer' },
  column: { flexDirection: 'column' },
  fill: { flex: 1 },
  pressed: { opacity: 0.66 },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center' },
  card: { gap: 5, cursor: 'pointer' },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  outline: { borderWidth: 2, borderRadius: 14, padding: 2 },
  badge: { position: 'absolute', top: 2, right: 2, width: 20, height: 20, borderRadius: 10, borderWidth: 1.5,
    alignItems: 'center', justifyContent: 'center' },
  check: { width: 5, height: 9, marginBottom: 2, borderRightWidth: 2, borderBottomWidth: 2, transform: [{ rotate: '45deg' }] },
  chat: { gap: 6, borderRadius: 10, padding: 7 },
  row: { flexDirection: 'row', gap: 3, alignItems: 'center' },
  avatar: { width: 10, height: 10, borderRadius: 5 },
  received: { padding: 5, width: '56%', borderRadius: 6, borderBottomLeftRadius: 2 },
  sent: { alignSelf: 'flex-end', padding: 5, gap: 3, width: '71%', borderRadius: 7, borderBottomRightRadius: 2 },
  ink: { height: 2, borderRadius: 1, opacity: 0.66 },
  field: { flex: 1, height: 9, borderWidth: 1, borderRadius: 5 },
});
