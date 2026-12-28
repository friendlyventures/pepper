import Storage from 'expo-sqlite/kv-store';
import { type ReactNode, useState, useSyncExternalStore } from 'react';
import { I18nManager, Platform, Settings, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, useTapGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { avatarRail as avatars, chatPanes, sidebarPreference, sidebarWidth, type SidebarBounds } from '../chatPanes';
import { useScreen } from './Screen';
import { themedStyles } from './theme';

const key = 'chatSidebarWidth';

// This is a device layout preference. Share it between the list and
// conversation routes, without syncing one display's measurements to another.
const listeners = new Set<() => void>();
let saved: ReturnType<typeof sidebarPreference> | undefined;
function readPreference() {
  if (saved === undefined) {
    try {
      const raw = Platform.OS === 'ios' ? Settings.get(key) : Storage.getItemSync(key);
      saved = sidebarPreference(typeof raw === 'string' ? JSON.parse(raw) : raw);
    } catch { saved = sidebarPreference(null); }
  }
  return saved;
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function remember(next: number, toggle: boolean) {
  const collapsed = next === avatars;
  saved = { collapsed, width: collapsed || toggle ? readPreference().width : next };
  listeners.forEach(listener => listener());
  const value = JSON.stringify(saved);
  if (Platform.OS === 'ios') Settings.set({ [key]: value });
  else void Storage.setItemAsync(key, value).catch(() => {});
}

export function useChatPanes() {
  const tablet = Platform.OS === 'ios' ? Platform.isPad : Platform.OS === 'android';
  return chatPanes(useWindowDimensions(), useScreen(), tablet);
}

type Content = { compact: ReactNode; children: ReactNode };

export function ChatSidebar({ panes, ...content }: Content & { panes: ReturnType<typeof chatPanes> }) {
  const { base, s } = useStyles();
  if (panes && !panes.fixed) return <ResizableSidebar {...content} bounds={panes} />;
  return (
    <View testID="chat-list" style={panes ? [s.sidebar, { width: panes.preferred, marginEnd: panes.gap }] : base.screen}>
      {content.children}
    </View>
  );
}

function ResizableSidebar({ children, compact, bounds }: Content & { bounds: SidebarBounds }) {
  const { base, s } = useStyles();
  const { minimum, maximum } = bounds;
  const preference = useSyncExternalStore(subscribe, readPreference);
  const expanded = sidebarWidth(bounds, preference.width);
  const width = preference.collapsed ? avatars : expanded;
  const [showAvatars, setShowAvatars] = useState(width === avatars);
  const size = useSharedValue(width);
  const origin = useSharedValue(0);
  const small = useSharedValue(width === avatars);
  const dragging = useSharedValue(false);
  const direction = I18nManager.isRTL ? -1 : 1;

  useAnimatedReaction(() => width, (next, previous) => {
    if (previous !== null && next !== previous && !dragging.value) {
      small.value = next === avatars;
      size.value = withTiming(next, { duration: 145 });
    }
  });

  function resize(next: number, toggle = false) {
    'worklet';
    small.value = next === avatars;
    size.value = withTiming(next, { duration: 145 });
    scheduleOnRN(remember, next, toggle);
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
      if (e.canceled) {
        small.value = width === avatars;
        size.value = withTiming(width, { duration: 145 });
      } else resize(small.value ? avatars : Math.max(minimum, Math.round(size.value)));
    },
  });
  const tap = useTapGesture({
    maxDistance: 6,
    onActivate: () => {
      'worklet';
      resize(small.value ? expanded : avatars, true);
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
            if (actionName === 'increment') resize(showAvatars ? expanded : Math.min(width + 24, maximum), showAvatars);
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
