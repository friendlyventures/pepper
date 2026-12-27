import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, NativeModules, StyleSheet, View } from 'react-native';

import { s, useColors } from './ui';

type Route = { id: string; depth: number };
type Stack<T> = {
  route: T;
  shell: string;
  width: number;
  slide?: { from: T; progress: Animated.Value; pop: boolean };
};

// A pane is always laid out at its final size. Only move the layers after
// layout, so the transcript never rewraps during navigation.
export function PaneStack<T extends Route>({ route, retained = [], shell, railWidth, overlayWidth, children, reduce }: {
  route: T; retained?: T[]; shell: string; railWidth: number; overlayWidth?: number;
  reduce: boolean;
  children: (pane: T, active: boolean, width: number, transitioning: boolean) => React.ReactNode;
}) {
  const c = useColors();
  // Only a newly mounted pane and its slide need the measured width. Live
  // panes already receive native layout and measure their own content.
  const measuredWidth = useRef(0);
  const [{ route: previous, slide, shell: oldShell, width }, setStack] = useState<Stack<T>>({ route, shell, width: 0 });

  // Back dismisses the drawer across the whole window, including the root list.
  const canGoBack = route.depth > 0;
  const syncBack = useCallback(() => {
    const backWidth = overlayWidth ?? (canGoBack ? measuredWidth.current - railWidth : 0);
    NativeModules.MacWindow.setBackGestureEnabled(backWidth > 0, Math.max(backWidth, 0), shell === 'split');
  }, [canGoBack, overlayWidth, railWidth, shell]);
  useLayoutEffect(syncBack, [syncBack]);
  useLayoutEffect(() => () => NativeModules.MacWindow.setBackGestureEnabled(false, 0, false), []);

  // Mount both layers at the correct offsets in the first render. Reuse the
  // in-flight progress if Back reverses a push before it has settled.
  if (shell !== oldShell || previous.id !== route.id || (reduce && slide)) {
    const pop = route.depth < previous.depth;
    const reverse = slide && slide.from.id === route.id && slide.pop !== pop;
    const nextWidth = measuredWidth.current;
    setStack({
      route, shell, width: nextWidth,
      slide: reduce || shell !== oldShell || !nextWidth ? undefined : {
        from: previous, pop, progress: reverse ? slide.progress : new Animated.Value(pop ? 1 : 0),
      },
    });
  }

  const short = !!slide && (shell === 'split' || slide.from.depth === route.depth);
  useLayoutEffect(() => {
    if (!slide) return;
    // RN macOS 0.83's native driver can stall on the first frame and never
    // call completion, leaving the departing chat covering the list.
    const animation = Animated.timing(slide.progress, {
      toValue: slide.pop ? 0 : 1, duration: short ? 155 : 240,
      easing: short ? Easing.bezier(0.16, 0.8, 0.28, 1) : Easing.out(Easing.circle), useNativeDriver: false,
    });
    const start = () => animation.start(({ finished }) => {
      if (finished) setStack(state => state.slide === slide ? { ...state, slide: undefined } : state);
    });
    if (short) {
      start();
      return () => animation.stop();
    }
    // Let the newly mounted pane finish layout before starting its clock.
    const frame = requestAnimationFrame(start);
    return () => {
      cancelAnimationFrame(frame);
      animation.stop();
    };
  }, [slide, short]);

  // Keep the animation graph intact through mailbox and focus updates.
  const progress = slide?.progress;
  const motion = useMemo(() => {
    if (!progress) return;
    const interpolate = (start: number, end: number) =>
      progress.interpolate({ inputRange: [0, 1], outputRange: [start, end] });
    return {
      front: { transform: [{ translateX: interpolate(short ? 12 : width, 0) }], opacity: short ? progress : 1 },
      back: { transform: [{ translateX: interpolate(0, short ? -5 : -100) }] },
      shade: { backgroundColor: 'black', opacity: interpolate(0, 60 / 255) },
    };
  }, [progress, short, width]);
  const panes = !slide ? [route] : slide.pop ? [route, slide.from] : [slide.from, route];
  // Keep the chat's native scroll position and editor alive while browsing
  // its profile. Reuse the same keyed pane when the back animation starts.
  const hidden = retained.filter(page => !panes.some(pane => pane.id === page.id));
  return <View style={[s.fill, { overflow: 'hidden' }]}
    onLayout={event => {
      const next = event.nativeEvent.layout.width;
      if (next === measuredWidth.current) return;
      measuredWidth.current = next;
      if (canGoBack && overlayWidth == null) syncBack();
    }}>
    {[...hidden, ...panes].map((pane, index) => {
      const active = pane === route;
      const covered = index < hidden.length;
      const front = index === hidden.length + 1;
      return <Animated.View key={pane.id} pointerEvents={active ? 'auto' : 'none'} accessibilityElementsHidden={!active}
        style={[StyleSheet.absoluteFill, { backgroundColor: c.background, flexDirection: 'row' },
          covered ? { opacity: 0 } : front ? motion?.front : motion?.back]}>
        {/* Focus and hit testing follow navigation immediately. Defer expensive
            media work until the actual slide completes, including reversals. */}
        {children(pane, active, width, !!slide && !covered)}
        {slide && !short && !covered && !front && <Animated.View pointerEvents="none"
          style={[StyleSheet.absoluteFill, motion?.shade]} />}
        {slide && !short && front && <View pointerEvents="none" style={styles.edge} />}
      </Animated.View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', top: 0, bottom: 0, left: 0, width: 1, backgroundColor: '#00000024',
    shadowColor: 'black', shadowOpacity: 0.35, shadowRadius: 7, shadowOffset: { width: -2, height: 0 } },
});
