import React, { useState } from 'react';
import { Pressable as NativePressable, StyleSheet, Text, useWindowDimensions, View, type PressableProps } from 'react-native';
import { colorsById, useAppearance } from '../appearance';
import type { MediaQualitySettings } from '../mediaQualitySettings';

export function MediaQualityPicker({ settings, desktop, icon, pressable: Pressable = NativePressable }: {
  settings: MediaQualitySettings;
  desktop?: boolean;
  icon: (kind: 'photo' | 'video' | 'camera') => React.ReactNode;
  pressable?: React.ComponentType<PressableProps>;
}) {
  const c = colorsById[useAppearance().active];
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const stacked = width > 0 && (width - (desktop ? 0 : 28)) / fontScale < 288;
  const note = { color: c.muted, fontSize: desktop ? 13 : 14, lineHeight: desktop ? 18 : 20 };
  return <View onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ gap: desktop ? 14 : 16 }}>
    {settings.groups.map(({ kind, title, choices }) =>
      <View key={kind} style={[styles.section, !desktop && { backgroundColor: c.surface, padding: 14 }]}>
        <View style={styles.title}>
          {icon(kind)}
          <Text accessibilityRole="header" style={{ color: c.text, fontSize: desktop ? 14 : 17, fontWeight: '600' }}>{title}</Text>
        </View>
        <View accessibilityRole="radiogroup" accessibilityLabel={title}
          style={[styles.track, stacked && styles.column, { backgroundColor: desktop ? c.surface : c.panel }]}>
          {choices.map(({ id, selected, label, detail, choose }) =>
            <Pressable key={id} testID={kind + '-quality-' + id} focusable
              accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: settings.busy }}
              accessibilityLabel={title + ', ' + label}
              accessibilityHint={detail}
              onPress={() => { if (!selected && !settings.busy) choose(); }}
              style={({ pressed }) => [styles.option, !stacked && styles.fill, { minHeight: desktop ? 44 : 52,
                backgroundColor: selected ? c.background : undefined, opacity: pressed ? 0.65 : 1 }]}>
              <Text style={{ fontSize: desktop ? 13 : 14, fontWeight: selected ? '600' : '500',
                textAlign: 'center', color: selected ? c.primary : c.muted }}>{label}</Text>
              <Text style={{ fontSize: desktop ? 11 : 12, color: c.muted, textAlign: 'center' }}>
                {detail}
              </Text>
            </Pressable>)}
        </View>
        {kind === 'photo' && <Text style={note}>Photo size is measured along the long edge.</Text>}
      </View>)}
    <Text accessibilityRole={settings.failed ? 'alert' : undefined} style={[note, settings.failed && { color: c.error }]}>
      {desktop && settings.scope ? settings.scope + ' ' : ''}{settings.hint}
    </Text>
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 8, borderRadius: 16 },
  title: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  track: { flexDirection: 'row', borderRadius: 15, padding: 3 },
  column: { flexDirection: 'column' },
  option: { alignItems: 'center', justifyContent: 'center', borderRadius: 12, cursor: 'pointer', paddingHorizontal: 2, paddingVertical: 5, gap: 2 },
  fill: { flex: 1 },
});
