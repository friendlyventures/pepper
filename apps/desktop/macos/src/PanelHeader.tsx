import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Easing, StyleSheet, Text, View } from 'react-native';
import { sheetLayout as layout } from '../../shared/inboxLayout';
import { GlassButton } from './Glass';
import { Glyph, MacPressable, s, TitleBarHeight, useColors } from './ui';

export function PanelHeader({ closeRef, title, back, fromMenu, close, disabled, action }: {
  closeRef?: React.Ref<View>; title: string; back?: boolean; fromMenu?: boolean; close: () => void; disabled?: boolean; action?: React.ReactNode;
}) {
  const c = useColors();
  const side = { width: action ? 68 : layout.button };
  return <View style={{ flexDirection: 'row', alignItems: 'center', height: layout.barHeight, paddingHorizontal: 12 }}>
    <View style={side}>
      <GlassButton ref={closeRef} label={fromMenu ? 'Back to menu' : back ? 'Back' : 'Close'} disabled={disabled} onPress={close}
        radius={layout.button / 2} style={{ width: layout.button, height: layout.button }}>
        <Glyph name={back || fromMenu ? 'chevron.left' : 'xmark'} color={c.primary} size={14} />
      </GlassButton>
    </View>
    <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}
      style={[s.fill, { fontSize: 16, fontWeight: '600', textAlign: 'center', color: c.text }]}>{title}</Text>
    <View style={[side, { alignItems: 'flex-end' }]}>{action}</View>
  </View>;
}

export function ComposeSheet({ close, children, animate, closing, onClosed }: {
  animate: boolean; closing: boolean; onClosed: () => void;
  close: () => void; children: React.ReactNode;
}) {
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const [bounds, setBounds] = useState<{ width: number; height: number }>(() => Dimensions.get('window'));
  const compact = bounds.width < layout.compactWidth || bounds.height - top < layout.compactHeight;
  const [progress] = useState(() => new Animated.Value(animate ? 0 : 1));
  const finish = useRef(onClosed);
  useLayoutEffect(() => { finish.current = onClosed; });
  useLayoutEffect(() => {
    if (!animate) {
      progress.setValue(1);
      if (closing) finish.current();
      return;
    }
    const motion = Animated.timing(progress, { toValue: closing ? 0 : 1, duration: closing ? 180 : 240,
      easing: Easing.out(Easing.cubic), useNativeDriver: false });
    motion.start(({ finished }) => { if (finished && closing) finish.current(); });
    return () => motion.stop();
  }, [animate, closing, progress]);
  return <Animated.View accessibilityViewIsModal testID="compose-sheet" onLayout={event => setBounds(event.nativeEvent.layout)}
    style={[StyleSheet.absoluteFill, s.center, { opacity: compact ? 1 : progress, backgroundColor: compact ? 'transparent' : '#0005', padding: compact ? 0 : layout.margin,
      paddingTop: top + (compact ? 0 : layout.margin) }]}>
    <MacPressable accessible={false} focusable={false} onPress={close} style={[StyleSheet.absoluteFill, { top }]} />
    <Animated.View pointerEvents={closing ? 'none' : 'auto'} style={[{ transform: [{ translateY:
      progress.interpolate({ inputRange: [0, 1], outputRange: [compact ? bounds.height : 18, 0] }) }],
      backgroundColor: c.background, width: '100%', height: '100%', overflow: 'hidden' },
      !compact && { maxWidth: layout.maxWidth, maxHeight: layout.maxHeight, borderRadius: layout.radius,
        borderWidth: StyleSheet.hairlineWidth, borderColor: c.line }]}>
      {children}
    </Animated.View>
  </Animated.View>;
}
