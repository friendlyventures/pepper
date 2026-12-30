import { createContext, type ReactNode, useCallback, useContext, useLayoutEffect, useRef } from 'react';
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { clamp, Easing, type SharedValue, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useScreen } from './Screen';
import { cameraControl, themedStyles } from './theme';

type Progress = SharedValue<number>;
const Stage = createContext<Progress | null>(null);
const Status = createContext<((light: boolean) => void) | undefined>(undefined);

export function usePhoneSheet() {
  const { width, height } = useWindowDimensions();
  const { fold } = useScreen();
  return !fold && Math.min(width, height) < 600 && !(Platform.OS === 'ios' && Platform.isPad);
}

// Keep the navigator mounted. The keyboard overlay and Android dialog
// have their own windows, so only the presenting screen moves back.
export function SheetHost({ children, status }: { children: ReactNode; status: (light: boolean) => void }) {
  const progress = useSharedValue(0);
  return <Status.Provider value={status}>
    <Stage.Provider value={progress}>
      <SheetBackground progress={progress}>{children}</SheetBackground>
    </Stage.Provider>
  </Status.Provider>;
}

export function SheetBackground({ progress, children }: { progress: Progress; children: ReactNode }) {
  const { paddingTop } = useScreen();
  const { s } = useStyles();
  const reduced = useReducedMotion();
  const style = useAnimatedStyle(() => {
    const p = reduced ? 0 : progress.get();
    return {
      borderRadius: 44 * p,
      overflow: p > 0 ? 'hidden' : 'visible',
      transform: [{ translateY: Math.max(14, paddingTop) * p }, { scale: 1 - p * 0.055 }],
    };
  });
  return <View style={s.stage}>
    <Animated.View style={[styles.screen, style]}>{children}</Animated.View>
  </View>;
}

// Calls history already occupies its own window. Move that list, rather
// than the obscured chat, while choosing how to call someone back.
export function useSheetMotion(open: boolean, close: () => void, local = false) {
  const host = useContext(Stage);
  const status = useContext(Status);
  const own = useSharedValue(0);
  const progress = local || !host ? own : host;
  const reduced = useReducedMotion();
  const closing = useSharedValue(false);
  const current = useRef(close);
  useLayoutEffect(() => { current.current = close; }, [close]);
  const finish = useCallback(() => current.current(), []);
  useLayoutEffect(() => {
    if (!open) return;
    closing.set(false);
    if (!reduced && Platform.OS === 'ios') status?.(true);
    progress.set(withTiming(1, { duration: reduced ? 0 : 340, easing: Easing.bezier(0.22, 0.8, 0.22, 1) }));
    return () => {
      progress.set(0);
      if (!reduced && Platform.OS === 'ios') status?.(false);
    };
  }, [open, progress, reduced, status, closing]);
  const dismiss = useCallback(() => {
    'worklet';
    if (closing.get()) return;
    closing.set(true);
    progress.set(withTiming(0, { duration: reduced ? 0 : 235, easing: Easing.out(Easing.cubic) }, done => {
      if (done) scheduleOnRN(finish);
    }));
  }, [closing, progress, reduced, finish]);
  return { progress, closing, reduced, dismiss };
}

export function AttachedSheet({ motion, children, fullHeight, locked }: {
  motion: ReturnType<typeof useSheetMotion>; children: ReactNode; fullHeight?: boolean; locked?: boolean;
}) {
  const { s } = useStyles();
  const { bottom, paddingTop, paddingLeft, paddingRight } = useScreen();
  const { progress, closing, reduced, dismiss } = motion;
  const height = useSharedValue(0);
  const start = useSharedValue(1);
  const shade = useAnimatedStyle(() => ({ opacity: 0.32 * progress.get() }));
  const slide = useAnimatedStyle(() => ({
    opacity: height.get() ? 1 : 0,
    transform: [{ translateY: reduced ? 0 : (1 - progress.get()) * height.get() }],
  }));
  const drag = usePanGesture({
    enabled: !locked, maxPointers: 1, activeOffsetY: 6, failOffsetX: [-16, 16],
    onActivate: () => {
      'worklet';
      start.set(progress.get());
    },
    onUpdate: event => {
      'worklet';
      if (closing.get() || reduced || !height.get()) return;
      progress.set(clamp(start.get() - event.translationY / height.get(), 0, 1));
    },
    onDeactivate: event => {
      'worklet';
      if (closing.get()) return;
      if (!event.canceled && (event.translationY > height.get() * 0.38 || event.velocityY > 620)) dismiss();
      else progress.set(withTiming(1, { duration: reduced ? 0 : 245, easing: Easing.out(Easing.cubic) }));
    },
  });
  // Maps have their own pan and zoom gestures. Only the top grip can drag a
  // full-height sheet. Its content owns the safe area, including the bottom.
  const surface = <Animated.View onLayout={event => height.set(event.nativeEvent.layout.height)}
    style={[s.surface, fullHeight ? styles.full : { paddingLeft, paddingRight, paddingBottom: Math.max(16, bottom) }, slide]}>
    {fullHeight ? <GestureDetector gesture={drag}>
      <View style={styles.handle}><View style={s.grip} /></View>
    </GestureDetector> : <View style={s.grip} />}
    {children}
  </Animated.View>;
  return <View style={[styles.frame, { paddingTop: paddingTop + 12 }]} accessibilityViewIsModal
    onAccessibilityEscape={locked ? undefined : dismiss}>
    <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" style={StyleSheet.absoluteFill}
      disabled={locked} onPress={dismiss}>
      <Animated.View style={[styles.shade, shade]} />
    </Pressable>
    {fullHeight ? surface : <GestureDetector gesture={drag}>{surface}</GestureDetector>}
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, borderCurve: 'continuous', transformOrigin: 'top' },
  full: { flex: 1, maxWidth: 720, alignSelf: 'center' },
  handle: { height: 24, justifyContent: 'center' },
  frame: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  shade: { ...StyleSheet.absoluteFill, backgroundColor: cameraControl.backdrop },
});

const useStyles = themedStyles(({ color, navigation }) => StyleSheet.create({
  // An Android dialog inherits the icon color when it opens. History
  // already owns one, so keep the status area in the current palette.
  stage: { flex: 1, backgroundColor: Platform.OS === 'android' && !navigation.dark
    ? color.line : cameraControl.backdrop },
  surface: { width: '100%', maxHeight: '100%', backgroundColor: color.background, overflow: 'hidden',
    borderTopLeftRadius: 36, borderTopRightRadius: 36, borderCurve: 'continuous' },
  grip: { width: 38, height: 5, borderRadius: 3, backgroundColor: color.muted, opacity: 0.45,
    marginTop: 9, marginBottom: 7, alignSelf: 'center' },
}));
