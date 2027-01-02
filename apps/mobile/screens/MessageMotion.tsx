import { createRef, memo, useCallback, useLayoutEffect, useState, type Ref, type RefObject } from 'react';
import { Image } from 'expo-image';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { usePanGesture } from 'react-native-gesture-handler';
import Animated, { Easing, type FrameInfo, makeMutable, useAnimatedStyle, useDerivedValue, useFrameCallback, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { albumKey } from '../albums';
import { largeEmoji } from '../largeEmoji';
import { mediaControl, themedStyles } from './theme';
import { AttachmentLabel } from './AttachmentRow';
import { stackSize } from './PhotoStack';
import type { MediaInfo, Message } from '../model';
import { photoJoinRadius, photoSize } from '../MessagePhoto';
import { photoFlight, photoFlightDuration } from '../photoGeometry';
import { MessageText, messageMatch, messageRuns, useMessageContent } from '../links/MessageText';
import { SymbolView } from './symbols';
import { linkCaption } from '../links/linkCard';
import { captionFlight, linkFlight } from './linkFlight';
import { glassDuration, glassFrame, glassStep } from './glassFlight';

const round = 18;
const tail = 6;

export function mediaCorners(outgoing: boolean, header: boolean, footer: boolean, kind: MediaInfo['kind']) {
  const join = kind ? 0 : photoJoinRadius;
  return {
    top: header ? join : round,
    left: footer ? join : outgoing ? round : tail,
    right: footer ? join : outgoing ? tail : round,
  };
}
const thumbnail = 14;
const duration = photoFlightDuration;
const travel = Easing.bezierFn(0.24, 0, 0.22, 1);
const emojiSize = 92;
export const emojiFrame = 108;
const textSize = 17;
const textInset = 13;

// Keep text shaping and baseline identical in the flying and landed frames.
// The emoji behaves like an illustration, even with large system text.
export function EmojiGlyph({ emoji, highlighted }: { emoji: string; highlighted?: boolean }) {
  const { s } = useMessageStyles();
  return <Text selectable={false} pointerEvents="none" allowFontScaling={false} adjustsFontSizeToFit numberOfLines={1}
    style={[s.emoji, highlighted && s.emojiMatch]}>{emoji}</Text>;
}

// Reserve room for a localized clock during a swipe.
export function useMessageGutter() {
  const { fontScale } = useWindowDimensions();
  return Math.ceil(62 * Math.min(1.45, Math.max(1, fontScale)));
}

export function useTranscriptMotion(showTimestamps: boolean) {
  const gutter = useMessageGutter();
  const reveal = useSharedValue(0);
  const pan = usePanGesture({
    enabled: !showTimestamps,
    activeOffsetX: -8,
    failOffsetX: 8,
    failOffsetY: [-7, 7],
    maxPointers: 1,
    onUpdate: event => {
      'worklet';
      reveal.value = Math.max(0, Math.min(gutter, -event.translationX));
    },
    onFinalize: () => {
      'worklet';
      reveal.value = withTiming(0, { duration: 235, easing: Easing.out(Easing.cubic) });
    },
  });
  // Two styles drive all mounted rows. Dragging doesn't rerender the list.
  const sent = useAnimatedStyle(() => ({ transform: [{ translateX: -reveal.value }] }));
  const clock = useAnimatedStyle(() => ({
    opacity: Math.min(1, reveal.value / gutter * 1.35),
    transform: [{ translateX: gutter - reveal.value }],
  }));
  return { gutter, pan, sent, clock, showTimestamps };
}

export const timePlateWidth = 68;
export function fitsTimePlate(size: { width: number; height: number }) {
  'worklet';
  // Keep the central controls, short-video play button and at least one
  // compact reaction clear. Tiny thumbnails use the receipt line instead.
  return size.width >= timePlateWidth + 48 && size.height >= 100;
}

type HostView = React.ComponentRef<typeof View>;

export function BubbleTime({ ref, time, outgoing, media, paired }: {
  ref?: Ref<HostView>; time: string; outgoing: boolean; media?: boolean; paired?: boolean;
}) {
  const { color, s } = useMessageStyles();
  return <View ref={ref} collapsable={false} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={media ? s.plate : paired ? undefined : s.footer}>
    <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.45}
      style={[s.time, { color: media ? mediaControl.ink : outgoing ? color.outgoingNote : color.muted }]}>{time}</Text>
  </View>;
}

