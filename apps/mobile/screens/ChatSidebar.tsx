import { type ReactNode, useState } from 'react';
import { I18nManager, Platform, Settings, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useScreen } from './Screen';
import { themedStyles } from './theme';

const avatars = 72;
const minimum = 244;
const preferred = 280;
const key = 'chatSidebarWidth';

type Content = { compact: ReactNode; children: ReactNode };

export function ChatSidebar({ width, ...content }: Content & { width: number }) {
  const { base, s } = useStyles();
  const { fold } = useScreen();
  // Leave the outer phone screen and fixed physical divisions alone.
  if (width && Platform.OS === 'ios' && !Platform.isPad && !fold) {
    return <ResizableSidebar {...content} />;
  }
  return (
    <View testID="chat-list" style={width ? [s.sidebar, { width, marginEnd: fold?.gap }] : base.screen}>
      {content.children}
    </View>
  );
}

function ResizableSidebar({ children, compact }: Content) {
  const { base, s } = useStyles();
  const { paddingLeft, paddingRight } = useScreen();
  const maximum = Math.min(340, useWindowDimensions().width - paddingLeft - paddingRight - 320);
  const [saved, setSaved] = useState(() => {
    const value = Settings.get(key);
    return typeof value === 'number' && (value === avatars || value >= minimum) ? value : preferred;
  });
  const width = Math.min(maximum, saved);
  const [showAvatars, setShowAvatars] = useState(saved === avatars);
  const size = useSharedValue(saved);
  const origin = useSharedValue(0);
  const small = useSharedValue(saved === avatars);
  const dragging = useSharedValue(false);
  const direction = I18nManager.isRTL ? -1 : 1;

  function remember(next: number) {
    setSaved(next);
    Settings.set({ [key]: next });
  }

  function resize(next: number) {
    'worklet';
    small.value = next === avatars;
    size.value = withTiming(next, { duration: 145 });
    scheduleOnRN(remember, next);
  }

  const pan = usePanGesture({
    maxPointers: 1, activeOffsetX: [-3, 3], failOffsetY: [-10, 10],
    onBegin: e => {
      'worklet';
      // The divider moves with the column. Measure travel in window coordinates.
      origin.value = Math.min(maximum, size.value) - direction * e.absoluteX;
    },
    onUpdate: e => {
      'worklet';
      dragging.value = true;
      const proposed = origin.value + direction * e.absoluteX;
      // Different thresholds prevent a wavering finger from swapping views repeatedly.
      small.value = proposed < (small.value ? 180 : 154);
      size.value = Math.max(avatars, Math.min(maximum, proposed));
    },
    onDeactivate: e => {
      'worklet';
      dragging.value = false;
      resize(e.canceled ? width : small.value ? avatars : Math.max(minimum, Math.round(size.value)));
    },
  });
  const tap = useTapGesture({
    maxDistance: 6,
    onActivate: () => {
      'worklet';
      resize(small.value ? preferred : avatars);
    },
  });
  const gestures = useCompetingGestures(pan, tap);
  // Keep the avatar column still until the entire header fits. The snap
  // target can change earlier, while the finger is between the two sizes.
  useAnimatedReaction(
    () => size.value < minimum,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setShowAvatars, next);
    },
  );
  const style = useAnimatedStyle(() => ({ width: Math.min(maximum, size.value) }));
  const handle = useAnimatedStyle(() => ({ opacity: dragging.value ? 1 : 0.54 }));
  return (
    <Animated.View style={[s.sidebar, style]} testID="chat-list">
      <View style={[base.screen, s.clip]}>
        {showAvatars ? <View style={[base.screen, s.compact]}>{compact}</View> : children}
      </View>
      <GestureDetector gesture={gestures}>
        <View testID="resize-chats" style={s.divider} accessible accessibilityRole="adjustable"
          accessibilityLabel="Chats width" accessibilityValue={{ text: showAvatars ? 'Avatars' : width + ' points' }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (actionName === 'increment') resize(showAvatars ? minimum : Math.min(width + 24, maximum));
            if (actionName === 'decrement') resize(width <= minimum ? avatars : Math.max(width - 24, minimum));
          }}>
          <Animated.View pointerEvents="none" style={[s.handle, handle]} />
        </View>
      </GestureDetector>
    </Animated.View>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  sidebar: { borderEndWidth: StyleSheet.hairlineWidth, borderEndColor: color.line, backgroundColor: color.background, zIndex: 1 },
  clip: { overflow: 'hidden' },
  compact: { width: avatars },
  divider: { position: 'absolute', end: -15, top: 60, bottom: 62, width: 30, justifyContent: 'center', alignItems: 'center' },
  handle: { width: 4, height: 44, borderRadius: 2, backgroundColor: color.muted },
}));
