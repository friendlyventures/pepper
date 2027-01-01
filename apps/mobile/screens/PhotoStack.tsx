import { Image } from 'expo-image';
import { type ReactNode, useContext, useLayoutEffect } from 'react';
import { type GestureResponderEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, type SharedValue, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { pendingAlbum } from '../albums';
import { MediaCopyActions, type MediaCorners, PhotoLoading, useMediaAnchor, usePhotoSource } from '../MessagePhoto';
import { galleryKey } from '../mediaGallery';
import type { Message } from '../model';
import { interruptedPose, stackAttachment, stackDrag, stackDuration, stackInterrupt, stackPose, type StackTail, stackWait } from '../stackMotion';
import { useStackWindow } from '../useStackWindow';
import { ReplyPan } from './SwipeReply';
import { MotionBadge } from './MotionBadge';
import { mediaControl, useTheme } from './theme';

// The cover sets a stable viewport even for a mix of tall and wide shots.
export function stackSize(image: NonNullable<Message['image']>, width: number) {
  const aspect = Math.max(0.85, Math.min(1.5, image.width / image.height));
  return { width, height: width / aspect };
}

export function useStackMotion(index: number) {
  // The album can outlive its interactive view when another notification
  // preview arrives. Keep the gesture's origin and phase together.
  const origin = useSharedValue(index);
  const destination = useSharedValue(index);
  const progress = useSharedValue(0);
  const tails = useSharedValue<StackTail[]>([]);
  const clock = useSharedValue(0);
  // Keep the hit area and accessibility value in place. Let the plate and
  // the number disappear while the two cards pass through that position.
  const attached = useDerivedValue(() => stackAttachment(progress.value, tails.value, clock.value));
  const caption = useAnimatedStyle(() => {
    const radius = 15 * (1 - attached.value);
    return { borderTopLeftRadius: radius, borderTopRightRadius: radius };
  });
  return { origin, destination, progress, tails, clock, attached, caption };
}

export type Stack = {
  motion: ReturnType<typeof useStackMotion>;
  photos: readonly Message[];
  index: number;
  select: (index: number) => void;
  timestamps: ReturnType<typeof usePanGesture>;
};

// Keep the fan inside the row's margins. The flight and viewer measure only
// the front photo, so their size calculation doesn't include these edges.
export const stackWidth = (available: number) => available / 1.18;

type StackProps = {
  reactions: (photo: Message) => ReactNode;
  stack: Stack; corners: MediaCorners; size: { width: number; height: number };
};

export function PhotoStack(props: StackProps) {
  const { photos, index } = props.stack;
  // AlbumBubble tracks the selected message by identity. An earlier slot
  // may arrive while its original cover is still on screen.
  const pending = pendingAlbum(index ? [...photos.slice(index), ...photos.slice(0, index)] : photos);
  // A new preview unmounts the recognizer. Its final cancellation event
  // may never arrive, so discard any partial drag before reattaching.
  const { origin, destination, progress, tails } = props.stack.motion;
  const loading = !!pending;
  useLayoutEffect(() => {
    if (!loading) return;
    scheduleOnUI(() => {
      'worklet';
      origin.set(index);
      destination.set(index);
      progress.set(0);
      tails.set([]);
    });
  }, [loading, index, origin, destination, progress, tails]);
  return pending ? <LoadingStack message={photos[index]} size={props.size} corners={props.corners} {...pending} />
    : <InteractiveStack {...props} />;
}

// Missing siblings are only the exposed edges of the fan. Don't create
// gallery targets, start gestures or request bytes for them.
function LoadingStack({ message, count, index, corners, size }: Pick<StackProps, 'size' | 'corners'> & {
  message: Message; count: number; index: number;
}) {
  const { color } = useTheme();
  const { source, failed, notificationThumbnail } = usePhotoSource(message);
  return <View pointerEvents="none" style={size}>
    {[-2, -1, 1, 2].map(offset => index + offset >= 0 && index + offset < count &&
      <View key={offset} style={[StyleSheet.absoluteFill, cardStyle(stackPose(offset, 0), size, corners),
        { backgroundColor: Math.abs(offset) === 1 ? color.line : color.surface }]} />)}
    <View style={[StyleSheet.absoluteFill, styles.photo, cardStyle(stackPose(0, 0), size, corners),
      { backgroundColor: color.panel }]}>
      {!!source && <Image source={source} contentFit="cover" cachePolicy="memory" style={StyleSheet.absoluteFill}
        accessible={false} onError={failed} />}
      <PhotoLoading message={message} width={size.width} preview={source ? undefined : notificationThumbnail} pending />
    </View>
    <View testID="photo-stack-count" style={styles.counter}>
      <Text style={styles.count} maxFontSizeMultiplier={1.3}>{index + 1} / {count}</Text>
    </View>
  </View>;
}

function takeOver(origin: SharedValue<number>, destination: SharedValue<number>, progress: SharedValue<number>,
  tails: SharedValue<StackTail[]>, clock: SharedValue<number>) {
  'worklet';
  const now = clock.value;
  const pending = stackInterrupt(tails.value, now, origin.value, destination.value, progress.value);
  tails.set(pending);
  const last = pending[pending.length - 1];
  if (last) {
    const end = last.start + last.duration;
    clock.set(withTiming(end, { duration: end - now, easing: Easing.linear }));
  }
  origin.set(destination.value);
  progress.set(0);
}

function InteractiveStack({ stack, corners, size, reactions }: StackProps) {
  const { index, photos, select, timestamps } = stack;
  const isWarm = useStackWindow(photos.map(galleryKey).join('/'), index);
  const { color } = useTheme();
  const { viewer, thumbnail, hidden } = useMediaAnchor(photos[index], corners);
  const reduced = useReducedMotion();
  const reply = useContext(ReplyPan);
  const { origin, destination, progress, tails, clock, attached } = stack.motion;
  const grabX = useSharedValue(0);
  // Pressable can still receive the release after a native pan ends. Keep
  // ownership until the next touch, even if the card springs back in place.
  const dragged = useSharedValue(false);
  function isTap(event: GestureResponderEvent) {
    // Accessibility clicks arrive without touches.
    return !event.nativeEvent.changedTouches?.length || !dragged.get();
  }
  const { width } = size;
  const count = photos.length;
  const instant = reduced || !!viewer?.viewing;
  useLayoutEffect(() => {
    // Counter taps, accessibility actions and jumps can also change the
    // selection. Don't restart a swipe already settling on that photo.
    scheduleOnUI(() => {
      'worklet';
      const delta = index - destination.value;
      if (instant || Math.abs(delta) > 1) {
        tails.set([]);
        origin.value = index;
        progress.value = 0;
      } else if (delta) {
        takeOver(origin, destination, progress, tails, clock);
        const wait = stackWait(tails.value, clock.value);
        const turn = withTiming(delta, { duration: stackDuration, easing: Easing.bezier(0.12, 0, 0.35, 0.35) });
        progress.set(wait ? withDelay(wait, turn) : turn);
      }
      destination.value = index;
    });
  }, [index, instant, origin, destination, progress, tails, clock]);
  const pan = usePanGesture({
    block: reply ? [timestamps, reply] : timestamps,
    maxPointers: 1, activeOffsetX: [-8, 8], failOffsetY: [-7, 7],
    onBegin: () => {
      'worklet';
      dragged.value = false;
    },
    onActivate: event => {
      'worklet';
      dragged.value = true;
      grabX.set(event.translationX);
      takeOver(origin, destination, progress, tails, clock);
    },
    onUpdate: event => {
      'worklet';
      if (reduced) return;
      const drag = stackDrag(event.translationX - grabX.value, width);
      const edge = origin.value === 0 && drag < 0 || origin.value === count - 1 && drag > 0;
      progress.set(edge ? drag * 0.1 : drag);
    },
    onDeactivate: event => {
      'worklet';
      const travel = event.translationX - grabX.value + event.velocityX * 0.13;
      const delta = event.canceled || Math.abs(travel) < width * 0.23 ? 0 : travel < 0 ? 1 : -1;
      const start = origin.value;
      const next = Math.max(0, Math.min(count - 1, start + delta));
      destination.set(next);
      if (reduced) origin.set(next);
      else if (next === start) {
        progress.set(withTiming(0, { duration: 220, easing: Easing.bezier(0.22, 0.08, 0.22, 1) }));
      } else {
        const turn = next - start;
        const speed = Math.max(0, Math.min(1.5, -turn * event.velocityX / (width * 7)));
        const wait = stackWait(tails.value, clock.value, progress.value, Math.max(1, speed));
        const settle = withTiming(turn, {
          duration: stackDuration * (1 - turn * progress.value),
          easing: Easing.bezier(0.12, 0.12 * speed, 0.35, 0.35),
        });
        progress.set(wait ? withDelay(wait, settle) : settle);
      }
      if (next !== start) scheduleOnRN(select, next);
    },
  });

  const counter = useAnimatedStyle(() => ({ opacity: attached.value }));
  const cutout = useAnimatedStyle(() => ({ opacity: 1 - attached.value }));

  return <GestureDetector gesture={pan}>
    <View ref={thumbnail} collapsable={false} style={[size, hidden && styles.hidden]}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color.background }, cutout]} />
      {photos.map((message, i) => isWarm(i) &&
        <Page key={galleryKey(message)} message={message} slot={i} origin={origin} progress={progress} tails={tails} clock={clock}
          size={size} corners={corners} reactions={reactions(message)} active={i === index} isTap={isTap} open={uri => viewer?.present({ uri, thumbnail, message, corners })} />)}
      <Pressable testID="photo-stack-count" accessibilityRole="adjustable" accessibilityLabel="Photo"
        accessibilityValue={{ min: 1, max: count, now: index + 1, text: `${index + 1} of ${count}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => select(nativeEvent.actionName === 'increment'
          ? Math.min(index + 1, count - 1) : Math.max(index - 1, 0))}
        onPress={event => { if (isTap(event)) select((index + 1) % count); }} style={styles.counter}>
        <Animated.Text style={[styles.count, counter]} maxFontSizeMultiplier={1.3}>{index + 1} / {count}</Animated.Text>
      </Pressable>
    </View>
  </GestureDetector>;
}

function cardStyle(pose: ReturnType<typeof stackPose>, size: StackProps['size'], corners: MediaCorners) {
  'worklet';
  // The front card joins any caption or reply. As it leaves the bubble,
  // round its exposed corners like the other independent cards.
  const radius = Math.min(18, Math.max(0, 1 - pose.scale) * 180);
  return {
    opacity: pose.opacity, zIndex: pose.zIndex,
    borderTopLeftRadius: Math.max(corners.top, radius), borderTopRightRadius: Math.max(corners.top, radius),
    borderBottomLeftRadius: Math.max(corners.left, radius), borderBottomRightRadius: Math.max(corners.right, radius),
    transform: [{ translateX: pose.x * size.width }, { translateY: pose.y * size.height },
      { rotate: `${pose.rotation}deg` }, { scale: pose.scale }],
  };
}

// Keep only the neighboring pages warm. Never register an offscreen page as
// a gallery target or include it in the accessibility tree.
function Page({ message, origin, progress, tails, clock, slot, size, corners, active, isTap, open, reactions }: {
  reactions: ReactNode;
  message: Message; origin: SharedValue<number>; progress: SharedValue<number>;
  tails: SharedValue<StackTail[]>; clock: SharedValue<number>; slot: number; active: boolean;
  size: { width: number; height: number }; corners: MediaCorners;
  isTap: (event: GestureResponderEvent) => boolean;
  open: (uri: string) => void;
}) {
  const { color } = useTheme();
  const { source, failed, retry, notificationThumbnail } = usePhotoSource(message);
  const actions = useContext(MediaCopyActions);
  const card = useDerivedValue(() => interruptedPose(slot, origin.value, progress.value, tails.value, clock.value));
  const fade = useAnimatedStyle(() => ({ opacity: card.value.reactionOpacity }));
  const slide = useAnimatedStyle(() => cardStyle(card.value, size, corners));
  // Leave boxShadow off the clip. On iOS its extra container retains the
  // back card's uniform radius when the front switches to a caption mask.
  // The next tap can land before the spring settles. Slide the pixels,
  // keeping the selected photo's hit target over the entire viewport.
  // Only the pills on the front card intercept that stationary target.
  return <>
    <Animated.View pointerEvents={active ? 'box-none' : 'none'} accessibilityElementsHidden={!active} importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      style={[StyleSheet.absoluteFill, styles.photo, { backgroundColor: source ? color.background : color.panel }, slide]}>
      <View pointerEvents="none" style={[styles.photo, StyleSheet.absoluteFill]}>
        {source ? <Image source={source} contentFit="cover" cachePolicy="memory" style={StyleSheet.absoluteFill}
          placeholder={notificationThumbnail && 'data:image/jpeg;base64,' + notificationThumbnail} placeholderContentFit="cover"
          accessible={false} onError={failed} /> : source === null
          ? <Text style={{ color: color.primary, fontWeight: '600' }}>Retry</Text>
          : active && <PhotoLoading message={message} width={size.width} preview={notificationThumbnail} />}
      </View>
      <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, fade]}>
        {!!source && !!message.image?.motionSize && <MotionBadge />}
        {reactions}
      </Animated.View>
    </Animated.View>
    {active && source !== undefined && <Pressable testID="message-photo" accessibilityRole="button" {...actions}
      accessibilityLabel={source ? message.image?.motionSize ? 'Open Live Photo' : 'Open photo' : 'Retry loading photo'}
      onPress={event => {
        if (!isTap(event)) return;
        if (source) open(source);
        else retry();
      }}
      style={({ pressed }) => [StyleSheet.absoluteFill, !source && pressed && { backgroundColor: color.onlineRing + '26' }]} />}
  </>;
}

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
  photo: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  counter: { position: 'absolute', zIndex: 101, top: 0, right: 0, minWidth: 44, minHeight: 44,
    paddingHorizontal: 9, justifyContent: 'center', alignItems: 'center' },
  count: { backgroundColor: mediaControl.fill, color: mediaControl.ink, borderRadius: 12, overflow: 'hidden',
    fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'], paddingHorizontal: 9, paddingVertical: 4 },
});