// The destination has its full intrinsic size from the first commit, but
// takes no space in the inverted list until the overlay starts moving. A
// separate clock per send also isolates rapid sends and queued completions.
function insertion(message: Message, dock = 0, receipt = 0, flight?: Flight) {
  const layout = { dock, receipt, elapsed: makeMutable(0), progress: makeMutable(0), destination: makeMutable({ row: 0, dock }) };
  return {
    key: albumKey(message), layout, flight,
    row: createRef<React.ComponentRef<typeof View>>(),
    target: flight ? createRef<React.ComponentRef<typeof View>>() : undefined,
    caption: flight?.preview ? createRef<HostView>() : undefined,
    quote: flight?.quote ? createRef<HostView>() : undefined,
    footer: flight?.time ? createRef<HostView>() : undefined,
  };
}

export type Insertion = ReturnType<typeof insertion>;
type SendLayout = Insertion['layout'];

export function SendSpace({ layout, previous }: { layout?: SendLayout; previous?: SendLayout }) {
  const style = useAnimatedStyle(() => {
    // With overlapping sends the prior row is still opening, including its
    // receipt. Remove that receipt once, even if the row hasn't landed yet.
    const height = layout ? layout.destination.value.row * layout.progress.value : previous?.receipt ?? 0;
    return { height: Math.max(0, height - (previous ? previous.receipt * previous.progress.value : 0)) };
  });
  return <Animated.View pointerEvents="none" style={style} />;
}

export const DockSpace = memo(function DockSpace({ insertions }: { insertions: Insertion[] }) {
  const docks = insertions.filter(i => i.flight).map(i => i.layout);
  const style = useAnimatedStyle(() => {
    let height = docks[docks.length - 1]?.destination.value.dock ?? 0;
    for (const d of docks) height += (d.dock - d.destination.value.dock) * (1 - d.progress.value);
    return { height };
  });
  return <Animated.View pointerEvents="none" style={style} />;
});

type Flight = {
  message: Message;
  // Mixed media flies the last item, but the date belongs to the first.
  firstKey: string;
  quote?: { content: React.ReactNode; frame: { x: number; y: number; width: number } };
  time?: string;
  attachmentHeight?: number;
  typingHeight: number;
  photo?: { uri: string; x: number; y: number; size: number; album?: boolean };
  preview?: { x: number; y: number; width: number; height: number };
  from: { x: number; y: number; width: number; height: number; scroll?: number;
    glass?: { leading: boolean; space: number } };
};

type InFlight = { items: Insertion[]; observed: Set<string>; rows?: readonly Message[] };
const idle: InFlight = { items: [], observed: new Set() };

export function useSendMotion(rows: readonly Message[], accountId: string) {
  const [state, setState] = useState(idle);
  const finish = useCallback((id: string) => setState(current => {
    const items = current.items.filter(item => item.key !== id);
    return items.length ? { ...current, items } : idle;
  }), []);
  const cancel = useCallback(() => setState(idle), []);

  // A reply arriving mid-send opens its own space under the flying bubble.
  // Consume each row once, even if it is skipped because it's offscreen or
  // a later sync reorders the tail. Discard the snapshot at the last landing.
  if (state.items.length && rows !== state.rows) {
    const keys = rows.map(albumKey);
    const active = new Map(state.items.map(item => [item.key, item]));
    const observed = new Set(state.observed);
    const items: Insertion[] = [];
    let sending = false;
    keys.forEach((key, index) => {
      const item = active.get(key);
      if (item) {
        items.push(item);
        if (item.flight) sending = true;
      } else if (sending && !observed.has(key) && rows[index].sender !== accountId) {
        items.push(insertion(rows[index]));
      }
      observed.add(key);
    });
    // An acknowledgement can replace a message without moving its row.
    // Keep the mounted overlay and dock mappers intact in that case.
    const unchanged = items.length === state.items.length && items.every((item, i) => item === state.items[i]);
    setState(items.length ? { items: unchanged ? state.items : items, observed, rows } : idle);
  }

  function launch(flight: Flight, dock: number, receipt: number) {
    const next = insertion(flight.message, dock, receipt, flight);
    setState(current => ({
      items: [...current.items, next],
      observed: current.items.length ? current.observed : new Set(rows.map(albumKey)),
    }));
  }
  return { insertions: state.items, latestSend: state.items.findLast(i => i.flight), launch, finish, cancel };
}

