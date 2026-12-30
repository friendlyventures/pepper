import { useLayoutEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { colorsById } from '../appearance';
import { clampPoint, cornerPoint, nearestCorner, previewSize, type Corner, type Point } from '../callPreview';
import { CallVideo } from './CallVideo';
import { SymbolView } from './symbols';

type Props = { id: string; flip?: () => void };
const corners: Corner[] = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
const labels = { topLeft: 'Top left', topRight: 'Top right', bottomRight: 'Bottom right', bottomLeft: 'Bottom left' };

function Camera({ id, flip }: Props) {
  if (!CallVideo) return null;
  return <>
    <CallVideo style={StyleSheet.absoluteFill} pointerEvents="none" callId={id} local contentFit="cover" />
    {flip && <Pressable accessibilityRole="button" accessibilityLabel="Flip camera" onPress={flip}
      style={({ pressed }) => [s.flip, pressed && s.pressed]}>
      <View style={s.badge}>
        <SymbolView name="arrow.triangle.2.circlepath.camera" size={18} tintColor={ink.text} />
      </View>
    </Pressable>}
  </>;
}

// Leave the shared screen and its zoom gestures entirely unobstructed.
export function HeaderPreview(props: Props) {
  return <View style={[s.tile, s.header]}><Camera {...props} /></View>;
}

// The parent measures the open space between the actual header and dock.
// A layout change cancels the old drag before restoring the last corner.
export function CameraPreview({ corner, move, short, remoteName, ...camera }: Props & {
  remoteName?: string; short: boolean; corner: Corner; move: (corner: Corner) => void;
}) {
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const tile = previewSize(stage, stage.width > stage.height);
  const saved = useSharedValue(corner);
  const origin = useSharedValue<Point | null>(null);
  const position = useSharedValue({ x: 0, y: 0 });
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    origin.set(null);
    position.set(cornerPoint(stage, previewSize(stage, stage.width > stage.height), saved.get()));
  }, [stage, position, origin, saved]);

  function settle(next: Corner) {
    'worklet';
    origin.set(null);
    saved.set(next);
    const target = cornerPoint(stage, tile, next);
    position.set(reduced ? target : withSpring(target, { stiffness: 350, damping: 32, overshootClamping: true }));
    scheduleOnRN(move, next);
  }
  const pan = usePanGesture({
    minDistance: 5, maxPointers: 1,
    onActivate: () => {
      'worklet';
      cancelAnimation(position);
      origin.set(position.get());
    },
    onUpdate: e => {
      'worklet';
      const start = origin.get();
      if (start) position.set(clampPoint(stage, tile, { x: start.x + e.translationX, y: start.y + e.translationY }));
    },
    onFinalize: () => {
      'worklet';
      if (origin.get()) settle(nearestCorner(stage, tile, position.get()));
    },
  });
  const transform = useAnimatedStyle(() => {
    const { x, y } = clampPoint(stage, tile, position.get());
    return { transform: [{ translateX: x }, { translateY: y }] };
  });

  return <View pointerEvents="box-none" style={[s.bounds, !short && s.clearEnd]} onLayout={({ nativeEvent: { layout: { width, height } } }) =>
    setStage(last => last.width === width && last.height === height ? last : { width, height })}>
    {tile.width > 0 && tile.height > 0 && <GestureDetector gesture={pan}>
      <Animated.View testID={remoteName ? 'presenter-preview' : 'call-preview'} style={[s.tile, tile, transform]}>
        {remoteName ? CallVideo && <CallVideo style={StyleSheet.absoluteFill} pointerEvents="none" callId={camera.id}
          local={false} cameraOnly contentFit="cover" /> : <Camera {...camera} />}
        <View style={StyleSheet.absoluteFill} pointerEvents="none" accessible accessibilityRole="adjustable"
          accessibilityLabel={remoteName ? remoteName + '’s camera' : 'Your camera'} accessibilityValue={{ text: labels[corner] }}
          accessibilityActions={[{ name: 'increment', label: 'Move clockwise' }, { name: 'decrement', label: 'Move counterclockwise' }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            const index = corners.indexOf(corner);
            settle(corners[(index + (actionName === 'increment' ? 1 : 3)) % 4]);
          }} />
      </Animated.View>
    </GestureDetector>}
  </View>;
}

const ink = colorsById.ember;
const s = StyleSheet.create({
  bounds: { ...StyleSheet.absoluteFill, top: 10, bottom: 10, overflow: 'hidden' },
  clearEnd: { bottom: 20 },
  tile: { overflow: 'hidden', alignItems: 'flex-end', justifyContent: 'flex-end', backgroundColor: ink.surface,
    borderRadius: 18, borderColor: ink.text + '55', borderWidth: StyleSheet.hairlineWidth },
  header: { alignSelf: 'center', width: 48, height: 48, borderRadius: 12 },
  flip: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  badge: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
    backgroundColor: ink.background + 'CC' },
  pressed: { opacity: 0.6 },
});
