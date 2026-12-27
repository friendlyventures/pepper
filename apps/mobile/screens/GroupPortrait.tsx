import { createContext, useCallback, useContext, useMemo } from 'react';
import { type FlatListProps, type LayoutChangeEvent, Pressable, StyleSheet, View } from 'react-native';
import Animated, { type SharedValue, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue } from 'react-native-reanimated';

import type { AlbumRow } from '../albums';
import type { groupRun } from '../groups';
import { type PortraitBounds as Bounds, portraitPlacement } from '../portraitMotion';
import { Avatar } from './ui';

export const portraitSize = 28;
export const PortraitLimit = createContext<SharedValue<number> | null>(null);
type Cell = {
  frame: SharedValue<Bounds | null>;
  bubble: SharedValue<Bounds | null>;
  onBubbleLayout: (event: LayoutChangeEvent) => void;
};
export const GroupGeometry = createContext<Cell | null>(null);

// FlatList already measures each cell in content coordinates. Keep the
// bubble's own bounds separate to exclude day labels, receipts and gaps.
export const GroupCell: NonNullable<FlatListProps<AlbumRow>['CellRendererComponent']> =
  function GroupCell({ children, onFocusCapture, onLayout, style }) {
    const frame = useSharedValue<Bounds | null>(null);
    const bubble = useSharedValue<Bounds | null>(null);
    const onBubbleLayout = useCallback((event: LayoutChangeEvent) => {
      const { y, height } = event.nativeEvent.layout;
      bubble.set({ y, height });
    }, [bubble]);
    const cell = useMemo(() => ({ frame, bubble, onBubbleLayout }), [frame, bubble, onBubbleLayout]);
    return <View style={style} {...{ onFocusCapture }} onLayout={event => {
      const { y, height } = event.nativeEvent.layout;
      frame.set({ y, height });
      onLayout?.(event);
    }}>
      <GroupGeometry.Provider value={cell}>{children}</GroupGeometry.Provider>
    </View>;
  };

export function GroupPortrait({ cell: { frame, bubble }, open, run: { first, last, author, canOpenProfile } }: {
  open?: (id: string) => void; cell: Cell; run: NonNullable<ReturnType<typeof groupRun>>;
}) {
  const limit = useContext(PortraitLimit)!;
  const reduceMotion = useReducedMotion();
  const pose = useDerivedValue(() => {
    const bounds = frame.value, row = bubble.value;
    // A freshly mounted run end can already be behind the composer.
    if (!bounds || !row) return null;
    return portraitPlacement(limit.value, bounds, row, first, last, portraitSize, reduceMotion);
  });
  const enabled = !!open && canOpenProfile;
  const placement = useAnimatedStyle(() => ({
    pointerEvents: enabled && pose.value ? 'box-none' as const : 'none' as const,
    transform: [{ translateY: pose.value?.translateY ?? 0 }, { scale: pose.value?.scale ?? 1 }],
  }));
  const image = useAnimatedStyle(() => ({ opacity: pose.value?.opacity ?? 0 }));
  const show = () => open?.(author.id);
  return <Animated.View style={[style.portrait, placement]}>
    {/* The overlap receives touches but the visible owner alone exposes a button. */}
    {enabled && !last && <Pressable accessible={false} focusable={false} importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill} onPress={show} />}
    <Animated.View style={image}>
      <Pressable disabled={!enabled} accessible={enabled} accessibilityRole="button" accessibilityLabel={'Open profile for ' + author.name}
        hitSlop={5} onPress={show} style={({ pressed }) => pressed && { opacity: 0.7 }}>
        <Avatar person={author} size={portraitSize} />
      </Pressable>
    </Animated.View>
  </Animated.View>;
}

const style = StyleSheet.create({ portrait: { position: 'absolute', bottom: 0, left: 0 } });