// Android delivers an Image drawable asynchronously even on a memory hit.
// Keep one warm thumbnail at the handoff until the first moving frame.
export function PhotoHandoff({ uri, sending }: { uri: string; sending?: Insertion }) {
  const { s } = useMessageStyles();
  const progress = sending?.layout.progress;
  const frame = sending?.flight?.photo;
  const size = frame?.size ?? 124;
  const visibility = useAnimatedStyle(() => ({ opacity: progress?.value ? 0 : 1 }));
  return <Animated.View pointerEvents="none" style={[s.flight, visibility,
    { left: frame?.x ?? 0, top: frame?.y ?? -size, width: size, height: size, borderRadius: thumbnail }]}>
    <Image accessible={false} source={uri} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} cachePolicy="memory" />
  </Animated.View>;
}

export const FlyingMessages = memo(function FlyingMessages({ insertions, stage, dock, finish }: {
  insertions: Insertion[];
  stage: RefObject<HostView | null>;
  dock: RefObject<HostView | null>;
  finish: (id: string) => void;
}) {
  return insertions.map((item, index) => <FlyingMessage key={item.key} item={item}
    newer={insertions.slice(index + 1).map(next => next.layout)} stage={stage} dock={dock} finish={finish} />);
});

function FlyingMessage({ item, stage, newer, dock, finish }: {
  item: Insertion;
  newer: SendLayout[];
  stage: RefObject<React.ComponentRef<typeof View> | null>;
  dock: RefObject<React.ComponentRef<typeof View> | null>;
  finish: (id: string) => void;
}) {
  const { key: id, layout, row, flight, target, footer } = item;
  const { progress, destination, elapsed } = layout;
  const lifetime = flight?.from.glass && !flight.preview ? glassDuration : duration;
  const glassText = !!flight?.from.glass && !flight.preview && !largeEmoji(flight.message);
  const previousDelta = useSharedValue(0);
  useLayoutEffect(() => {
    if (flight) return;
    const height = row.current?.getBoundingClientRect().height;
    if (height) destination.set({ row: height, dock: 0 });
    else finish(id);
  }, [destination, finish, flight, id, row]);

  // Time starts on the first display frame, so mounting the new row can't
  // consume the beginning of the flight even during keyboard layout.
  useFrameCallback(useCallback(({ timeSincePreviousFrame: delta }: FrameInfo) => {
    'worklet';
    if (!destination.value.row || !delta || delta < 0 || elapsed.value >= lifetime) return;
    // Limit the launch to a single 60 Hz step. Subsequent frames also
    // accommodate displays running at 30 Hz without halving their speed.
    const step = glassText ? glassStep(previousDelta.value, delta)
      : Math.min(delta, elapsed.value === 0 ? 1000 / 60 : 1000 / 30);
    if (glassText) previousDelta.set(delta);
    const ms = Math.min(lifetime, elapsed.value + step);
    elapsed.set(ms);
    // The transcript still settles on its original clock. Only the glass
    // overlay needs the extra frames to finish expanding.
    progress.set(travel(Math.min(1, ms / duration)));
    if (ms >= lifetime) scheduleOnRN(finish, id);
  }, [destination, elapsed, finish, glassText, id, lifetime, previousDelta, progress]));

  return flight && target ? <SendOverlay id={id} flight={flight} layout={layout} insertedRow={row}
    target={target} caption={item.caption} quote={item.quote} footer={footer} stage={stage} dock={dock} newer={newer} finish={finish} /> : null;
}

