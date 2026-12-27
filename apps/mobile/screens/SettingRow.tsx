import type { ReactNode } from 'react';
import { Platform, StyleSheet, Text, View, type TextProps } from 'react-native';

import type { Colors } from '../../../packages/brand/themes';

// Keep the text column, inset separators and controls aligned across each group.
// The desktop panel already supplies its own horizontal padding.
const padding = 14;
const iconWidth = 22;
const gap = 10;

export const settingRows = StyleSheet.create({
  mobile: { flexDirection: 'row', alignItems: 'center', gap, minHeight: Platform.OS === 'android' ? 52 : 48,
    paddingHorizontal: padding, paddingVertical: 8 },
  desktop: { flexDirection: 'row', alignItems: 'center', gap, minHeight: 38 },
  icon: { width: iconWidth, alignItems: 'center' },
  divider: { marginLeft: padding + iconWidth + gap, height: StyleSheet.hairlineWidth },
  desktopDivider: { marginLeft: 20 + gap, height: StyleSheet.hairlineWidth },
  label: { flex: 1, gap: 2 },
  summary: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: gap, rowGap: 2 },
});

export function SettingContent({ icon, title, value, detail, color, desktop, label: Label = Text }: {
  icon: ReactNode; title: string; value?: string; detail?: string; color: Colors;
  desktop?: boolean; label?: React.ComponentType<TextProps>;
}) {
  return <>
    {desktop ? icon : <View style={settingRows.icon}>{icon}</View>}
    <View style={settingRows.label}>
      <View style={settingRows.summary}>
        <Label style={{ color: color.text, fontSize: desktop ? 13 : 17, flexGrow: 1, flexShrink: 1 }}>{title}</Label>
        {!!value && <Label style={{ color: color.muted, fontSize: desktop ? 13 : 15, flexShrink: 1 }}>{value}</Label>}
      </View>
      {!!detail && <Label style={{ color: color.muted, fontSize: 13, lineHeight: 18 }}>{detail}</Label>}
    </View>
  </>;
}
