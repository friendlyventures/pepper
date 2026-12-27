import React, { type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Colors } from '../../packages/brand/themes';

export const noticeRadius = 19;

// Only public-facing copy belongs here. The action opens any private details.
export function SystemNotice({ title, subtitle, color, surface, closeIcon, show, dismiss, top, railIcon }: {
  title: string; subtitle: string; color: Colors;
  surface: ReactNode; closeIcon: ReactNode; railIcon?: ReactNode;
  show: () => void; dismiss: () => void; top?: number;
}) {
  const banner = <View style={[s.banner, !!railIcon && s.rail]}>
    {surface}
    <Pressable accessibilityRole="button" accessibilityLiveRegion="polite" focusable
      accessibilityLabel={'Pepper · ' + title} accessibilityHint={subtitle}
      onPress={show} style={({ pressed }) => [s.action, !!railIcon && s.icon, pressed && s.pressed]}>
      {railIcon ?? <>
        <Text style={[s.label, s.title, { color: color.text }]}>{title}</Text>
        <Text style={[s.label, { color: color.text }]}>{subtitle}</Text>
      </>}
    </Pressable>
    {!railIcon && <Pressable accessibilityRole="button" accessibilityLabel={'Dismiss ' + title} focusable
      onPress={dismiss} style={({ pressed }) => [s.close, pressed && s.pressed]}>
      {closeIcon}
    </Pressable>}
  </View>;
  if (top === undefined) return banner;
  return <View pointerEvents="box-none" style={[s.floating, { top }]}>
    <View style={s.floatingContent}>{banner}</View>
  </View>;
}

const s = StyleSheet.create({
  floating: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  floatingContent: { width: '100%', maxWidth: 390 },
  banner: { flexDirection: 'row', marginHorizontal: 15, marginVertical: 4, minHeight: 56 },
  rail: { alignSelf: 'center', marginHorizontal: 0, width: 48, minHeight: 48 },
  action: { flex: 1, justifyContent: 'center', paddingStart: 15, paddingVertical: 8, cursor: 'pointer' },
  icon: { alignItems: 'center', paddingStart: 0 },
  label: { fontSize: 15, lineHeight: 18 },
  title: { fontWeight: '600' },
  close: { width: 44, alignItems: 'center', justifyContent: 'center', cursor: 'pointer' },
  pressed: { opacity: 0.6 },
});