function SendOverlay({ id, flight, layout, stage, target, caption, quote, footer, insertedRow, newer, dock, finish }: {
  id: string;
  flight: Flight;
  layout: SendLayout;
  newer: SendLayout[];
  stage: RefObject<React.ComponentRef<typeof View> | null>;
  target: RefObject<React.ComponentRef<typeof View> | null>;
  caption?: RefObject<HostView | null>;
  quote?: RefObject<HostView | null>;
  footer?: RefObject<HostView | null>;
  insertedRow: RefObject<React.ComponentRef<typeof View> | null>;
  dock: RefObject<React.ComponentRef<typeof View> | null>;
  finish: (id: string) => void;
}) {
  const { s, color } = useMessageStyles();
  const { from, message, photo, preview, attachmentHeight = 0 } = flight;
  const emoji = largeEmoji(message);
  const typedSize = textSize * useWindowDimensions().fontScale;
  const content = useMessageContent(message);
  // Keep encoded image data on the JS side. The UI thread interpolates bounds only.
  const thumbX = photo?.x ?? from.x;
  const thumbY = photo?.y ?? from.y - attachmentHeight;
  const thumbSize = photo?.size ?? 0;
  const corners = mediaCorners(true, !!message.replyTo, !!message.body, message.image?.kind);
  const bottomLeftRadius = corners.left;
  const { progress, destination, elapsed } = layout;
  // Before layout measures the hidden row, the text must be at least as
  // tall as the visible field plus the scroll offset of its first line.
  const end = useSharedValue({ x: 0, y: 0, width: preview?.width ?? from.width, quoteX: 0, quoteY: 0, quoteWidth: 0,
    height: preview?.height ?? from.height + (from.glass ? Math.max(0, from.scroll ?? 0) : 0),
    photoHeight: 0, footerHeight: 0, quoteHeight: 0, captionHeight: 0 });

  useLayoutEffect(() => {
    // Read after the single-line composer and the real, hidden row have laid
    // out. Coordinates include the inverted list and any keyboard inset.
    const bounds = stage.current?.getBoundingClientRect();
    const row = insertedRow.current?.getBoundingClientRect();
    const collapsed = dock.current?.getBoundingClientRect();
    const to = target.current?.getBoundingClientRect();
    const quoteBounds = quote?.current?.getBoundingClientRect();
    const quoteHeight = quoteBounds?.height ?? 0;
    if (!bounds || !row?.height || !collapsed || !to?.width || (message.replyTo && !quoteHeight)) {
      finish(id);
      return;
    }
    // Measure from the row's natural layout origin to preserve native pixel
    // rounding. Its zero-height slot rises by one row in the inverted list.
    const y = to.top - bounds.top - row.height + layout.dock - collapsed.height;
    if ((!photo && !preview && y < 0) || y + to.height > bounds.height ||
        (message.attachment && !attachmentHeight) ||
        (!photo && !emoji && !preview && to.height > from.height + attachmentHeight + 4 && from.scroll === undefined)) {
      // Virtualized, offscreen, or a wrap change with no measured scroll.
      finish(id);
      return;
    }
    const photoHeight = !message.image ? attachmentHeight : !message.body ? to.height :
      photo?.album ? stackSize(message.image, to.width).height : photoSize(message.image, to.width, true).height;
    // Only the fill grows for a timestamp. Never count it as a line of
    // text in the wrap guard, scroll range or moving glyph clip.
    const footerHeight = footer?.current?.getBoundingClientRect().height ?? 0;
    end.value = { x: to.left - bounds.left, y, width: to.width, height: to.height, photoHeight, footerHeight, quoteHeight,
      captionHeight: caption?.current?.getBoundingClientRect().height ?? 0,
      quoteX: quoteBounds ? quoteBounds.left - bounds.left : 0,
      quoteY: quoteBounds ? y + quoteBounds.top - to.top : 0,
      quoteWidth: quoteBounds?.width ?? 0 };
    destination.set({ row: row.height, dock: collapsed.height });
  }, [attachmentHeight, caption, destination, dock, emoji, end, finish, footer, from.height, from.scroll, id, insertedRow, layout.dock, message, photo, preview, quote, stage, target]);

  // Additional sends and arrivals push every earlier overlay by exactly
  // the same amount as the matching row in the inverted transcript.
  const offset = useDerivedValue(() => {
    let shift = 0;
    for (const next of newer) {
      const end = next.destination.value;
      shift += (end.row - next.receipt + end.dock - next.dock) * next.progress.value;
    }
    return shift;
  });
  const glass = useDerivedValue(() => from.glass && !emoji && !preview
    ? glassFrame(elapsed.value, from, end.value, from.glass, textInset) : null);
  const bar = flight.quote?.frame;
  // Let a single photo lift out of the field before it finishes opening.
  // Its top and trailing edge lead. Keep the caption on the moving seam
  // without changing the transcript clock or rewrapping the text.
  const singlePhoto = !!photo && !photo.album && !bar && !message.image?.kind;
  const photoFrame = (p: number, width: number, height: number) => {
    'worklet';
    if (singlePhoto) return photoFlight(p, width - thumbSize, height - thumbSize);
    const arc = Math.sin(Math.PI * p) * 3;
    return { grow: p, inset: 0, arc, lift: arc };
  };
  const moving = useAnimatedStyle(() => {
    const p = progress.value;
    const dest = end.value;
    if (emoji) {
      // Scale around the glyph center, starting at the typed character.
      // The composer capture includes 2pt of extra vertical text inset.
      const x = from.x + textInset + (typedSize - emojiFrame) / 2;
      const y = from.y - 2 + (from.height - emojiFrame) / 2;
      // Swing out under a side quote before climbing past its text.
      const beside = dest.quoteWidth > 0 && dest.quoteX + dest.quoteWidth < dest.x;
      const across = beside ? 1 - (1 - p) ** 3 : p;
      const up = beside ? p * p : p;
      return { transform: [
        { translateX: x + (dest.x - x) * across },
        { translateY: y + (dest.y - y) * up - (beside ? 0 : Math.sin(Math.PI * p) * 12) - offset.value },
        { scale: up + (1 - up) * typedSize / emojiSize },
      ] };
    }
    const height = dest.height - dest.photoHeight;
    const frame = singlePhoto ? photoFrame(p, dest.width, dest.photoHeight) : null;
    return {
      width: dest.width, height: glass.value?.textHeight ?? height - Math.max(0, height - from.height + 4) * (1 - p),
      transform: glass.value ? [
        { translateX: glass.value.textX }, { translateY: glass.value.textY - offset.value }, { scale: glass.value.scale },
      ] : [
        { translateX: from.x + (dest.x - from.x) * p + (frame?.inset ?? 0) },
        { translateY: from.y + (dest.y + dest.photoHeight - from.y) * p - (frame?.lift ?? Math.sin(Math.PI * p) * 3) - offset.value },
      ],
    };
  });
  // Three sibling layers. The fill emerges from behind the collapsed field
  // while the glyphs keep their original baseline in front of the glass.
  const shell = useAnimatedStyle(() => {
    const p = progress.value;
    const dest = end.value;
    const fullHeight = dest.height + dest.footerHeight;
    // A floating quote has its own destination beside or above the glyph.
    if (emoji && bar) return {
      width: bar.width + (dest.quoteWidth - bar.width) * p,
      transform: [
        { translateX: bar.x + (dest.quoteX - bar.x) * p },
        { translateY: bar.y + (dest.quoteY - bar.y) * p - offset.value },
      ],
    };
    // The quote and body share a single outline. Expand it upward from
    // the body edge, keeping the glyph baseline, wrap and scroll unchanged.
    if (bar) {
      const frame = glass.value;
      const t = frame?.gather ?? p;
      const scale = frame?.scale ?? 1;
      const left = frame && from.glass ? from.x - (from.glass.leading ? from.glass.space : 0) : from.x;
      const edge = frame?.y ?? thumbY + (dest.y - thumbY) * p - Math.sin(Math.PI * p) * 3;
      const header = dest.quoteHeight * t + ((frame ? from.y - 2 : thumbY) - bar.y) * (1 - t);
      const x = frame ? frame.x + (bar.x - left) * (1 - t) * scale : bar.x + (dest.x - bar.x) * p;
      const height = frame?.height ?? (from.y + from.height - thumbY) * (1 - p) + fullHeight * p;
      return {
        width: bar.width + (dest.width - bar.width) * t,
        height: header + height,
        borderBottomRightRadius: round + (tail - round) * t,
        transform: [{ translateX: x }, { translateY: edge - header * scale - offset.value }, { scale }],
      };
    }
    if (glass.value) {
      const { x, y, width, height, scale, gather } = glass.value;
      return {
        width, height, borderRadius: 20 + (round - 20) * gather,
        borderBottomRightRadius: 20 + (tail - 20) * gather,
        transform: [{ translateX: x }, { translateY: y - offset.value }, { scale }],
      };
    }
    if (attachmentHeight) {
      const height = attachmentHeight + from.height;
      return {
        width: from.width + (dest.width - from.width) * p,
        height: height + (fullHeight - height) * p,
        borderBottomRightRadius: round + (tail - round) * p,
        transform: [
          { translateX: from.x + (dest.x - from.x) * p },
          { translateY: thumbY + (dest.y - thumbY) * p - Math.sin(Math.PI * p) * 3 - offset.value },
        ],
      };
    }
    if (thumbSize) {
      // Extend the caption fill behind the photo's rounded join at handoff.
      const { grow, inset, lift } = photoFrame(p, dest.width, dest.photoHeight);
      const start = thumbY + thumbSize;
      const overlap = bottomLeftRadius * p;
      return {
        width: thumbSize + (dest.width - thumbSize) * grow,
        height: from.height + (fullHeight - dest.photoHeight - from.height) * p + overlap,
        borderTopLeftRadius: 0,
        borderTopRightRadius: 0,
        opacity: Math.min(1, p * 2),
        transform: [
          { translateX: thumbX + (dest.x - thumbX) * p + inset },
          { translateY: start + (dest.y + dest.photoHeight - start) * p - overlap - lift - offset.value },
        ],
      };
    }
    const start = from.y + from.height - 39;
    const grow = Math.min(1, p * 1.6);
    return {
      width: dest.width,
      height: 35 + (fullHeight - 35) * grow,
      borderBottomRightRadius: round + (tail - round) * p,
      transform: [
        { translateX: from.x + (dest.x - from.x) * p },
        { translateY: start + (dest.y - start) * p - (fullHeight - 35) * (grow - p) - Math.sin(Math.PI * p) * 3 - offset.value },
      ],
    };
  });
  if (emoji) return <>
    {flight.quote && <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[s.flight, shell]}>{flight.quote.content}</Animated.View>}
    <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[s.flight, moving]}>
      <EmojiGlyph emoji={emoji} />
    </Animated.View>
  </>;
  const barePhoto = !!photo && !message.body;
  const stamp = flight.time && <FlyingTime time={flight.time} media={barePhoto} progress={progress} end={end} />;
  if (preview) return <FlyingPreview flight={flight} preview={preview} end={end} offset={offset} layout={layout} stamp={stamp} content={content} />;
  return (
    <>
      {(!!message.body || !!message.attachment || !!flight.quote) && <Animated.View pointerEvents="none"
        accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[s.fill, s.mine, from.glass && s.glassOrigin, shell]}>
        {flight.quote?.content}
        {message.attachment && <AttachmentLabel info={message.attachment} outgoing save={message.attachment.kind === 'file'} />}
        {stamp}
      </Animated.View>}
      {photo && <FlyingPhoto corners={corners} photo={photo} end={end} progress={progress} offset={offset}
        photoFrame={photoFrame} stamp={barePhoto && stamp} />}
      {!!message.body && <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={[s.flight, from.glass && s.glassOrigin, moving]}>
        {(from.scroll ?? 0) > 0
          ? <ScrollingText from={from} end={end} progress={progress} glass={glass}>{messageRuns(content.parts, color)}</ScrollingText>
          : <Animated.Text style={[s.type, s.sentText, s.flyingText, s.unscrolled]}>{messageRuns(content.parts, color)}</Animated.Text>}
      </Animated.View>}
    </>
  );
}

