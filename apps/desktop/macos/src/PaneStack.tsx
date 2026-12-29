import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NativeModules, requireNativeComponent, StyleSheet, View, type ViewProps } from 'react-native';

import { chatSlideCurve, chatSlideDuration } from '../../shared/chatSlide';
import { s, useColors } from './ui';

const idle = { id: 0 } as const;
type Settled = { nativeEvent: { id: number } };
const PaneSlide = requireNativeComponent<ViewProps & {
  motion: typeof idle | { id: number; front: boolean; pop: boolean; compact: boolean; reverse: boolean;
    travel: number; duration: number; curve: readonly number[] };
  onSettled: (event: Settled) => void;
}>('PepperPaneSlide');

type Route = { id: string; depth: number };
type Stack<T> = {
  route: T;
  shell: string;
  width: number;
  sequence: number;
  slide?: { from: T; pop: boolean; reverse: boolean };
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
  const [{ route: previous, slide, shell: oldShell, width, sequence }, setStack] =
    useState<Stack<T>>({ route, shell, width: 0, sequence: 0 });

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
    const reverse = !!slide && slide.from.id === route.id && slide.pop !== pop;
    const nextWidth = measuredWidth.current;
    setStack({
      route, shell, width: nextWidth, sequence: sequence + 1,
      slide: reduce || shell !== oldShell || !nextWidth ? undefined : {
        from: previous, pop, reverse,
      },
    });
  }

  const short = !!slide && (shell === 'split' || slide.from.depth === route.depth);
  const settle = useCallback((id: number) => {
    setStack(state => state.slide && state.sequence === id ? { ...state, slide: undefined } : state);
  }, []);
  const onSettled = useCallback((event: Settled) => settle(event.nativeEvent.id), [settle]);
  useLayoutEffect(() => {
    if (!slide) return;
    // A window can disappear before Core Animation delivers completion.
    // Never leave a departing pane mounted if that happens.
    const timeout = setTimeout(() => settle(sequence), 1000);
    return () => clearTimeout(timeout);
  }, [sequence, slide, settle]);

  // Keep the native animation intact through mailbox and focus updates.
  const motion = useMemo(() => {
    if (!slide) return;
    const common = {
      id: sequence, pop: slide.pop, compact: short, reverse: slide.reverse,
      duration: short ? 155 : chatSlideDuration,
      curve: short ? [0.16, 0.8, 0.28, 1] : chatSlideCurve,
    };
    return {
      front: { ...common, front: true, travel: short ? 12 : width },
      back: { ...common, front: false, travel: short ? -5 : -100 },
    };
  }, [slide, sequence, short, width]);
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
      return <View key={pane.id} pointerEvents={active ? 'auto' : 'none'} accessibilityElementsHidden={!active}
        style={[StyleSheet.absoluteFill, covered && { opacity: 0 }]}>
        <PaneSlide motion={!motion || covered ? idle : front ? motion.front : motion.back} onSettled={onSettled} style={s.fill}>
          <View style={[s.fill, { backgroundColor: c.background, flexDirection: 'row' }]}>
            {children(pane, active, width, !!slide && !covered)}
            {slide && !short && front && <View pointerEvents="none" style={styles.edge} />}
          </View>
        </PaneSlide>
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  edge: { position: 'absolute', top: 0, bottom: 0, left: 0, width: 1, backgroundColor: '#00000024',
    shadowColor: 'black', shadowOpacity: 0.35, shadowRadius: 7, shadowOffset: { width: -2, height: 0 } },
});
