import React, { useContext, useState } from 'react';
import { Dimensions, StyleSheet, Text, View } from 'react-native';
import { sheetLayout as layout } from '../../shared/inboxLayout';
import { GlassButton } from './Glass';
import { Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

export function PanelHeader({ title, back, close, disabled, action }: {
  title: string; back?: boolean; close: () => void; disabled?: boolean; action?: React.ReactNode;
}) {
  const c = useColors();
  const side = { width: action ? 68 : layout.button };
  return <View style={{ flexDirection: 'row', alignItems: 'center', height: layout.barHeight, paddingHorizontal: 12 }}>
    <View style={side}>
      <GlassButton label={back ? 'Back' : 'Close'} disabled={disabled} onPress={close}
        radius={layout.button / 2} style={{ width: layout.button, height: layout.button }}>
        <Glyph name={back ? 'chevron.left' : 'xmark'} color={c.primary} size={14} />
      </GlassButton>
    </View>
    <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}
      style={[s.fill, { fontSize: 16, fontWeight: '600', textAlign: 'center', color: c.text }]}>{title}</Text>
    <View style={[side, { alignItems: 'flex-end' }]}>{action}</View>
  </View>;
}

export function ComposeSheet({ close, children }: { close: () => void; children: React.ReactNode }) {
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const [bounds, setBounds] = useState<{ width: number; height: number }>(() => Dimensions.get('window'));
  const compact = bounds.width < layout.compactWidth || bounds.height - top < layout.compactHeight;
  return <View accessibilityViewIsModal testID="compose-sheet" onLayout={event => setBounds(event.nativeEvent.layout)}
    style={[StyleSheet.absoluteFill, s.center, { backgroundColor: compact ? c.background : '#0005', padding: compact ? 0 : layout.margin,
      paddingTop: top + (compact ? 0 : layout.margin) }]}>
    <MacPressable accessible={false} focusable={false} onPress={close} style={[StyleSheet.absoluteFill, { top }]} />
    <View style={[{ backgroundColor: c.background, width: '100%', height: '100%', overflow: 'hidden' },
      !compact && { maxWidth: layout.maxWidth, maxHeight: layout.maxHeight, borderRadius: layout.radius,
        borderWidth: StyleSheet.hairlineWidth, borderColor: c.line }]}>
      {children}
    </View>
  </View>;
}
