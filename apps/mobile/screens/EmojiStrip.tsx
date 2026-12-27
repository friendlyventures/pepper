import { useEffect, useLayoutEffect, useRef } from 'react';
import { Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { actionSize, themedStyles } from './theme';
import { ControlSurface, noScrollIndicators } from './ui';

const radius = actionSize / 2 + 2;

export function EmojiStrip({ query, choices, choose, dismiss, bottom, left, right }: {
  query: string; choices: readonly string[]; choose: (emoji: string) => void; dismiss: () => void;
  bottom: number; left: number; right: number;
}) {
  const { s, base, color } = useStyles();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  // Keep the glass and scroll view mounted across keystrokes. A narrowed
  // search always starts with the best match, even after a horizontal swipe.
  useLayoutEffect(() => {
    scroll.current?.scrollTo({ x: 0, animated: false });
  }, [query]);
  useEffect(() => {
    // Android's Back gesture can close the IME without blurring the editor.
    if (Platform.OS !== 'android') return;
    const sub = Keyboard.addListener('keyboardDidHide', dismiss);
    return () => sub.remove();
  }, [dismiss]);

  return <View pointerEvents="box-none" style={[s.bounds, { left, right, bottom }]}>
    <View style={[s.panel, { width: actionSize * Math.min(8, choices.length) + 8 }]}
      testID="emoji-completion" onAccessibilityEscape={dismiss}>
      <ControlSurface radius={radius} fallback={color.panel} />
      <ScrollView {...noScrollIndicators} ref={scroll} horizontal style={s.clip} contentContainerStyle={s.row}
        keyboardShouldPersistTaps="always" keyboardDismissMode="none" scrollsToTop={false}>
        {choices.map(emoji => (
          <Pressable key={emoji} accessibilityRole="button" accessibilityLabel={emoji}
            onPress={() => choose(emoji)} style={({ pressed }) => [base.action, pressed && s.pressed]}>
            <Text maxFontSizeMultiplier={1.2} style={s.glyph}>{emoji}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  bounds: { position: 'absolute', alignItems: 'flex-start', zIndex: 1 },
  panel: { maxWidth: '100%', height: radius * 2, borderRadius: radius,
    boxShadow: `0 3px 14px ${color.onlineRing}24` },
  clip: { borderRadius: radius },
  row: { paddingHorizontal: 4, alignItems: 'center' },
  pressed: { backgroundColor: color.primary + '20' },
  glyph: { fontSize: 26, includeFontPadding: false },
}));
