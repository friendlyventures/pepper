import { createContext, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture, type PanGestureActiveEvent } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { lightHaptic } from './haptics';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';

const distance = 52;

// A nested album owns horizontal drags over its photos, but leaves the
// caption and surrounding space available for the usual swipe to reply.
export const ReplyPan = createContext<ReturnType<typeof usePanGesture> | undefined>(undefined);

export function SwipeReply({ outgoing, reply, children, selecting }: {
  outgoing: boolean; reply?: () => void; children: ReactNode; selecting?: boolean;
}) {
  const { s, color } = useStyles();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const start = useSharedValue(0);
  const threshold = useSharedValue(distance);
  const crossed = useSharedValue(false);
  const pull = useSharedValue(0);

  // Absolute coordinates include the first few points before the pan activates.
  function track({ absoluteX }: PanGestureActiveEvent) {
    'worklet';
    const dx = Math.max(0, absoluteX - start.value);
    const extra = Math.max(0, dx - threshold.value);
    pull.value = Math.min(dx, threshold.value) + 18 * (1 - Math.exp(-extra / 36));
    if (dx >= threshold.value && !crossed.value) {
      crossed.value = true;
      scheduleOnRN(lightHaptic);
    }
  }

  const pan = usePanGesture({
    enabled: !!reply && !selecting,
    maxPointers: 1,
    // Mirror the timestamp pan. Reserve the screen edge for navigation.
    activeOffsetX: 8,
    failOffsetX: -8,
    failOffsetY: [-7, 7],
    hitSlop: { left: outgoing ? 0 : -10 },
    onBegin: ({ absoluteX }) => {
      'worklet';
      start.value = absoluteX;
      threshold.value = Math.min(distance, Math.max(20, width - absoluteX - 6));
      crossed.value = false;
    },
    onActivate: track,
    onUpdate: track,
    onDeactivate: event => {
      'worklet';
      if (reply && !event.canceled && event.absoluteX - start.value >= threshold.value) scheduleOnRN(reply);
    },
    onFinalize: () => {
      'worklet';
      if (pull.value) pull.value = withSpring(0, { mass: 1, stiffness: 380, damping: 29 });
    },
  });

  // The right edge clips sent bubbles. Keep even a one-letter reply in view
  // while using the same finger travel for both directions of conversation.
  const shift = useAnimatedStyle(() => ({
    transform: [{ translateX: outgoing ? pull.value * 0.45 : pull.value }],
  }));
  const arrow = useAnimatedStyle(() => {
    const progress = Math.max(0, Math.min(1, pull.value / threshold.value));
    return {
      opacity: progress,
      transform: [{ scale: reduced ? 1 : 0.55 + progress * 0.45 }],
    };
  });
  const align = outgoing ? s.end : s.start;
  return (
    <GestureDetector gesture={pan}>
      <View pointerEvents={selecting ? 'box-none' : 'auto'} collapsable={false} style={[align, outgoing && !!reply && s.reach]}>
        <Animated.View pointerEvents={selecting ? 'box-none' : 'auto'} style={[align, shift]}>
          <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={[s.arrow, arrow]}>
            <SymbolView name="arrowshape.turn.up.left.fill" tintColor={color.primary} size={16} />
          </Animated.View>
          <ReplyPan.Provider value={pan}>{children}</ReplyPan.Provider>
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  start: { alignSelf: 'flex-start' },
  end: { alignSelf: 'flex-end' },
  // Short outgoing bubbles leave room for a thumb just to their left.
  reach: { minWidth: 104 },
  arrow: {
    ...base.center, position: 'absolute', left: -40, top: '50%', marginTop: -15,
    width: 30, height: 30, borderRadius: 15, backgroundColor: color.selection,
  },
}));