// Reanimated subscribes every mounted mapper to its captured shared
// values, even when a style has no view. Mount only the active layers.
type Landing = { value: {
  x: number; y: number; width: number; height: number; photoHeight: number;
  quoteHeight: number; captionHeight: number; footerHeight: number;
} };

function ScrollingText({ from, end, progress, glass, children }: {
  from: Flight['from']; end: Landing; progress: SendLayout['progress'];
  glass: { value: ReturnType<typeof glassFrame> | null }; children: React.ReactNode;
}) {
  const { s } = useMessageStyles();
  // Grow the clip from the visible slice of a scrollable draft. Keep the
  // entire body laid out at its final width while revealing the other lines.
  const scroll = useAnimatedStyle(() => {
    const range = Math.max(0, end.value.height - end.value.photoHeight - from.height + 4);
    const offset = Math.min(range, Math.max(0, from.scroll ?? 0));
    return { transform: [{ translateY: -offset * (1 - (glass.value?.lift ?? progress.value)) }] };
  });
  return <Animated.Text style={[s.type, s.sentText, s.flyingText, scroll]}>{children}</Animated.Text>;
}

function FlyingPhoto({ corners, photo, end, progress, offset, photoFrame, stamp }: {
  corners: ReturnType<typeof mediaCorners>; photo: NonNullable<Flight['photo']>; end: Landing;
  progress: SendLayout['progress']; offset: { value: number }; stamp: React.ReactNode;
  photoFrame: (p: number, width: number, height: number) => ReturnType<typeof photoFlight>;
}) {
  const { s } = useMessageStyles();
  const { x: thumbX, y: thumbY, size: thumbSize } = photo;
  const { top: topRadius, left: bottomLeftRadius, right: bottomRightRadius } = corners;
  const image = useAnimatedStyle(() => {
    const p = progress.value;
    const dest = end.value;
    const { grow, inset, arc } = photoFrame(p, dest.width, dest.photoHeight);
    // Match both the outer clip and the inner joins at handoff.
    const top = thumbnail + (topRadius - thumbnail) * p;
    return {
      width: thumbSize + (dest.width - thumbSize) * grow,
      height: thumbSize + (dest.photoHeight - thumbSize) * grow,
      borderTopLeftRadius: top,
      borderTopRightRadius: top,
      borderBottomLeftRadius: thumbnail + (bottomLeftRadius - thumbnail) * p,
      borderBottomRightRadius: thumbnail + (bottomRightRadius - thumbnail) * p,
      transform: [
        { translateX: thumbX + (dest.x - thumbX) * p + inset },
        { translateY: thumbY + (dest.y - thumbY) * p - arc - offset.value },
      ],
    };
  });
  return <Animated.View pointerEvents="none" style={[s.flight, image]}>
    {/* Use the composer's memory cache and keep the thumbnail visible from frame one. */}
    <Image source={photo.uri} accessible={false} contentFit="cover" cachePolicy="memory"
      transition={0} style={StyleSheet.absoluteFill} />
    {stamp}
  </Animated.View>;
}

