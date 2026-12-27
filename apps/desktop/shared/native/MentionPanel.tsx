import React, { useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, ScrollView, Text, View } from 'react-native';
import type { MentionChoice, MentionMenu } from '../../../mobile/mentions';
import type { Person } from '../../../mobile/model';
import { mentionPanelHeight, mentionRowHeight } from '../mentions';

export function MentionPanel({ menu, index, choose, onHoverIndex, bottom, available, inset, colors: c, avatar, reduce }: {
  menu: MentionMenu; index: number; choose: (choice: MentionChoice) => void;
  onHoverIndex?: (index: number) => void;
  bottom: number; available: number; inset: number; reduce: boolean;
  colors: Record<'panel' | 'text' | 'muted' | 'primary' | 'onPrimary', string>;
  avatar: (person: Person, size: number) => React.ReactNode;
}) {
  const [hover, setHover] = useState<number>();
  const [appear] = useState(() => new Animated.Value(reduce ? 1 : 0));
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const height = mentionPanelHeight(menu.choices.length, available);
  useLayoutEffect(() => {
    if (reduce) return appear.setValue(1);
    const animation = Animated.timing(appear, {
      toValue: 1, easing: Easing.out(Easing.cubic), duration: 150, useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [appear, reduce]);
  useLayoutEffect(() => {
    setHover(undefined);
    const top = index * mentionRowHeight;
    const y = Math.min(top, Math.max(offset.current, top + mentionRowHeight - height + 8));
    if (y !== offset.current) {
      offset.current = y;
      scroll.current?.scrollTo({ y, animated: false });
    }
  }, [index, menu.query, height]);

  return <Animated.View testID="mention-suggestions" style={{
    position: 'absolute', zIndex: 4, left: inset, right: inset, maxWidth: 380, height, bottom,
    backgroundColor: c.panel, borderRadius: 16, padding: 4, opacity: appear,
    transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [7, 0] }) }],
    shadowColor: '#000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.18, shadowRadius: 10,
  }}>
    <ScrollView ref={scroll} keyboardShouldPersistTaps="always" showsVerticalScrollIndicator={false}
      scrollEventThrottle={16} onScroll={event => { offset.current = event.nativeEvent.contentOffset.y; }}
      style={{ borderRadius: 12, overflow: 'hidden' }}>
      {menu.choices.map((choice, i) => {
        const person = choice.kind === 'person' ? choice.person : undefined;
        const selected = (hover ?? index) === i;
        return <Pressable key={person?.id ?? '@gif'} accessibilityRole="button" focusable={false}
          accessibilityLabel={person ? 'Mention ' + person.name + (person.bot ? ', Bot' : '') : 'Search GIFs with @gif'}
          accessibilityState={{ selected }} onHoverIn={() => onHoverIndex ? onHoverIndex(i) : setHover(i)} onHoverOut={() => setHover(undefined)}
          onPress={() => choose(choice)}
          style={({ pressed }) => ({
            height: mentionRowHeight, borderRadius: 12, flexDirection: 'row', alignItems: 'center',
            paddingHorizontal: 9, gap: 10, backgroundColor: selected ? c.primary + '20' : undefined,
            opacity: pressed ? 0.65 : 1, cursor: 'pointer',
          })}>
          {person ? avatar(person, 32) : <View style={{ backgroundColor: c.primary, width: 32, height: 32,
            borderRadius: 16, justifyContent: 'center', alignItems: 'center' }}>
            <Text style={{ color: c.onPrimary, fontSize: 12, fontWeight: '800' }}>GIF</Text>
          </View>}
          <Text numberOfLines={1} style={{ color: c.text, fontWeight: '500', fontSize: 14, flexShrink: 1 }}>
            {person?.name ?? 'GIF Search'}
          </Text>
          {!person && <Text style={{ color: c.muted, fontSize: 13 }}>@gif</Text>}
        </Pressable>;
      })}
    </ScrollView>
  </Animated.View>;
}
