import React, { memo, useEffect, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, View } from 'react-native';
import { AnimationVisible } from './animationVisibility';

const cycle = 800;

function createPulse() {
  // One clock keeps the dots 150 ms apart. Only their diameter changes.
  const clock = new Animated.Value(0);
  const dots = [0, 150, 300].map(delay =>
    Animated.modulo(Animated.add(clock, cycle - delay), cycle).interpolate({
      inputRange: [0, 16, 40, 80, 160, 240, 320, 336, 360, 400, 480, 560, 640, cycle],
      outputRange: [.625, .74, .81, .88, .95, .99, 1, .88, .82, .75, .67, .64, .625, .625],
    }));
  return { clock, dots };
}

export const TypingPreview = memo(function TypingPreview({ color, fontSize, reduced }: {
  color: string; fontSize: number; reduced: boolean;
}) {
  const [{ clock, dots }] = useState(createPulse);
  const visible = React.useContext(AnimationVisible);
  useEffect(() => {
    if (reduced || !visible) return;
    const loop = Animated.loop(Animated.timing(clock, {
      toValue: cycle, duration: cycle, easing: Easing.linear,
      isInteraction: false, useNativeDriver: Platform.OS !== 'macos',
    }));
    loop.start();
    return () => loop.stop();
  }, [clock, reduced, visible]);

  return <View style={s.row} pointerEvents="none">
    <View style={s.dots} aria-hidden>
      {dots.map((scale, index) => <Animated.View key={index}
        style={[s.dot, { backgroundColor: color, transform: [{ scale: reduced ? .75 : scale }] }]} />)}
    </View>
    <Text numberOfLines={1} style={{ flexShrink: 1, color, fontSize, lineHeight: 18 }}>typing</Text>
  </View>;
});

const s = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  dots: { flexDirection: 'row', gap: 1, marginStart: 2, marginEnd: 3 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
});
