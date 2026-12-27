import React from 'react';
import { Clipboard, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { Colors } from '../../packages/brand/themes';
import { type AdminSignIn, displayCode, signInSubtitle, signInTitle, signInWarning } from './adminSignIn';
import { SystemNotice } from './SystemNotice';
import { localTime } from './localClock';
import { useCopySignInCode } from './useSignInMessage';

function Logo({ size }: { size: number }) {
  return <Image accessible={false} source={require('./assets/icon.png')}
    style={{ width: size, height: size, borderRadius: size * 0.23 }} />;
}

export function SignInEntry({ rail, ...props }: {
  color: Colors; show: () => void; dismiss: () => void; rail?: boolean; top?: number;
  surface: React.ReactNode; closeIcon: React.ReactNode;
}) {
  return <SystemNotice {...props} title={signInTitle} subtitle={signInSubtitle}
    railIcon={rail ? <Logo size={32} /> : undefined} />;
}

export function SignInMessage({ message, close, color, insets }: {
  message: AdminSignIn; close: () => void; color: Colors;
  insets?: { paddingLeft: number; paddingRight: number; paddingTop: number; bottom: number };
}) {
  const { copy, feedback, label } = useCopySignInCode(message, digits => Clipboard.setString(digits));
  return <View accessibilityViewIsModal onAccessibilityEscape={close} style={[s.backdrop, insets && {
    paddingLeft: insets.paddingLeft + 16, paddingRight: insets.paddingRight + 16,
    paddingTop: insets.paddingTop + 16, paddingBottom: insets.bottom + 16,
  }]}>
    <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
    <View style={[s.card, { backgroundColor: color.background }]}>
      <ScrollView keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
        contentContainerStyle={s.content}>
        <Logo size={48} />
        <Text accessibilityRole="header" style={[s.title, { color: color.text }]}>Pepper</Text>
        <Text style={[s.note, { color: color.muted }]}>{signInTitle}</Text>
        <Text style={[s.origin, { color: color.text }]}>{message.origin}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={label} focusable onPress={copy}
          style={({ pressed }) => [s.copy, { opacity: pressed ? 0.7 : 1 }]}>
          <Text adjustsFontSizeToFit numberOfLines={1} style={[s.code, { color: color.primary }]}>
            {displayCode(message)}
          </Text>
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={[s.note, { color: color.muted }]}>
          {feedback || 'Expires at ' + localTime(message.expiresAt)}
        </Text>
        <Text style={[s.warning, { color: color.text }]}>{signInWarning}</Text>
      </ScrollView>
      <Pressable accessibilityRole="button" onPress={close} style={({ pressed }) =>
        [s.done, { backgroundColor: color.primary, opacity: pressed ? 0.75 : 1 }]}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: color.onPrimary }}>Done</Text>
      </Pressable>
    </View>
  </View>;
}

const s = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 16,
    backgroundColor: 'rgba(0,0,0,0.28)' },
  card: { maxWidth: 360, width: '100%', maxHeight: '100%', borderRadius: 24, padding: 20 },
  content: { alignItems: 'center', paddingVertical: 4 },
  title: { fontWeight: '700', fontSize: 20, marginTop: 10 },
  note: { fontSize: 14, marginTop: 3, textAlign: 'center' },
  origin: { fontSize: 15, fontWeight: '600', marginTop: 18, textAlign: 'center' },
  copy: { cursor: 'pointer', maxWidth: '100%', minHeight: 44, justifyContent: 'center', marginTop: 6 },
  code: { fontSize: 34, letterSpacing: 2, fontWeight: '600', fontVariant: ['tabular-nums'] },
  warning: { textAlign: 'center', fontSize: 15, lineHeight: 21, marginTop: 16 },
  done: { minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 14, marginTop: 16 },
});
