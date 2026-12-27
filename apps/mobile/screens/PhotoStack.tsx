import { Image } from 'expo-image';
import { type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { type GestureResponderEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, type SharedValue, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { pendingAlbum } from '../albums';
import { MediaCopyActions, type MediaCorners, PhotoLoading, useMediaAnchor, usePhotoSource } from '../MessagePhoto';
import { galleryKey } from '../mediaGallery';
import type { Message } from '../model';
import { stackDrag, stackDuration, stackPose } from '../stackMotion';
import { ReplyPan } from './SwipeReply';
import { MotionBadge } from './MotionBadge';
import { mediaControl, useTheme } from './theme';

// The cover sets a stable viewport even for a mix of tall and wide shots.
export function stackSize(image: NonNullable<Message['image']>, width: number) {
  const aspect = Math.max(0.85, Math.min(1.5, image.width / image.height));
  return { width, height: width / aspect };
}

export type Stack = {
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

function InteractiveStack({ stack, corners, size, reactions }: StackProps) {
  const { index, photos, select, timestamps } = stack;
  const { viewer, thumbnail, hidden } = useMediaAnchor(photos[index], corners);
  const reduced = useReducedMotion();
  const reply = useContext(ReplyPan);
  const origin = useSharedValue(index);
  const destination = useSharedValue(index);
  const progress = useSharedValue(0);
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
        origin.value = index;
        progress.value = 0;
      } else if (delta) {
        origin.value = destination.value;
        progress.value = 0;
        progress.value = withTiming(delta, { duration: stackDuration, easing: Easing.linear });
      }
      destination.value = index;
    });
  }, [index, instant, origin, destination, progress]);
  const pan = usePanGesture({
    block: reply ? [timestamps, reply] : timestamps,
    maxPointers: 1, activeOffsetX: [-8, 8], failOffsetY: [-7, 7],
    onBegin: () => {
      'worklet';
      dragged.value = false;
    },
    onActivate: () => {
      'worklet';
      dragged.value = true;
      origin.set(index);
      progress.set(0);
    },
    onUpdate: event => {
      'worklet';
      if (reduced) return;
      const drag = stackDrag(event.translationX, width);
      const edge = index === 0 && drag < 0 || index === count - 1 && drag > 0;
      progress.set(edge ? drag * 0.1 : drag);
    },
    onDeactivate: event => {
      'worklet';
      const travel = event.translationX + event.velocityX * 0.13;
      const delta = event.canceled || Math.abs(travel) < width * 0.23 ? 0 : travel < 0 ? 1 : -1;
      const next = Math.max(0, Math.min(count - 1, index + delta));
      destination.set(next);
      if (reduced) origin.set(next);
      else if (next === index) {
        progress.set(withTiming(0, { duration: 210, easing: Easing.out(Easing.cubic) }));
      } else {
        const remaining = 1 - (next - index) * progress.value;
        progress.set(withTiming(next - index, { duration: stackDuration * remaining, easing: Easing.linear }));
      }
      if (next !== index) scheduleOnRN(select, next);
    },
  });

  return <GestureDetector gesture={pan}>
    <View ref={thumbnail} collapsable={false} style={[size, hidden && styles.hidden]}>
      {photos.map((message, i) => Math.abs(i - index) <= 3 &&
        <Page key={galleryKey(message)} message={message} slot={i} origin={origin} progress={progress}
          size={size} corners={corners} reactions={reactions(message)} active={i === index} isTap={isTap} open={uri => viewer?.present({ uri, thumbnail, message, corners })} />)}
      <Pressable testID="photo-stack-count" accessibilityRole="adjustable" accessibilityLabel="Photo"
        accessibilityValue={{ min: 1, max: count, now: index + 1, text: `${index + 1} of ${count}` }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => select(nativeEvent.actionName === 'increment'
          ? Math.min(index + 1, count - 1) : Math.max(index - 1, 0))}
        onPress={event => { if (isTap(event)) select((index + 1) % count); }} style={styles.counter}>
        <Text style={styles.count} maxFontSizeMultiplier={1.3}>{index + 1} / {count}</Text>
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
function Page({ message, origin, progress, slot, size, corners, active, isTap, open, reactions }: {
  reactions: ReactNode;
  message: Message; origin: SharedValue<number>; progress: SharedValue<number>; slot: number; active: boolean;
  size: { width: number; height: number }; corners: MediaCorners;
  isTap: (event: GestureResponderEvent) => boolean;
  open: (uri: string) => void;
}) {
  const { color } = useTheme();
  const { source, failed, retry, notificationThumbnail } = usePhotoSource(message);
  const actions = useContext(MediaCopyActions);
  const [pressed, setPressed] = useState(false);
  const card = useDerivedValue(() => stackPose(slot - origin.value, progress.value));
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
        {active && pressed && <View style={[StyleSheet.absoluteFill, { backgroundColor: color.onlineRing + '26' }]} />}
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
      onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} style={StyleSheet.absoluteFill} />}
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