function FlyingPreview({ flight, preview, end, offset, layout, stamp, content }: {
  flight: Flight; preview: NonNullable<Flight['preview']>; end: Landing; offset: { value: number };
  layout: SendLayout; stamp: React.ReactNode; content: ReturnType<typeof useMessageContent>;
}) {
  const { s, color } = useMessageStyles();
  const { message } = flight;
  const { destination, progress } = layout;
  const captionAfter = !!linkCaption(content)?.after;
  const link = useDerivedValue(() => linkFlight(preview, end.value, progress.value));
  const card = useAnimatedStyle(() => {
    const frame = link.value;
    if (!frame) return {};
    return {
      width: frame.width, height: frame.height,
      borderBottomRightRadius: round + (tail - round) * progress.value,
      transform: [{ translateX: frame.x }, { translateY: frame.y - offset.value }, { scale: frame.scale }],
    };
  });
  // A send from a compact preview can start shorter than the artwork.
  // Reveal upward from the host line, never through a blank rectangle.
  const body = useDerivedValue(() => {
    const frame = link.value;
    if (!frame) return;
    const dest = end.value;
    const height = frame.height - dest.quoteHeight - progress.value * dest.footerHeight;
    return captionFlight(height, dest.height, dest.captionHeight, progress.value, captionAfter);
  });
  const cardBody = useAnimatedStyle(() => body.value ? { height: body.value.height } : {});
  // Fabric may present the overlay one frame before measuring the target.
  // The trailing caption must not push the host off a compact card then.
  const alignCard = useAnimatedStyle(() => ({
    transform: [{ translateY: captionAfter && !destination.value.row ? 8 : body.value?.shift ?? 0 }],
  }));
  const revealCaption = useAnimatedStyle(() => {
    const portion = body.value?.portion ?? 0;
    return { display: captionAfter && !destination.value.row ? 'none' : 'flex',
      opacity: Math.max(0, Math.min(1, (portion - 0.55) / 0.4)), transform: [{ scale: portion }] };
  });
  return <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[s.flight, s.mine, s.glassOrigin, card]}>
    {flight.quote?.content}
    <Animated.View style={[s.linkBody, cardBody]}>
      <Animated.View style={[s.bubble, alignCard]}>
        <MessageText content={content} colors={color} style={[s.type, s.sentText]} outgoing moving
          flushArtwork={!message.replyTo}
          wrapText={text => <Animated.View style={[captionAfter ? s.glassOrigin : s.linkCaption, revealCaption]}>{text}</Animated.View>}
          mapPin={content.card?.map && <SymbolView name="mappin.and.ellipse" size={14} tintColor={color.primaryHover} />} />
      </Animated.View>
    </Animated.View>
    {stamp}
  </Animated.View>;
}

