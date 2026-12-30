import { type ReactNode, type Ref, useImperativeHandle, useLayoutEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, useCompetingGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, clamp, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { colorsById } from '../appearance';
import { waitingForPicture, type VisualState } from '../calling';
import type { Corner } from '../callPreview';
import { CameraPreview } from './CameraPreview';
import { CallVideo } from './CallVideo';

type Pose = { scale: number; x: number; y: number };
const fit = { scale: 1, x: 0, y: 0 };

// The native view fits the screen inside its bounds. Only the pixels that
// overflow the viewport can pan, never the letterbox around them.
function bound(offset: number, extent: number, viewport: number) {
  'worklet';
  const limit = Math.max(0, (extent - viewport) / 2);
  return clamp(offset, -limit, limit);
}

type Props = {
  id: string;
  name: string;
  visual: VisualState;
  rail: boolean;
  fitScreen: Ref<() => boolean>;
  children: ReactNode;
};

export function SharedCallScreen({ id, name, visual, children, rail, fitScreen }: Props) {
  const [corner, setCorner] = useState<Corner>('bottomRight');
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const { remoteWidth = 0, remoteHeight = 0 } = visual;
  const ratio = remoteWidth && remoteHeight ? remoteWidth / remoteHeight : 0;
  const enabled = ratio > 0 && width > 0 && height > 0;
  const w = enabled ? Math.min(width, height * ratio) : width;
  const h = enabled ? Math.min(height, width / ratio) : height;
  const pose = useSharedValue(fit);
  const anchor = useSharedValue<Pose | null>(null);
  const drag = useSharedValue<Pose | null>(null);
  const [zoom, setZoom] = useState(1);
  // Update accessibility and the Fit button once per gesture, never per frame.
  const settled = useSharedValue(1);
  useAnimatedReaction(() => settled.get(), value => scheduleOnRN(setZoom, value));

  // Keep the decoder mounted through rotation and quality changes. A new
  // aspect or viewport invalidates any in-flight drag and its old limits.
  useLayoutEffect(() => {
    anchor.set(null);
    drag.set(null);
    pose.set(fit);
    settled.set(1);
  }, [anchor, drag, pose, settled, width, height, ratio]);

  function move(scale: number, x: number, y: number) {
    'worklet';
    return { scale, x: bound(x, w * scale, width), y: bound(y, h * scale, height) };
  }
  function change(target: number, x: number, y: number) {
    'worklet';
    anchor.set(null);
    drag.set(null);
    const current = pose.get();
    const scale = clamp(target, 1, 5);
    const factor = scale / current.scale;
    pose.set(withTiming(move(scale, x + (current.x - x) * factor, y + (current.y - y) * factor), { duration: 160 }));
    settled.set(scale);
  }
  useImperativeHandle(fitScreen, () => () => {
    if (!enabled || zoom <= 1) return false;
    change(1, 0, 0);
    return true;
  });
  const horizontal = w * zoom > width;
  const vertical = h * zoom > height;
  function panBy(dx: number, dy: number) {
    const { scale, x, y } = pose.get();
    pose.set(withTiming(move(scale, x + dx, y + dy), { duration: 160 }));
  }
  const pinch = usePinchGesture({
    enabled,
    onActivate: e => {
      'worklet';
      cancelAnimation(pose);
      drag.set(null);
      const { x, y, scale } = pose.get();
      anchor.set({ scale, x: (e.focalX - width / 2 - x) / scale, y: (e.focalY - height / 2 - y) / scale });
    },
    onUpdate: e => {
      'worklet';
      const start = anchor.get();
      // Android may report the remaining finger as the last focal point.
      if (!start || e.numberOfPointers < 2) return;
      const scale = clamp(start.scale * e.scale, 1, 5);
      pose.set(move(scale, e.focalX - width / 2 - start.x * scale, e.focalY - height / 2 - start.y * scale));
    },
    onFinalize: () => {
      'worklet';
      if (anchor.get()) settled.set(pose.get().scale);
      anchor.set(null);
    },
  });
  const pan = usePanGesture({
    enabled, minDistance: 5, maxPointers: 1,
    onActivate: () => {
      'worklet';
      if (anchor.get() || pose.get().scale <= 1) return;
      cancelAnimation(pose);
      drag.set(pose.get());
    },
    onUpdate: e => {
      'worklet';
      const start = drag.get();
      if (!start || e.numberOfPointers !== 1) return;
      pose.set(move(start.scale, start.x + e.translationX, start.y + e.translationY));
    },
    onFinalize: () => {
      'worklet';
      if (drag.get()) settled.set(pose.get().scale);
      drag.set(null);
    },
  });
  const doubleTap = useTapGesture({
    enabled, numberOfTaps: 2, maxDelay: 200, maxDistance: 10,
    onActivate: e => {
      'worklet';
      change(pose.get().scale > 1 ? 1 : 2.5, e.x - width / 2, e.y - height / 2);
    },
  });
  const gestures = useCompetingGestures(useSimultaneousGestures(pinch, pan), doubleTap);
  const transform = useAnimatedStyle(() => {
    const { scale, x, y } = pose.get();
    return { transform: [
      { translateX: bound(x, w * scale, width) }, { translateY: bound(y, h * scale, height) }, { scale },
    ] };
  });
  if (!CallVideo) return null;
  return <>
    <View style={s.viewport}>
    <GestureDetector gesture={gestures}>
      <View style={s.viewport} testID="shared-call-screen" accessible accessibilityLabel={name + '’s shared screen'}
        onLayout={({ nativeEvent: { layout } }) => setSize({ width: layout.width, height: layout.height })}
        accessibilityRole={enabled ? 'adjustable' : 'image'}
        accessibilityValue={enabled ? { text: Math.round(zoom * 100) + '%' } : undefined}
        accessibilityActions={enabled ? [
          { name: 'increment' }, { name: 'decrement' }, { name: 'fit', label: 'Fit shared screen' },
          ...(horizontal ? [{ name: 'left', label: 'Pan left' }, { name: 'right', label: 'Pan right' }] : []),
          ...(vertical ? [{ name: 'up', label: 'Pan up' }, { name: 'down', label: 'Pan down' }] : []),
        ] : []}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (!enabled) return;
          if (actionName === 'increment') change(zoom + 1, 0, 0);
          if (actionName === 'decrement') change(zoom - 1, 0, 0);
          if (actionName === 'fit') change(1, 0, 0);
          if (actionName === 'left') panBy(width / 2, 0);
          if (actionName === 'right') panBy(-width / 2, 0);
          if (actionName === 'up') panBy(0, height / 2);
          if (actionName === 'down') panBy(0, -height / 2);
        }}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, transform]}>
          <CallVideo style={StyleSheet.absoluteFill} pointerEvents="none" callId={id} local={false} contentFit="contain" />
        </Animated.View>
        {!ratio && <View pointerEvents="none" style={s.waiting}>
          <Text style={s.label}>{waitingForPicture(visual)}</Text>
        </View>}
      </View>
    </GestureDetector>
    {visual.dual && visual.remoteCamera && zoom === 1 && <View pointerEvents="box-none" style={s.faces}>
      <CameraPreview id={id} remoteName={name} short corner={corner} move={setCorner} />
    </View>}
    </View>
    <View style={[s.toolbar, rail && s.rail]}>
      {enabled && <Pressable accessibilityRole="button" accessibilityLabel={zoom > 1 ? 'Fit shared screen' : 'Zoom in on shared screen'}
        onPress={() => change(zoom > 1 ? 1 : 2, 0, 0)} style={({ pressed }) => [s.fit, pressed && s.pressed]}>
        <Text style={s.label} maxFontSizeMultiplier={1.3}>{zoom > 1 ? 'Fit' : '2×'}</Text>
      </Pressable>}
      {children}
    </View>
  </>;
}

const ink = colorsById.ember;
const s = StyleSheet.create({
  waiting: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  faces: { ...StyleSheet.absoluteFill, left: 10, right: 10 },
  viewport: { flex: 1, overflow: 'hidden' },
  toolbar: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, paddingVertical: 6 },
  rail: { flexDirection: 'column', paddingHorizontal: 6 },
  fit: { width: 48, height: 48, borderRadius: 24, backgroundColor: ink.surface, alignItems: 'center', justifyContent: 'center' },
  label: { color: ink.text, fontSize: 16, fontWeight: '600' },
  pressed: { opacity: 0.6 },
});
