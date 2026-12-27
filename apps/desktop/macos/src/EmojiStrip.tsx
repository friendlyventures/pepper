import React, { useLayoutEffect, useRef } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { emojiItemWidth, emojiStripHeight, emojiStripPadding, type EmojiMenu } from '../../shared/emoji';
import { Glass } from './Glass';
import { s, useColors } from './ui';

export function EmojiStrip({ menu, index, select, choose, dismiss, bottom, inset, available }: {
  menu: EmojiMenu; index: number; select: (index: number) => void; choose: (emoji: string) => void;
  dismiss: () => void; bottom: number; inset: number; available: number;
}) {
  const c = useColors();
  const strip = useRef<ScrollView>(null);
  const offset = useRef(0);
  const width = Math.min(available, 372, menu.choices.length * emojiItemWidth + 2 * emojiStripPadding);
  const inner = width - 2 * emojiStripPadding;
  useLayoutEffect(() => {
    const left = index * emojiItemWidth;
    const x = Math.min(left, Math.max(offset.current, left + emojiItemWidth - inner));
    if (x !== offset.current) {
      offset.current = x;
      strip.current?.scrollTo({ x, animated: false });
    }
  }, [index, inner, menu.query]);

  // Keep the same rail mounted as the query changes. The composer and
  // transcript keep their layout, even when only one emoji matches.
  return <>
    <Pressable focusable={false} accessibilityLabel="Dismiss emoji suggestions" onPress={dismiss}
      style={{ position: 'absolute', zIndex: 3, top: 0, left: 0, right: 0, bottom: bottom - 6 }} />
    <Glass radius={emojiStripHeight / 2} style={{ position: 'absolute', zIndex: 4, left: inset, bottom,
      width, height: emojiStripHeight, paddingHorizontal: emojiStripPadding }}>
      <ScrollView horizontal ref={strip} testID="emoji-suggestions" accessibilityLabel="Emoji suggestions"
        keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false}
        scrollEventThrottle={16} onScroll={e => { offset.current = e.nativeEvent.contentOffset.x; }}
        style={{ borderRadius: emojiItemWidth / 2, overflow: 'hidden' }} contentContainerStyle={{ alignItems: 'center' }}>
        {menu.choices.map((emoji, i) =>
          <Pressable key={emoji} focusable={false} accessibilityRole="button" accessibilityLabel={'Insert ' + emoji}
            accessibilityState={{ selected: i === index }} onHoverIn={() => { if (i !== index) select(i); }}
            onPress={() => choose(emoji)} style={({ pressed }) => [s.center, {
              cursor: 'pointer', width: emojiItemWidth, height: emojiItemWidth, borderRadius: emojiItemWidth / 2,
              backgroundColor: i === index ? c.primary + '24' : undefined, opacity: pressed ? 0.65 : 1,
            }]}>
            <Text style={{ fontSize: 24 }}>{emoji}</Text>
          </Pressable>)}
      </ScrollView>
    </Glass>
  </>;
}
