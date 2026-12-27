import React, { memo, useEffect, useState } from 'react';
import { Animated, Easing, I18nManager, Platform, StyleSheet, View } from 'react-native';
import type { Person } from './model';
import { AnimationVisible } from './animationVisibility';
import { useTypingHeads } from './useTypingHeads';

export const typingBubbleHeight = 35;
const leadIn = 110; // Let the transcript start making room before the bubble appears.
const mobile = Platform.OS === 'ios' || Platform.OS === 'android';
const timing = { easing: Easing.linear, isInteraction: false, useNativeDriver: mobile };

type Props = {
  color: string;
  dotColor: string;
  label: string;
  reduceMotion: boolean;
};

function createMotion() {
  // Both clocks use milliseconds. Two dot cycles fit one gentle expansion.
  const entrance = new Animated.Value(-leadIn);
  const clock = new Animated.Value(0);
  const phase = Animated.modulo(Animated.add(clock, 2000 - leadIn), 2000);
  const translateY = entrance.interpolate({
    inputRange: [0, 50, 100, 133, 200, 270, 330],
    outputRange: [18, 3, -4, -5.5, -3, -0.7, 0],
    extrapolateLeft: 'clamp',
  });
  const grow = entrance.interpolate({
    inputRange: [0, 50, 100, 150, 200, 250, 330],
    outputRange: [0, 0.61, 0.82, 0.94, 0.99, 1, 1],
    extrapolateLeft: 'clamp',
  });
  const breathe = phase.interpolate({
    inputRange: [0, 125, 375, 625, 875, 1125, 1375, 1625, 1875, 2000],
    outputRange: [1.001, 1, 1.004, 1.015, 1.026, 1.03, 1.026, 1.015, 1.004, 1.001],
  });
  const dots = [340, 590, 840].map(peak =>
    Animated.modulo(Animated.add(phase, 1000 - peak), 1000).interpolate({
      inputRange: [0, 60, 130, 200, 260, 330, 400, 460, 580, 660, 730, 800, 860, 930, 1000],
      outputRange: [0.61, 0.60, 0.55, 0.45, 0.37, 0.32, 0.30, 0.29, 0.29, 0.31, 0.35, 0.41, 0.52, 0.59, 0.61],
    }));
  return { entrance, clock, dots, transform: [{ translateY }, { scale: Animated.multiply(grow, breathe) }] };
}

function useTypingMotion(reduceMotion: boolean, animateEntrance: boolean) {
  const [motion] = useState(createMotion);
  const visible = React.useContext(AnimationVisible);
  useEffect(() => {
    if (reduceMotion || !visible) return;
    const enter = Animated.timing(motion.entrance, { ...timing, duration: leadIn + 330, toValue: 330 });
    const pulse = Animated.loop(Animated.timing(motion.clock, { ...timing, duration: 2000, toValue: 2000 }));
    if (animateEntrance) enter.start();
    pulse.start();
    return () => {
      if (animateEntrance) enter.stop();
      pulse.stop();
    };
  }, [motion, reduceMotion, animateEntrance, visible]);
  return motion;
}

// Share the transcript's pulse without moving the pin beyond its tile.
export const PinnedTypingDots = memo(function PinnedTypingDots({ dotColor, reduceMotion, size }:
  Pick<Props, 'dotColor' | 'reduceMotion'> & { size: number }) {
  const { dots } = useTypingMotion(reduceMotion, false);
  return <>{dots.map((opacity, index) => (
    <Animated.View key={index} style={{ width: size, height: size, borderRadius: size / 2,
      backgroundColor: dotColor, opacity: reduceMotion ? 0.55 : opacity }} />
  ))}</>;
});

export const TypingBubble = memo(function TypingBubble({ color, dotColor, label, reduceMotion }: Props) {
  const motion = useTypingMotion(reduceMotion, true);
  return (
    <Animated.View testID="typing-bubble" pointerEvents="none" accessible accessibilityRole="text"
      accessibilityLabel={label} style={[styles.bubble, { backgroundColor: color },
        !reduceMotion && { transform: motion.transform }]}>
      {motion.dots.map((opacity, index) => (
        <Animated.View key={index} style={[styles.dot, { backgroundColor: dotColor, opacity: reduceMotion ? 0.55 : opacity }]} />
      ))}
    </Animated.View>
  );
});

type PortraitProps = {
  background: string;
  avatar: (person: Person, size: number) => React.ReactNode;
  reduceMotion: boolean;
};

function TypingPortrait({ head, leaving, avatar, background, reduceMotion }: PortraitProps & {
  head: ReturnType<typeof useTypingHeads>['heads'][number]; leaving: boolean;
}) {
  const { person, y, size } = head;
  const x = I18nManager.isRTL ? -head.x : head.x;
  const [motion] = useState(() => ({
    x: new Animated.Value(x), y: new Animated.Value(y),
    scale: new Animated.Value(reduceMotion ? 1 : 0.45), opacity: new Animated.Value(0),
  }));
  useEffect(() => {
    if (reduceMotion) {
      motion.x.setValue(x);
      motion.y.setValue(y);
      motion.scale.setValue(size / 28);
      motion.opacity.setValue(leaving ? 0 : 1);
      return;
    }
    const spring = { useNativeDriver: mobile, isInteraction: false, mass: 2, stiffness: 350, damping: 40 };
    const move = Animated.parallel([
      Animated.spring(motion.x, { ...spring, toValue: x }),
      Animated.spring(motion.y, { ...spring, toValue: y }),
      Animated.spring(motion.scale, { ...spring, toValue: leaving ? 0.45 : size / 28 }),
      Animated.timing(motion.opacity, { ...timing, duration: 165, toValue: leaving ? 0 : 1 }),
    ]);
    move.start();
    return () => move.stop();
  }, [motion, x, y, size, leaving, reduceMotion]);
  return <Animated.View style={[styles.portrait, { backgroundColor: background,
    opacity: reduceMotion ? (leaving ? 0 : 1) : motion.opacity,
    transform: [{ translateX: reduceMotion ? x : motion.x }, { translateY: reduceMotion ? y : motion.y },
      { scale: reduceMotion ? size / 28 : motion.scale }] }]}>
    {avatar(person, 28)}
  </Animated.View>;
}

export function TypingIndicator({ peer, accountId, ids, avatar, background, ...props }:
  Omit<Props, 'label'> & PortraitProps & { peer: Person; accountId: string; ids?: readonly string[] }) {
  const { heads, departing, label } = useTypingHeads(peer, accountId, ids);
  return <View pointerEvents="none" style={styles.row}>
    {peer.group && <View style={styles.people} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {[...heads, ...departing].map((head, i) => <TypingPortrait key={head.person.id} head={head}
        leaving={i >= heads.length} avatar={avatar} background={background} reduceMotion={props.reduceMotion} />)}
    </View>}
    <TypingBubble {...props} label={label} />
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  people: { width: 34, height: typingBubbleHeight },
  portrait: { position: 'absolute', top: -16, start: -16, width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center' },
  bubble: {
    width: 57, height: typingBubbleHeight, alignSelf: 'flex-start', flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: 4,
    borderRadius: mobile ? 18 : 15, borderBottomLeftRadius: mobile ? 6 : 5,
  },
  dot: { width: 8.5, height: 8.5, borderRadius: 4.25 },
});
