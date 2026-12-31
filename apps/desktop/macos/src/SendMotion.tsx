import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Image, Platform, requireNativeComponent, StyleSheet, Text, TextInput, UIManager, View, type ViewProps } from 'react-native';

import { albumKey } from '../../../mobile/albums';
import { largeEmoji } from '../../../mobile/largeEmoji';
import { MessageText, useMessageContent } from '../../../mobile/links/MessageText';
import { photoJoinRadius, photoSize } from '../../../mobile/MessagePhoto';
import type { Message } from '../../../mobile/model';
import { glassDuration } from '../../../mobile/screens/glassFlight';
import { startsNewDay } from '../../../mobile/transcriptDates';
import { linkFlightDuration, photoFlightDuration, photoFlightFrames, sendDateOpacity } from '../../shared/sendMotion';
import { GlassText, makeGlassFlight } from './GlassText';
import { useColors } from './ui';
import { BubbleTime, fitsClock } from './BubbleTime';
import { stackSize } from './PhotoStack';
import { bubbleInsets, composerHeight, replyOrigin, textMetrics } from '../../shared/transcript';

// Older Mac runtimes can still receive the JS update before the native view.
const FlightPhoto = UIManager.hasViewManagerConfig('PepperFlightPhoto')
  ? requireNativeComponent<ViewProps & { uri: string }>('PepperFlightPhoto') : undefined;

export const listGap = 5;

export const emojiFrame = 108;
const emojiSize = 92;
export const emojiQuoteInsets = { paddingHorizontal: 9, paddingVertical: 6, borderRadius: 11 };

export function EmojiQuoteBackground({ opacity }: { opacity?: Animated.Value }) {
  const c = useColors();
  const radius = { borderRadius: emojiQuoteInsets.borderRadius };
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, radius, { backgroundColor: c.surface, opacity }]}>
    <View style={[StyleSheet.absoluteFill, radius, { backgroundColor: c.primary, opacity: 0.06 }]} />
  </Animated.View>;
}

// Use identical native text metrics during the flight and after handoff.
// Let AppKit position color glyphs on their own baseline.
export function EmojiGlyph({ value, highlighted }: { value: string; highlighted?: boolean }) {
  const c = useColors();
  // Let the message own hit testing and Copy, even over the native glyph.
  return <View pointerEvents="none" style={{ width: emojiFrame, height: emojiFrame, alignItems: 'center', justifyContent: 'center',
    backgroundColor: highlighted ? '#FFD86A' : undefined, borderRadius: 15 }}>
    <Text selectable={false} numberOfLines={1} adjustsFontSizeToFit allowFontScaling={false}
      style={{ fontSize: emojiSize, color: c.text }}>{value}</Text>
  </View>;
}

type Box = { left: number; top: number; width: number; height: number };
type Destination = { linkText: React.RefObject<View | null>; row: React.RefObject<View | null>; bubble: React.RefObject<View | null>; caption: React.RefObject<View | null> };
export type SendDateMotion = { opacity: Animated.Value; translateY: Animated.AnimatedInterpolation<number> };
type Flight = {
  date?: SendDateMotion;
  link?: Box; atOrigin?: boolean;
  glass?: ReturnType<typeof makeGlassFlight>; stack: boolean; singlePhoto: boolean;
  emoji?: { value: string; receipt: Animated.AnimatedInterpolation<number>; quote?: React.RefObject<View | null> };
  message: Message; stage: Box; from: Box; reply?: Box; thumbnail?: Box; uri?: string;
  previous?: { key: string; row: View; height: number };
  retiringReceipt?: { key: string; height: Animated.AnimatedInterpolation<number> };
  footerHeight: number;
  remaining: React.RefObject<number>;
  measure: () => void;
  to?: Box & { caption: number; linkText: number; captionInset: number; lift: number; quote?: Box };
  offset: number; typingHeight: number; progress: Animated.Value; lift: Animated.AnimatedInterpolation<number>; target: Destination;
};