function FlyingTime({ time, media, progress, end }: {
  time: string; media: boolean; progress: SendLayout['progress']; end: { value: { width: number; height: number } };
}) {
  const { s } = useMessageStyles();
  const fade = useAnimatedStyle(() => ({
    opacity: media && !fitsTimePlate(end.value) ? 0 : Math.max(0, (progress.value - 0.75) * 4),
  }));
  return <Animated.View style={[s.flyingTime, fade]}>
    <BubbleTime time={time} outgoing media={media} />
  </Animated.View>;
}

export const useMessageStyles = themedStyles(({ color }) => StyleSheet.create({
  time: { fontSize: 11, fontVariant: ['tabular-nums'], textAlign: 'right', includeFontPadding: false },
  footer: { paddingHorizontal: 12, paddingBottom: 6 },
  plate: { position: 'absolute', bottom: 6, right: 8, maxWidth: timePlateWidth,
    paddingHorizontal: 6, paddingVertical: 2, borderRadius: 12, backgroundColor: mediaControl.fill },
  flyingTime: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end' },
  emoji: { width: emojiFrame, height: emojiFrame, lineHeight: emojiFrame, textAlign: 'center',
    includeFontPadding: false, fontSize: emojiSize, color: color.text },
  emojiMatch: { backgroundColor: messageMatch.backgroundColor, borderRadius: round },
  type: { fontSize: textSize, lineHeight: 21, includeFontPadding: false, color: color.text },
  bubble: { paddingHorizontal: textInset, paddingVertical: 7 },
  mine: { backgroundColor: color.outgoing, borderRadius: round, borderBottomRightRadius: tail },
  theirs: { backgroundColor: color.surface, borderRadius: round, borderBottomLeftRadius: tail },
  sentText: { color: color.onOutgoing },
  fill: { zIndex: 1, position: 'absolute', top: 0, left: 0 },
  glassOrigin: { transformOrigin: 'left top' },
  flight: { zIndex: 3, position: 'absolute', overflow: 'hidden', top: 0, left: 0 },
  linkBody: { justifyContent: 'flex-end', overflow: 'hidden' },
  linkCaption: { transformOrigin: 'left bottom' },
  flyingText: { position: 'absolute', top: 7, left: textInset, right: textInset },
  unscrolled: { transform: [{ translateY: 0 }] },
  input: { flex: 1, minHeight: 39, maxHeight: 144,
    borderRadius: 20, paddingHorizontal: textInset, paddingTop: 9, paddingBottom: 9 },
}));
