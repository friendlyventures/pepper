import { requireNativeModule, requireNativeView } from 'expo';
import { createContext, type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { removedSpaces, type ClosingSpace } from '../deletionMotion';
import { dateChip } from '../transcriptDates';
import type { Message } from '../model';
import { albumKey, type AlbumRow } from '../albums';

type Dust = {
  capture(tag: number): Promise<number>;
  finish(success: boolean): Promise<void>;
};

// Older binaries still accept JS updates and delete without the effect.
const Overlay = (Platform.OS === 'ios' || Platform.OS === 'android')
  && requireNativeModule<{ hasMessageDust?: boolean }>('PepperActions').hasMessageDust
  ? requireNativeView<ViewProps & { ref: Ref<Dust> }>('PepperActions', 'MessageDustView')
  : null;

type Prepare = (item: Message, tag?: number | null) => Promise<((success: boolean) => void) | undefined>;
export const DeletingClip = createContext(false);
export const MessageDust = createContext<Prepare | null>(null);

export function useDeletionEffects(thread: readonly AlbumRow[], active: boolean, hasNewer: boolean,
  starts: boolean[], heights: ReadonlyMap<string, number>, receipt: string | undefined, receiptHeight: number) {
  const overlay = useRef<Dust>(null);
  const capture = useRef(0);
  const keys = useMemo(() => thread.map(albumKey), [thread]);
  const page = useMemo(() => ({ keys, starts, receipt, hasNewer }), [keys, starts, receipt, hasNewer]);
  const [previous, remember] = useState(page);
  const [gaps, setGaps] = useState<Map<string, ClosingSpace[]>>();
  // Install the measured spaces in the same commit as the removal. Waiting
  // for a network promise or layout effect can paint the final position first.
  if (previous !== page) {
    remember(page);
    if (active) {
      const holes = removedSpaces(previous, page, heights, dateChip.slot, receiptHeight);
      if (holes.size) {
        const next = new Map(gaps);
        for (const [key, height] of holes) {
          const current = gaps?.get(key) ?? [];
          next.set(key, [...current, { height, key: current.length }]);
        }
        setGaps(next);
      }
    }
  }
  if (!active && gaps) setGaps(undefined);
  useEffect(() => {
    if (!gaps) return;
    const timeout = setTimeout(() => setGaps(undefined), 500);
    return () => clearTimeout(timeout);
  }, [gaps]);

  // Keep the snapshot outside the virtualized row that disappears on
  // success. Blur, background and navigation discard the entire overlay.
  const prepare = useCallback<Prepare>(async (_, tag) => {
    const view = overlay.current;
    if (!view || !tag) return;
    const token = ++capture.current;
    const height = await view.capture(tag).catch(() => 0);
    if (!height) return;
    return success => {
      if (overlay.current === view && token === capture.current) void view.finish(success).catch(() => {});
    };
  }, []);

  return {
    prepare,
    gaps,
    // Android ExpoView is a LinearLayout. Put pointerEvents on an actual
    // RN host View so inline links and code still receive touch targets.
    overlay: active && Overlay && (
      <View pointerEvents="none" collapsable={false} style={StyleSheet.absoluteFill}>
        <Overlay ref={overlay} style={StyleSheet.absoluteFill} />
      </View>
    ),
  };
}

// In the inverted list, only the rows older than the deleted message
// need to settle. Never schedule a global layout animation for this.
export function ClosingGap({ height }: { height: number }) {
  const space = useSharedValue(height);
  useLayoutEffect(() => {
    space.set(withTiming(0, { duration: 350, easing: Easing.bezierFn(0.37, 0.69, 0.205, 1) }));
  }, [space]);
  const style = useAnimatedStyle(() => ({ height: space.value }));
  return <Animated.View style={style} />;
}