export function useSendMotion(inset: number, latest: Message | undefined, live: boolean, latestOutgoing?: Message) {
  const stage = useRef<View>(null);
  const tail = useRef<View>(null);
  const receipt = useRef<View>(null);
  const link = useRef<View>(null);
  const thumbnail = useRef<View>(null);
  const reply = useRef<View>(null);
  const scroll = useRef(0);
  const [opaque, setOpaque] = useState(true);
  const [reduce, setReduce] = useState(true);
  const liquid = !opaque && !reduce && parseInt(String(Platform.Version), 10) >= 26;
  const [pending, setFlight] = useState<Flight>();
  // A virtualized target may never mount after a navigation, deletion
  // or incoming message. Only the current live tail can own a flight.
  const flight = pending && live && !reduce && !(pending.glass && opaque) && latest && albumKey(latest) === albumKey(pending.message)
    ? pending : undefined;
  useLayoutEffect(() => {
    if (pending && !flight) setFlight(undefined);
  }, [pending, flight]);
  // AppKit may mount an animated transform one commit after making the
  // row visible. Commit plain numbers at the origin before the first tick.
  useLayoutEffect(() => {
    if (!flight?.atOrigin) return;
    const frame = requestAnimationFrame(() => setFlight(current => current === flight
      ? { ...current, atOrigin: false } : current));
    return () => cancelAnimationFrame(frame);
  }, [flight]);
  useEffect(() => {
    let live = true;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduce(value); }, () => {});
    const transparency = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setOpaque);
    AccessibilityInfo.isReduceTransparencyEnabled().then(value => { if (live) setOpaque(value); }, () => {});
    return () => { live = false; sub.remove(); transparency.remove(); };
  }, []);

  function launch(field: TextInput | null, message: Message, { footerHeight, typingHeight, uri, stack, singlePhoto }: {
    footerHeight: number; typingHeight: number; uri?: string; stack: boolean; singlePhoto: boolean;
  }) {
    const bounds = stage.current?.getBoundingClientRect();
    const from = field?.getBoundingClientRect();
    if (reduce || !bounds?.width || !from?.width || !message) return;
    // During a rapid send the previous tail still owns its flight ref.
    const row = tail.current ?? flight?.target.row.current;
    if (latest && !row) return;
    const carry = flight?.remaining.current ?? 0;
    const remaining = { current: carry };
    const progress = new Animated.Value(0);
    const lift = (distance: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] });
    // The tail delta already includes a disappearing receipt on the last
    // row. Above intervening replies, retire it at its own position instead.
    const height = latestOutgoing !== latest && receipt.current?.getBoundingClientRect().height;
    const emoji = largeEmoji(message);
    const origin = message.replyTo && reply.current?.getBoundingClientRect();
    if (emoji && message.replyTo && !origin?.width) return;
    const card = (message.linkPreview || message.previewPending) && link.current?.getBoundingClientRect();
    if ((message.linkPreview || message.previewPending) && !card?.height) return;
    const next: Flight = {
      link: card,
      emoji: emoji ? {
        value: emoji, quote: message.replyTo ? React.createRef<View>() : undefined,
        receipt: progress.interpolate({ inputRange: [0.75, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
      } : undefined,
      glass: liquid && !emoji && !card &&
        !message.image && !message.attachment && !message.replyTo && message.body
        ? makeGlassFlight(progress, from.height) : undefined,
      message, stage: bounds, from, offset: scroll.current, typingHeight, stack, singlePhoto,
      previous: latest && row ? { key: albumKey(latest), row, height: row.getBoundingClientRect().height } : undefined,
      retiringReceipt: latestOutgoing && height ? { key: albumKey(latestOutgoing), height: lift(height) } : undefined,
      footerHeight, remaining,
      reply: origin,
      thumbnail: thumbnail.current?.getBoundingClientRect(),
      uri,
      progress, lift: lift(carry),
      target: { linkText: React.createRef(), row: React.createRef(), bubble: React.createRef(), caption: React.createRef() },
      date: startsNewDay(latest?.createdAt, message.createdAt)
        ? { opacity: new Animated.Value(0), translateY: lift(-carry) } : undefined,
      measure() {
        const to = destination(next, inset, carry);
        if (to) remaining.current = to.lift;
        // Release both rows and install the inverse translation in the
        // same commit. Never render the final scroll position on its own.
        // The list carries the old messages up, but the new date belongs
        // at its final position from the first visible frame.
        const date = next.date && to ? { ...next.date, translateY: lift(-to.lift) } : undefined;
        const measured = to && { ...next, to, lift: lift(to.lift), date, atOrigin: !!next.link };
        setFlight(current => current === next ? measured : current);
      },
    };
    setFlight(next);
  }

  return { stage, link, tail, receipt, thumbnail, reply, scroll, flight, reduce, liquid, launch, stop: () => setFlight(undefined) };
}

// The list already owns the card, including decoded artwork. Animate that
// exact row from the measured draft, compensating for the list's own rise.
export function linkTransform({ link, to, stage, progress, atOrigin }: Flight) {
  if (!link || !to) return;
  const settle = (a: number, b = 0) => atOrigin ? a : progress.interpolate({ inputRange: [0, 1], outputRange: [a, b] });
  const cardHeight = Math.max(1, to.height - to.linkText);
  return {
    // Exchange the hidden caption for equal space below the bubble so its
    // growth never changes the list height or the position of earlier rows.
    marginBottom: to.linkText ? settle(to.linkText) : undefined,
    // Outgoing bubbles live in a row-reverse Yoga container.
    left: settle(to.left + stage.left - link.left + (to.width - link.width) / 2),
    top: settle(link.top - stage.top - to.top - to.lift + (link.height - cardHeight) / 2),
    transform: [
      { scaleX: settle(link.width / to.width, 1) },
      { scaleY: settle(link.height / cardHeight, 1) },
    ],
  };
}

// Let the actual transcript caption unfold beside the moving artwork.
// It stays at its final line width and never scales into the picture.
export function linkTextFrame({ target, progress, atOrigin, to }: Flight, text: React.ReactElement) {
  return <Animated.View ref={target.linkText} style={to && {
    overflow: 'hidden',
    height: atOrigin ? 0 : progress.interpolate({ inputRange: [0, 1], outputRange: [0, to.linkText] }),
    opacity: atOrigin ? 0 : progress.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 0, 1] }),
  }}>{text}</Animated.View>;
}

