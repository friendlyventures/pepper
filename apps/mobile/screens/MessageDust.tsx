import { requireNativeModule, requireNativeView } from 'expo';
import { createContext, type Ref, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { galleryKey } from '../mediaGallery';
import type { Message } from '../model';
import type { AlbumRow } from '../albums';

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
export const MessageDust = createContext<Prepare | null>(null);

export function useDeletionEffects(thread: readonly AlbumRow[], active: boolean) {
  const overlay = useRef<Dust>(null);
  const [gap, setGap] = useState<{ anchor: string; height: number }>();

  // Keep the snapshot outside the virtualized row that disappears on
  // success. Blur, background and navigation discard the entire overlay.
  const prepare = useCallback<Prepare>(async (item, tag) => {
    const view = overlay.current;
    if (!view || !tag) return;
    const height = await view.capture(tag).catch(() => 0);
    if (!height) return;
    const index = thread.findIndex(row => galleryKey(row) === galleryKey(item));
    // Deleting a photo leaves the rest of its stack in the same slot.
    const older = index >= 0 && !thread[index].album && thread[index + 1];
    return success => {
      if (overlay.current !== view) return;
      if (success && older) setGap({ anchor: galleryKey(older), height });
      void view.finish(success).catch(() => {});
    };
  }, [thread]);

  useEffect(() => {
    if (!gap) return;
    const timeout = setTimeout(() => setGap(undefined), 500);
    return () => clearTimeout(timeout);
  }, [gap]);

  return {
    prepare,
    gap,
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
    space.set(withTiming(0, { duration: 450, easing: Easing.out(Easing.quad) }));
  }, [space]);
  const style = useAnimatedStyle(() => ({ height: space.value }));
  return <Animated.View style={style} />;
}
