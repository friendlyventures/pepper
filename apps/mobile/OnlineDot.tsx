import React, { memo, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Platform } from 'react-native';

type Props = {
  online: boolean;
  size: number;
  colors: { online: string };
  background: string;
  reduceMotion: boolean;
  rail?: boolean;
};

// Match the portrait's bottom-right edge. The desktop rail reserves that
// corner for the unread count, so it uses the opposite edge.
export const OnlineDot = memo(function OnlineDot({ online, size, colors, background, reduceMotion, rail }: Props) {
  const [scale] = useState(() => new Animated.Value(online ? 1 : 0));
  const previous = useRef(online);
  useEffect(() => {
    const changed = previous.current !== online;
    previous.current = online;
    if (reduceMotion) return scale.setValue(online ? 1 : 0);
    if (!changed) return;
    const change = Animated.timing(scale, {
      toValue: online ? 1 : 0, duration: 160, easing: Easing.linear,
      isInteraction: false, useNativeDriver: Platform.OS === 'ios' || Platform.OS === 'android',
    });
    change.start();
    return () => change.stop();
  }, [online, reduceMotion, scale]);
  const diameter = Math.min(12, Math.round(size * 0.174)) + 4;
  const inset = Math.round(size * 0.11 - diameter / 2);
  return <Animated.View pointerEvents="none" style={{
    position: 'absolute', bottom: Math.round(size * 0.15 - diameter / 2),
    ...(rail ? { left: inset } : { right: inset }),
    width: diameter, height: diameter, borderRadius: diameter / 2,
    backgroundColor: colors.online, borderColor: background, borderWidth: 2,
    transform: [{ scale }],
  }} />;
});