export function SendRow({ moving, reserveHeight, tail, children }: {
  moving?: Flight; reserveHeight?: number; tail?: React.RefObject<View | null>; children: React.ReactNode;
}) {
  // Keep the old footprint until the new cell itself can measure its
  // natural content, even when FlatList mounts it on a later pass.
  useLayoutEffect(() => {
    if (moving && !moving.to) moving.measure();
  }, [moving]);
  const height = moving && !moving.to ? 0 : reserveHeight;
  return <View style={{ height }}>
    <View ref={moving?.target.row ?? tail} style={height !== undefined &&
      { position: 'absolute', top: 0, left: 0, right: 0 }}>{children}</View>
  </View>;
}

function destination({ target, stage, typingHeight, previous, footerHeight, emoji }: Flight, inset: number, carry: number) {
  const row = target.row.current?.getBoundingClientRect();
  const bubble = target.bubble.current?.getBoundingClientRect();
  if (!row?.height || !bubble?.width || !bubble.height) return;
  // All distances are local to the bottom of the list. AppKit may still
  // be pinning the viewport, so avoid absolute screen-space row positions.
  const footer = inset + composerHeight;
  const top = stage.height - footer - listGap - typingHeight - (row.bottom - bubble.top);
  if (top < 0) return;
  const text = target.caption.current?.getBoundingClientRect();
  const caption = text?.height ?? 0;
  // Measure the text independently of the optional time below it. The
  // bubble grows to include the footer, but the flying text must not.
  const captionInset = text ? bubble.bottom - text.bottom : bubbleInsets.paddingVertical;
  // Measure the actual receipt, grouping and composer changes, including
  // multiline drafts and reply headers, instead of inferring them from text.
  const height = previous?.row.getBoundingClientRect().height;
  const delta = previous && height ? height - previous.height : 0;
  const lift = carry + row.height + delta + footer - footerHeight;
  // A floating quote can sit to the left of the glyph or above it. Aim
  // each layer at its own measured frame, independent of the row layout.
  const quote = emoji?.quote?.current?.getBoundingClientRect();
  if (emoji && (!text?.width || (emoji.quote && !quote?.width))) return;
  const frame = (box: Box) => ({ left: box.left - stage.left, top: top + (box.top - bubble.top),
    width: box.width, height: box.height });
  const linkText = target.linkText.current?.getBoundingClientRect().height ?? 0;
  return { caption, linkText, captionInset, ...frame(emoji && text ? text : bubble), quote: quote && frame(quote), lift };
}

export function SendingBubble({ flight, photoWidth, finish, children, quote, draftGrowth, showTimestamps }: {
  flight: Flight; photoWidth: number; finish: () => void; children?: React.ReactNode; quote?: React.ReactNode;
  draftGrowth?: number; showTimestamps: boolean;
}) {
  const { message, stage, from, offset, thumbnail, uri, progress, remaining, to, glass, date } = flight;
  const c = useColors();
  const content = useMessageContent(message);
  const settle = React.useEffectEvent(finish);
  const singlePhoto = flight.singlePhoto && !!thumbnail && !!uri;

  useLayoutEffect(() => {
    if (!to) return;
    // Start the clock only after the moving layers have mounted at the
    // composer. A slow list commit must not consume the first part of the flight.
    const text = !message.image && !message.attachment;
    const easing = text ? Easing.bezier(0.28, 0, 0.18, 1) : Easing.bezier(0.24, 0.47, 0.23, 1);
    const travel = singlePhoto ? photoFlightDuration : flight.link ? linkFlightDuration : 290;
    const duration = glass ? glassDuration : travel;
    const distance = to.lift;
    let previous: number | undefined;
    let elapsed = 0;
    function tick() {
      const now = performance.now();
      // Anchor to a display tick. The first callback can itself be late.
      if (previous !== undefined) elapsed += Math.min(now - previous, elapsed === 0 ? 1000 / 60 : 32);
      previous = now;
      const fraction = easing(Math.min(1, elapsed / travel));
      remaining.current = distance * (1 - fraction);
      progress.setValue(fraction);
      date?.opacity.setValue(sendDateOpacity(elapsed, duration));
      glass?.elapsed.setValue(Math.min(duration, elapsed));
      if (elapsed < duration) frame = requestAnimationFrame(tick);
      else settle();
    }
    let frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [to, progress, remaining, message, glass, date, singlePhoto]);

  if (flight.link) return null;
  const x = from.left - stage.left;
  const y = from.top - stage.top;
  const { paddingHorizontal: dx, paddingVertical: dy } = bubbleInsets;
  const draftHeight = from.height - 16;
  const move = (start: number, end: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [start, end] });
  // The reply is already visible above the editor when Return is pressed.
  // Keep its own origin, including when the draft has scrolled or has media.
  const reply = flight.reply && replyOrigin(flight.reply, stage);
  if (flight.emoji) {
    // Hold the glyph at the editor's insertion point until its row is
    // measured. Translate and scale a single, full-resolution text layer.
    const left = x + dx + textMetrics.fontSize / 2 - emojiFrame / 2;
    const top = y + 8 + (textMetrics.lineHeight - emojiFrame) / 2 - offset;
    const scale = textMetrics.fontSize / emojiSize;
    const rise = (to?.top ?? top) - top;
    const dxToGlyph = (to?.left ?? left) - left;
    // As on mobile, pass under the side quote before rising to its right.
    const beside = to?.quote && to.quote.left + to.quote.width < to.left;
    const up = beside ? Animated.multiply(progress, progress) : progress;
    const rest = Animated.subtract(1, progress);
    const across = beside ? Animated.subtract(1, Animated.multiply(Animated.multiply(rest, rest), rest)) : progress;
    const { paddingHorizontal, paddingVertical } = emojiQuoteInsets;
    const origin = reply && { left: reply.left - paddingHorizontal, top: reply.top - paddingVertical,
      width: reply.width + 2 * paddingHorizontal };
    return <>
      {origin && <Animated.View pointerEvents="none" accessibilityElementsHidden style={{
        position: 'absolute', zIndex: 3, ...emojiQuoteInsets,
        left: move(origin.left, to?.quote?.left ?? origin.left),
        top: move(origin.top, to?.quote?.top ?? origin.top),
        width: move(origin.width, to?.quote?.width ?? origin.width),
      }}><EmojiQuoteBackground opacity={progress} />{quote}</Animated.View>}
      <Animated.View pointerEvents="none" accessibilityElementsHidden style={{
        position: 'absolute', zIndex: 3, left, top, width: emojiFrame, height: emojiFrame,
        transform: [
          { translateX: Animated.multiply(across, dxToGlyph) },
          { translateY: beside ? Animated.multiply(up, rise) : progress.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1],
            outputRange: [0, rise * 0.25 - 9, rise * 0.5 - 12, rise * 0.75 - 9, rise] }) },
          { scale: up.interpolate({ inputRange: [0, 1], outputRange: [scale, 1] }) },
        ],
      }}><EmojiGlyph value={flight.emoji.value} /></Animated.View>
    </>;
  }
  const photo = flight.stack ? stackSize(message, photoWidth) :
    message.image && photoSize(message.image, photoWidth, !!message.body || !!message.replyTo);
  if (!to) {
    // Keep the draft visible across a deferred list mount.
    return <View pointerEvents="none" accessibilityElementsHidden style={[StyleSheet.absoluteFill, { zIndex: 3 }]}>
      {photo && thumbnail && uri && <Image source={{ uri }} resizeMode="cover" style={{
        position: 'absolute', top: thumbnail.top - stage.top, left: thumbnail.left - stage.left,
        width: thumbnail.width, height: thumbnail.height, borderRadius: 12,
      }} />}
      {reply && <View style={{ position: 'absolute', ...reply }}>{quote}</View>}
      <View style={{ position: 'absolute', top: y + 8, left: x + dx,
        width: (flight.stack && photo ? photo.width : message.image ? photoWidth : from.width) - 2 * dx,
        height: draftHeight, overflow: 'hidden' }}>
        <View style={{ top: -offset }}>
          <MessageText content={content} colors={c} desktop style={[textMetrics, { color: c.text }]} />
        </View>
      </View>
    </View>;
  }
  if (glass) return <GlassText elapsed={glass.elapsed} progress={progress} from={{ x, y, width: from.width, height: from.height }}
    to={to} draftGrowth={draftGrowth} offset={offset} content={content} time={showTimestamps ? message.createdAt : undefined} />;

  const origin = photo && thumbnail;
  const join = message.image?.kind ? 0 : photoJoinRadius;
  const shellY = origin ? origin.top - stage.top + origin.height : reply ? reply.top - dy : y + from.height - composerHeight;
  const captionInset = showTimestamps ? to.captionInset : dy;
  const shellHeight = photo ? (to.caption ? to.caption + dy + captionInset : 0) : to.height;
  const shellTop = to.top + to.height - shellHeight;
  const photoTop = shellTop - (photo?.height ?? 0);
  // Sample the same curve for every layer. The caption follows the bottom
  // edge while the leading edge of the photo starts moving before it grows.
  const samples = singlePhoto && origin && photo && photoFlightFrames(to.width - origin.width, photo.height - origin.height);
  function travel(start: number, end: number, path: 'grow' | 'left' | 'top' | 'seam' | 'bottom') {
    if (!samples) return move(start, end);
    return progress.interpolate({
      inputRange: samples.map(frame => frame.p),
      outputRange: samples.map(({ p, grow, arc, inset, lift }) => {
        const offset = path === 'left' ? inset : path === 'top' ? -arc : path === 'seam' ? -lift : path === 'bottom' ? lift : 0;
        return start + (end - start) * (path === 'grow' ? grow : p) + offset;
      }),
    });
  }
  const left = travel(origin ? origin.left - stage.left : x, to.left, 'left');
  const shellWidth = travel(origin?.width ?? to.width, to.width, 'grow');
  const width = to.width - 2 * dx;
  const fade = progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0.92, 1] });

  const clockOpacity = showTimestamps && progress.interpolate({
    inputRange: [0.75, 1], outputRange: [0, 1], extrapolate: 'clamp',
  });

  // Keep the text at its final line width for every frame. The shell travels
  // behind the glass, while the visible portion of the draft lifts above it.
  return <>
    {(!photo || !!to.caption) && <Animated.View pointerEvents="none" style={{
      position: 'absolute', zIndex: 1, backgroundColor: c.outgoing,
      borderRadius: photo ? 0 : 15, borderBottomLeftRadius: 15, borderBottomRightRadius: move(15, 5),
      width: shellWidth, height: move(y + from.height - shellY, shellHeight), opacity: fade,
      left, top: travel(shellY, shellTop, 'seam') }} />}
    <View accessibilityElementsHidden pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 3 }]}>
      {photo && thumbnail && uri && <Animated.View style={{
        position: 'absolute', overflow: 'hidden', backgroundColor: quote || to.caption ? c.outgoing : 'transparent',
        borderRadius: move(12, quote ? 0 : 15),
        borderBottomLeftRadius: move(12, to.caption ? 0 : 15), borderBottomRightRadius: move(12, to.caption ? 0 : 5),
        width: shellWidth, height: travel(thumbnail.height, photo.height, 'grow'),
        left, top: travel(thumbnail.top - stage.top, photoTop, 'top'),
      }}>
        <View style={[StyleSheet.absoluteFill, {
          overflow: 'hidden',
          borderTopLeftRadius: quote ? join : 0, borderTopRightRadius: quote ? join : 0,
          borderBottomLeftRadius: to.caption ? join : 0, borderBottomRightRadius: to.caption ? join : 0,
        }]}>
          {FlightPhoto ? <FlightPhoto uri={uri} style={StyleSheet.absoluteFill} />
            : <Image source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} />}
          {clockOpacity && !message.body && fitsClock(photo) &&
            <Animated.View style={[StyleSheet.absoluteFill, { opacity: clockOpacity }]}>
              <BubbleTime createdAt={message.createdAt} mine media />
            </Animated.View>}
        </View>
      </Animated.View>}
      {(quote || children) && <Animated.View style={{
        ...bubbleInsets, position: 'absolute', left: move(reply ? reply.left - dx : x, to.left),
        top: move(reply ? reply.top - dy : shellY, to.top),
        width: reply ? move(reply.width + 2 * dx, to.width) : to.width,
      }}>
        {photo && <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.outgoing,
          borderTopLeftRadius: 15, borderTopRightRadius: 15, opacity: fade }]} />}
        {quote}
        {children && <Animated.View style={{ opacity: fade }}>{children}</Animated.View>}
      </Animated.View>}
      {!!message.body && <Animated.View style={{
        position: 'absolute', overflow: 'hidden', width,
        left: travel(x + dx, to.left + dx, 'left'),
        bottom: travel(stage.height - y - from.height + 8, stage.height - to.top - to.height + captionInset, 'bottom'),
        height: move(draftHeight, to.caption),
      }}>
        <Animated.View style={{ position: 'absolute', width, bottom: 0,
          transform: [{ translateY: move(Math.max(0, to.caption - draftHeight - offset), 0) }] }}>
          <MessageText content={content} colors={c} desktop style={[textMetrics, { color: c.onOutgoing }]} />
        </Animated.View>
      </Animated.View>}
      {clockOpacity && (!photo || !!message.body) && <Animated.View style={{
        position: 'absolute', width: to.width, left: travel(x, to.left, 'left'),
        bottom: travel(stage.height - y - from.height, stage.height - to.top - to.height, 'bottom'),
        paddingHorizontal: dx, paddingBottom: dy, opacity: clockOpacity,
      }}><BubbleTime createdAt={message.createdAt} mine /></Animated.View>}
    </View>
  </>;
}
