import { useSearchActions, type PublishSearchActions } from '../../shared/searchActions';
import { botAudience, botMediaError, botVoiceComposer, botVoiceEditorSize, deliveryCaption } from '../../shared/botContacts';
import { closeGap, DeletionMotion } from '../../shared/deletionMotion';
import { BotIntro, BotNotice } from '../../shared/native/Bots';
import { botSendError, canReactToMessage, canSendBotPhoto, canSendBotVoice } from '../../../mobile/bots';
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, Clipboard, DeviceEventEmitter, Easing, Image, NativeModules, Pressable, requireNativeComponent, ScrollView, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type ScrollViewProps, type ViewProps } from 'react-native';


import { albumCaption, albumKey, albumContains, albumReadIds, isAlbumPhoto, pendingAlbum, type AlbumRow } from '../../../mobile/albums';
import { PhotoStack, stackSize, stackWidth } from './PhotoStack';
import { RowCheck, Selection, SelectionBar, SelectionTitle, useChatSelection, useSelectionMotion } from './SelectionBar';
import { galleryKey, hasChatMessage, inConversation } from '../../../mobile/mediaGallery';
import { canForward } from '../../../mobile/forwarding';
import { groupRun, mineReactions, peerId, reactionPills, showGroupAuthor } from '../../../mobile/groups';
import { reactionPillHeight, ReactionPills } from '../../../mobile/ReactionPills';
import { renderPhoto, usePhotoGallery } from './PhotoGallery';
import { photoQuote, photoQuoteSize, photoReplyTarget } from '../../shared/photoReply';
import { stillPhotoURI } from '../../shared/livePhoto';
import { gifQuery, useInlineGif } from '../../../mobile/inlineGif';
import { MediaInView, MessageClip } from './Clips';
import { editMentions, insertMention, type MentionChoice } from '../../../mobile/mentions';
import { MentionPanel } from '../../shared/native/MentionPanel';
import { ComposerContext, editTitle, MessagePreview } from '../../shared/native/ComposerContext';
import { useTranscriptTimes } from '../../shared/native/TranscriptTimes';
import { useMentionPicker } from '../../shared/useMentionPicker';
import { useEmojiPicker } from '../../shared/useEmojiPicker';
import { emojiStripHeight, emoticonSend, insertEmoji } from '../../shared/emoji';
import { rememberSelection, restoredSelection } from '../../shared/draftSelection';
import { selectionChanged, textChanged, type ComposerInput } from './composerEmoticons';
import { EmojiStrip } from './EmojiStrip';
import { editorText, mentionKeys, MentionProfile } from './Mentions';
import { GifPanel } from './GifPanel';
import { ProfileTransition } from './ProfileTransition';
import { Glass, GlassBezel, GlassButton } from './Glass';
import { glassEditorHeight } from './GlassText';
import { linkTextFrame, linkTransform, emojiFrame, EmojiGlyph, EmojiQuoteBackground, emojiQuoteInsets, listGap, SendingBubble, SendRow,
  useSendMotion, type SendDateMotion } from './SendMotion';
import { emojiReplyLayout, largeEmoji } from '../../../mobile/largeEmoji';
import { DateHeaders, DaySeparator, type DateHandle } from '../../shared/native/DateHeaders';
import { appRoute, tabHeight, withBotCards, type BotDestination, type ChatEvent, type Timeline } from '../../shared/botSurfaces';
import { useBotApp, useBotKeyboard } from '../../shared/useBotApp';
import { AppPage, BotPanel, BotKeys, BotCard, KeyboardButton, Surface } from './BotApp';
import { callEventHeight } from '../../shared/callDisplay';
import { useCallProbe, useCallTimeline } from '../../shared/useCalls';
import { CallButton, ToolbarActions, toolbarCircle } from './ChatToolbar';
import { chatToolbar, type SidebarAction, avatarGutter, avatarSize, bubbleInsets, emptyNotice, compactChat, composerHeight, gifPanel, jumpThreshold, maxPhotoWidth, maxTextBubble, receiptPlacement, savingClockSize, savingClockStyle, sendSlot, textMetrics, wideChat } from '../../shared/transcript';
import { portraitRange } from '../../../mobile/portraitMotion';
import { continuationGap, PortraitButton, PortraitStage } from '../../shared/native/PortraitButton';
import { canSaveRevision, gifShortcut, hasContent, photoStack, sendDraft, type Draft } from '../../shared/composer';
import { reportUpdateWork } from './updateGuard';
import { useDesktopDraft } from '../../shared/useDesktopDraft';
import { canAnimateToLatest, jumpOffset, messageLift, observedPage, readableRow, restoreOffset, rebaseTranscript, transcriptMetrics, transcriptRange } from '../../shared/layout';
import { readWindow } from '../../../mobile/readWindow';
import { startsNewDay } from '../../../mobile/transcriptDates';
import { jumpToLatestLabel } from '../../../mobile/jumpToLatest';
import { ChatBackBadge } from '../../../mobile/ChatBackBadge';
import { ConversationStatus } from './ConnectionHint';
import { useConversationTitle } from '../../../mobile/useConnectionTitle';
import { useChat, useReactionReceipts } from '../../../mobile/chatContext';
import { messageCopy, messageLinkRanges } from '../../shared/messageCopy';
import { messageLocation, staticLocationBody } from '../../../mobile/location';
import { LocationCard, MapPreviewsEnabled } from './Location';
import { useConversationHistory } from '../../../mobile/useConversationHistory';
import { useArrivalDivider } from '../../../mobile/useArrivalDivider';
import { matchRange } from '../../../mobile/useChatSearch';
import { useComposerTyping } from '../../../mobile/useComposerTyping';
import { MessagePhoto, photoSize, usePhotoSource } from '../../../mobile/MessagePhoto';
import { TypingIndicator, typingBubbleHeight } from '../../../mobile/TypingBubble';
import { contactOnline, contactTyping, defaultQuickReactions, deletionMode, type ChatAttachment, type ChatImage, type Mention, type Message, type MessageRef, type Person } from '../../../mobile/model';
import { OnlineDot } from '../../../mobile/OnlineDot';
import { AttachmentContents, AttachmentRow, DraftAttachment } from './AttachmentRow';
import { discardDraft } from './attachmentIO';
import { withCopyMedia } from './receivedVideo';
import { VoiceRecordIcon } from '../../../mobile/VoiceRecordIcon';
import { useVoiceTranscriptChoice } from '../../../mobile/voiceTranscriptSettings';
import { useAttachmentComposer, VoiceRecorder } from './AttachmentComposer';
import { pendingUpload, UploadBadge } from '../../../mobile/TransferProgress';
import { canDiscardFailed, readReceiptTime, receiptFor } from '../../../mobile/receipt';
import { SendingClock } from '../../../mobile/SendingClock';
import { receiptPrefix, receiptRow } from '../../../mobile/receiptRow';
import { BubbleTime, fitsClock, mediaClockWidth, time } from './BubbleTime';
import { useShowTimestamps } from '../../../mobile/showTimestamps';
import { draftPoster, DraftPhotos, PhotoDropFeedback, usePhotoAttachments } from './DraftPhotos';
import type { QualityChoice, QualityRequest } from './DraftQuality';
import { CopyCode } from '../../../mobile/links/CodeCopy';
import { activateRun, CodeClipboard, MessageText, useMessageContent } from '../../../mobile/links/MessageText';
import { useComposerPreview } from '../../../mobile/links/useComposerPreview';
import { DraftLink, LinkSlot } from './DraftLink';
import { isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { Avatar, Button, Glyph, MacPressable, MenuAnchor, Note, OverlayScroller, s, useColors } from './ui';

export type { Draft };
export type ReadingPosition = { sender: string; id: string; offset: number };
export type ConversationHandle = {
  position: () => ReadingPosition | undefined;
  switchBlocked: boolean;
  focus: () => void; dismissAction: () => boolean; dismissSelection: () => boolean; selecting: boolean;
  finishQuality: (request: QualityRequest, choice?: QualityChoice) => void;
};

type PendingPage = readonly AlbumRow[];
type CellProps = { item: AlbumRow; children: React.ReactNode };

function TranscriptList({ data, cards, bottom, events, renderEvent, metrics, Cell, renderItem, acceptsScroll, paging, destination, top, paneHeight, ref, footer, onScroll, ...props }: ScrollViewProps & {
  cards?: import('../../../mobile/botUi').BotConversation; bottom: number;
  events: Timeline<AlbumRow>; renderEvent: (record: ChatEvent) => React.ReactNode;
  data: readonly AlbumRow[]; metrics: ReturnType<typeof transcriptMetrics<Message>>;
  Cell: React.ComponentType<CellProps>; renderItem: (props: { item: AlbumRow; index: number }) => React.ReactNode;
  destination: string | MessageRef | null; paneHeight: number; paging: React.RefObject<PendingPage | null>;
  top: number; acceptsScroll: (event: NativeScrollEvent) => boolean; ref: React.Ref<ScrollView>; footer: React.ReactNode;
}) {
  // Search, unread and scroll restoration mount the destination from
  // frame one. Keep a screen on either side even on a long archive page.
  const [window, setWindow] = useState(() => {
    const index = destination ? data.findIndex(item => matchesTarget(destination, item)) : -1;
    const count = Math.max(initialRows, Math.ceil(paneHeight / 36));
    const end = index < 0 ? data.length : Math.min(data.length, index + count + 1);
    return { data, first: Math.max(0, (index < 0 ? end : index) - count), end };
  });
  const cardFrames = useRef(new Map<string, { y: number; height: number }>());
  const reported = useRef(new Map<string, number>());
  const scrollTop = useRef(0);
  const inspectCards = useCallback(() => {
    if (!cards || destination) return;
    for (const card of cards.messages) {
      if (card.archive || !card.unread || reported.current.get(card.id) === card.revision) continue;
      const frame = cardFrames.current.get(card.id);
      if (frame && readableRow(frame.y, frame.height, scrollTop.current + top, scrollTop.current + paneHeight - bottom)) {
        reported.current.set(card.id, card.revision);
        cards.seen(card);
      }
    }
  }, [cards, destination, top, paneHeight, bottom]);
  useEffect(inspectCards, [inspectCards]);
  const [cardHeights, setCardHeights] = useState(() => new Map<string, number>());
  const eventRow = (record: ChatEvent) => 'surface' in record ?
    <View key={'card:' + record.id} onLayout={({ nativeEvent: { layout } }) => {
      cardFrames.current.set(record.id, layout);
      inspectCards();
      setCardHeights(previous => previous.get(record.id) === layout.height ? previous :
        new Map(previous).set(record.id, layout.height));
    }}>{renderEvent(record)}</View> : renderEvent(record);
  const prefixes = useMemo(() => {
    if (!events.before.size) return;
    const heights = new Map<Message, number>();
    for (const [item, rows] of events.before) heights.set(item,
      rows.reduce((sum, event) => sum + ('surface' in event ? cardHeights.get(event.id) ?? 128 : callEventHeight), 0));
    return heights;
  }, [events.before, cardHeights]);
  const pinned = !props.maintainVisibleContentPosition;
  const { first, end } = window;
  // A cold launch or window resize may not emit a scroll. If the mounted
  // rows don't fill the new viewport, extend them before the first wheel.
  const fill = useCallback(() => {
    if (window.data !== data || !pinned || !first) return;
    const sizes = metrics.offsets(data, prefixes);
    let start = first;
    while (start && sizes[end] - sizes[start] < paneHeight * 1.5) start--;
    if (start !== first) setWindow({ ...window, first: start });
  }, [window, first, end, data, pinned, metrics, prefixes, paneHeight]);
  useLayoutEffect(fill, [fill]);
  // AppKit may preserve the visible row without sending an offset.
  // Once the replacement has painted, accept scrollbar jumps again.
  useEffect(() => {
    const pending = paging.current;
    if (!pending || pending === data) return;
    const frame = requestAnimationFrame(() => {
      if (paging.current === pending) paging.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [paging, data]);
  if (window.data !== data) {
    const next = rebaseTranscript(window.data, data, window, albumKey);
    if (pinned) {
      next.first = Math.max(0, data.length - Math.max(initialRows, end - first));
      next.end = data.length;
    }
    setWindow({ data, ...next });
    return null;
  }
  const offsets = metrics.offsets(data, prefixes);
  return <ScrollView {...props} ref={ref} onContentSizeChange={(width, height) => {
    props.onContentSizeChange?.(width, height);
    fill();
  }} onScroll={event => {
    // AppKit owns rubber-banding. Clamp only the bookkeeping.
    const { nativeEvent } = event;
    if (!acceptsScroll(nativeEvent)) return;
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    const height = layoutMeasurement.height;
    const y = Math.max(0, Math.min(contentOffset.y, contentSize.height - height));
    // A queued wheel event may still describe the previous page, even
    // if both pages have identical dimensions. Don't unmount the rows
    // AppKit has just anchored to the new offset.
    const pending = paging.current;
    if (pending && (pending === data || (first && y + height < top + offsets[first]) ||
        (end < data.length && y > top + offsets[end]))) return;
    paging.current = null;
    scrollTop.current = y;
    inspectCards();
    if (height > 0) {
      const next = transcriptRange(metrics.offsets(data, prefixes), window, y - top, height);
      if (next !== window) setWindow({ data, ...next });
    }
    onScroll?.(y === contentOffset.y ? event : {
      ...event, nativeEvent: { ...nativeEvent, contentOffset: { ...contentOffset, y } },
    });
  }}>
    <View collapsable={false} style={{ height: top + offsets[first] }} />
    {data.slice(first, end).map((item, i) => <React.Fragment key={albumKey(item)}>
      {events.before.get(item)?.map(eventRow)}
      <Cell item={item}>{renderItem({ item, index: first + i })}</Cell>
    </React.Fragment>)}
    <View style={{ height: offsets[data.length] - offsets[end] }} />
    {events.tail.map(eventRow)}
    {footer}
  </ScrollView>;
}

function distanceFromEnd({ contentSize, layoutMeasurement, contentOffset }: NativeScrollEvent) {
  return contentSize.height - layoutMeasurement.height - contentOffset.y;
}

const headerHeight = 49;
const initialRows = 10;
const pageThreshold = 240;
const groupGap = 8;
const typingSpace = typingBubbleHeight + groupGap;
const TranscriptAnchor = requireNativeComponent<ViewProps>('PepperTranscriptAnchor');
const JumpAnchor = requireNativeComponent<ViewProps & { topInset: number; bottomInset: number; restoring: boolean }>('PepperJumpAnchor');
const AvatarInset = React.createContext(0);
export const PortraitProfile = React.createContext<((id: string) => void) | undefined>(undefined);
const PortraitAnchor = requireNativeComponent<ViewProps & {
  firstRow: boolean; lastRow: boolean; bottomInset: number; fadeStart: number; fadeEnd: number;
}>('PepperPortraitAnchor');

function GroupPortrait({ run, reduce }: { run: NonNullable<ReturnType<typeof groupRun>>; reduce: boolean }) {
  const bottomInset = React.useContext(AvatarInset);
  const fade = portraitRange(avatarSize, reduce);
  const motion = React.useContext(Selection);
  const open = React.useContext(PortraitProfile);
  // A continuation owns the avatar once its bottom edge crosses into
  // this row. Include room above the row for the rest of the circle.
  // Fabric wraps the native anchor in an interop view. Exclude that wrapper
  // from hit testing too, or its overhang steals clicks from the previous row.
  return <>
    <View pointerEvents="none" collapsable={false} accessibilityElementsHidden
      style={{ position: 'absolute', width: avatarSize, top: run.first ? 0 : -avatarSize,
        left: 0, bottom: run.last ? 0 : -continuationGap }}>
      <PortraitAnchor firstRow={run.first} lastRow={run.last} bottomInset={bottomInset}
        fadeStart={fade.start} fadeEnd={fade.end} style={StyleSheet.absoluteFill}>
        <Animated.View style={{ opacity: motion?.resting }}>
          <Avatar person={run.author} size={avatarSize} />
        </Animated.View>
      </PortraitAnchor>
    </View>
    <PortraitButton run={run} open={motion ? undefined : open} inset={bottomInset} reduced={reduce} />
  </>;
}

// Omitted modifiers match either state. Leave Shift-Return to NSTextView so
// it updates the selection and measures the new line in the same edit.
const submitKeys = [{ key: 'Enter', shiftKey: false }];
const pickerKeys = [...submitKeys, ...mentionKeys];
const emojiKeys = [...pickerKeys, ...['ArrowLeft', 'ArrowRight'].map(key =>
  ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }))];
const editKeys = [...submitKeys, { key: 'ArrowUp', shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }];
const GifHint = requireNativeComponent<ViewProps>('PepperGifHint');
const circle = { width: 36, height: 36, borderRadius: 18, paddingHorizontal: 0 };
// Keep AppKit's cursor rectangles consistent with the glass tracking areas.

// Key only the space to the last message. A reply replaces the indicator in
// one layout pass, while a continuing typing pulse keeps its own clock.
function TypingSpace({ height, immediate }: { height: number; immediate: boolean }) {
  const [space] = useState(() => new Animated.Value(height));
  useLayoutEffect(() => {
    if (immediate) return space.setValue(height);
    const animation = Animated.timing(space, {
      toValue: height, duration: 275, easing: Easing.inOut(Easing.quad), useNativeDriver: false, isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [space, height, immediate]);
  return <Animated.View style={{ height: space }} />;
}

function JumpToLatest({ visible, unread, reduce, jump, bottom, right }: {
  visible: boolean; unread?: number; reduce: boolean; jump: () => void; bottom: number; right: number;
}) {
  const c = useColors();
  const [opacity] = useState(() => new Animated.Value(0));
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    const toValue = visible ? 1 : 0;
    if (visible || reduce) setMounted(visible);
    if (reduce) return opacity.setValue(toValue);
    const animation = Animated.timing(opacity, { toValue, duration: 140, useNativeDriver: false });
    animation.start(({ finished }) => { if (finished && !visible) setMounted(false); });
    return () => animation.stop();
  }, [visible, reduce, opacity]);
  if (!mounted) return null;
  const { label, badge } = jumpToLatestLabel(unread);
  return <Animated.View pointerEvents={visible ? 'auto' : 'none'} accessibilityElementsHidden={!visible}
    style={{ position: 'absolute', bottom, right, opacity }}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={jump} disabled={!visible}
      focusable={visible} enableFocusRing mouseDownCanMoveWindow={false} style={{ alignItems: 'center', paddingTop: badge ? 11 : 0, cursor: 'pointer' }}>
      {({ pressed }) => <>
        <View style={[circle, s.center]}>
          <GlassBezel pressed={pressed} radius={18} />
          <Glyph name="chevron.down" size={16} color={c.primary} />
        </View>
        {badge && <View pointerEvents="none" accessibilityElementsHidden style={[s.center, {
          position: 'absolute', top: 0, minWidth: 18, height: 18, borderRadius: 9,
          paddingHorizontal: 5, backgroundColor: c.primary,
        }]}>
          <Text style={[s.tiny, { color: c.onPrimary, fontWeight: '600' }]}>{badge}</Text>
        </View>}
      </>}
    </Pressable>
  </Animated.View>;
}

// A full-width outgoing bubble has the send slot plus the pane inset to
// travel into. Leave a few points at both edges on the smallest window.
const clockWidth = sendSlot + 6;

function useTimestamps(focused: boolean, reduce: boolean) {
  const inline = useShowTimestamps();
  const id = 'transcript:' + React.useId();
  const times = useTranscriptTimes(inline, reduce, clockWidth);
  const { offset, shown, settle } = times;
  useEffect(() => {
    if (inline || shown) return;
    if (!focused) { offset.setValue(0); return; }
    let distance = 0;
    const sub = DeviceEventEmitter.addListener('PepperTimestampSwipe', (event: {
      id: string; ended?: boolean; delta?: number;
    }) => {
      if (event.id !== id) return;
      if (!event.ended) {
        distance = Math.max(0, Math.min(clockWidth, distance + (event.delta ?? 0)));
        offset.setValue(distance);
      } else {
        distance = 0;
        settle(0);
      }
    });
    return () => sub.remove();
  }, [focused, id, inline, offset, settle, shown]);

  return useMemo(() => ({ ...times, id }), [id, times]);
}

function QuoteThumbnail({ item }: { item: Message }) {
  const c = useColors();
  const { source, failed, notificationThumbnail } = usePhotoSource(item);
  const motionSize = item.image?.motionSize;
  const uri = useMemo(() => {
    if (source) {
      try { return stillPhotoURI(source, motionSize); } catch { /* keep the fallback */ }
    }
    return notificationThumbnail && 'data:image/jpeg;base64,' + notificationThumbnail;
  }, [source, motionSize, notificationThumbnail]);
  return <View pointerEvents="none" accessibilityElementsHidden style={[s.center, { width: photoQuoteSize, height: photoQuoteSize,
    borderRadius: 7, overflow: 'hidden', backgroundColor: c.line }]}>
    {uri ? <Image accessible={false} source={{ uri }} resizeMode="cover" style={StyleSheet.absoluteFill} onError={source ? failed : undefined} />
      : <Glyph name="photo" size={17} color={c.muted} />}
  </View>;
}

function Quote({ message, peer }: { message?: Message; peer: Person }) {
  const c = useColors();
  const { account } = useChat();
  if (!message) return <Text numberOfLines={1} style={{ borderLeftColor: c.primary, borderLeftWidth: 2, paddingLeft: 7,
    fontSize: 12, color: c.muted }}>Message unavailable</Text>;
  const photo = photoQuote(message);
  return <MessagePreview message={message} peer={peer} accountId={account.id} colors={c}
    label={photo?.label} thumbnail={photo && <QuoteThumbnail key={photo.key} item={message} />} />;
}

// Only reaction trays and floating quotes need numeric widths. Leave
// ordinary paragraphs to Yoga as the window changes size.
const BubbleWidths = React.createContext({ incoming: 0, outgoing: 0 });

// Animate the space occupied by reactions. The message itself never scales.
// AppKit's transcript anchor then pins every intermediate document height.
const resizeCurve = Easing.bezier(0.22, 0.9, 0.24, 1);
function ReactionSpace({ mine, mediaWidth, caption, timestamp, ...props }: React.ComponentProps<typeof ReactionPills> & {
  mine: boolean; mediaWidth?: number; caption?: string; timestamp?: number;
}) {
  const present = props.pills.length > 0;
  const [last, setLast] = useState(props.pills);
  const active = present || last.length > 0;
  const previous = useRef(present);
  useLayoutEffect(() => {
    previous.current = present;
    if (present) setLast(props.pills);
  }, [present, props.pills]);
  const clock = timestamp != null && <BubbleTime createdAt={timestamp} mine={mine} inline={active} />;
  if (!active) return clock;
  const available = mediaWidth ?? React.use(BubbleWidths)[mine ? 'outgoing' : 'incoming'] - 2 * bubbleInsets.paddingHorizontal;
  return <ReactionSize {...props} available={available} caption={caption} initial={previous.current}
    trailing={clock} surface={mine ? props.colors.outgoing : props.colors.surface}
    exiting={!present} pills={present ? props.pills : last} onExit={() => setLast([])} />;
}

function ReactionSize({ available, caption, initial, exiting, onExit, trailing, surface, ...props }:
  React.ComponentProps<typeof ReactionPills> & {
    available: number; caption?: string; surface: string; initial: boolean; exiting: boolean; onExit: () => void;
  }) {
  const [motion] = useState(() => ({
    width: new Animated.Value(0), height: new Animated.Value(0),
    opacity: new Animated.Value(initial ? 1 : 0), scale: new Animated.Value(initial ? 1 : trailing ? 0 : 0.55),
    initial, available, entered: initial,
  }));
  const [size, measure] = useState<{ width: number; height: number }>();
  const [clockWidth, setClockWidth] = useState(0);
  const timed = !!trailing;
  const natural = !size && motion.initial;
  const reduce = props.reduceMotion;
  useLayoutEffect(() => {
    if ((!size || (timed && !clockWidth && !motion.initial)) && !exiting) return;
    const snap = reduce || motion.initial || motion.available !== available;
    motion.initial = false;
    motion.available = available;
    // A timed bubble starts at its actual clock width. Grow the tray from
    // its leading edge with the bubble so it never passes behind the time.
    if (timed && !motion.entered) motion.width.setValue(clockWidth);
    motion.entered = true;
    if (snap) {
      if (exiting) return onExit();
      motion.height.setValue(size!.height);
      motion.width.setValue(size!.width);
      motion.scale.setValue(1);
      motion.opacity.setValue(1);
      return;
    }
    const options = { duration: 400, easing: resizeCurve, isInteraction: false, useNativeDriver: false };
    const animation = Animated.parallel([
      Animated.timing(motion.height, { ...options, toValue: exiting ? 0 : size!.height }),
      // Intrinsic text width stops the visible contraction before minWidth
      // reaches zero. Ease into it so the first few frames don't do all the work.
      Animated.timing(motion.width, { ...options, toValue: exiting ? (timed ? clockWidth : 0) : size!.width,
        easing: exiting && !timed ? Easing.inOut(Easing.quad) : resizeCurve }),
      // Pop the first pill only on entry. Interrupted transitions continue
      // from the visible scale instead of running the overshoot backwards.
      Animated.timing(motion.scale, timed ? { ...options, toValue: exiting ? 0 : 1 } : { ...options, duration: exiting ? 200 : 400,
        easing: Easing.out(exiting ? Easing.quad : Easing.back(1.5)), toValue: exiting ? 0.7 : 1 }),
      Animated.timing(motion.opacity, { ...options, duration: 200,
        easing: Easing.out(Easing.quad), toValue: exiting ? 0 : 1 }),
    ]);
    animation.start(({ finished }) => { if (finished && exiting) onExit(); });
    return () => animation.stop();
  }, [available, exiting, motion, reduce, size, timed, clockWidth]);

  // Measure at the final width independently of the animated clip. Otherwise
  // each intermediate width can wrap the pills onto a different line.
  return <Animated.View pointerEvents={exiting ? 'none' : 'auto'} style={[
    caption ? { backgroundColor: caption } : { marginTop: -bubbleInsets.gap },
    !natural && { overflow: 'hidden', minWidth: motion.width },
    !natural && (trailing ? { minHeight: motion.height, justifyContent: 'flex-end' } : { height: motion.height }),
  ]}>
    <View style={[!(timed && natural) && { alignItems: 'flex-start' },
      !natural && { position: 'absolute', left: 0, top: 0, width: available }]}>
      <Animated.View style={[{ opacity: motion.opacity, transform: [{ scale: motion.scale }] },
        timed && { transformOrigin: 'left top' }, caption ?
        { paddingHorizontal: bubbleInsets.paddingHorizontal, paddingBottom: bubbleInsets.gap } :
        { paddingTop: bubbleInsets.gap }]}
        onLayout={({ nativeEvent: { layout } }) => {
          if (exiting || (layout.width === size?.width && layout.height === size.height)) return;
          if (natural) {
            motion.width.setValue(layout.width);
            motion.height.setValue(layout.height);
          }
          measure(layout);
        }}>
        <ReactionPills {...props} trailing={trailing && !natural ?
          <View pointerEvents="none" accessibilityElementsHidden style={{ opacity: 0 }}>{trailing}</View> : trailing} />
      </Animated.View>
    </View>
    {/* The measured tray reserves the clock only beside its last pill.
        The live clock stays on the bubble edge and clips the entering pills
        until even a one-word bubble has grown wide enough for both. */}
    {!natural && trailing && <View pointerEvents="none" onLayout={e => setClockWidth(e.nativeEvent.layout.width)} style={{
      alignSelf: 'flex-end', flexGrow: 1, maxHeight: reactionPillHeight, justifyContent: 'center',
      marginTop: bubbleInsets.gap - 3, paddingLeft: 4, marginLeft: -4, backgroundColor: surface,
    }}>{trailing}</View>}
  </Animated.View>;
}

type Slide = { key: string; direction: number };
const BubbleIDs = React.createContext<Map<string, string> | null>(null);

function Bubble({ cardBody, item: row, slide, selectPhoto, before, after, peer, run, quote, locate, reply, forward, edit, beginSelection, narrow, photoWidth, gallery, slots, moving, dateMotion, reserveHeight, tail, receiptRef, retiringHeight, times, reduceMotion, visible, highlight, searchTerm, unreadStart }: {
  cardBody?: React.ReactNode;
  unreadStart: boolean;
  searchTerm?: string;
  item: AlbumRow; slide?: Slide; selectPhoto: (item: Message, direction: number) => void;
  before?: Message; after?: Message; peer: Person; quote?: Message;
  run: ReturnType<typeof groupRun>;
  locate: (message: Message) => void;
  reply?: (item: Message) => void; edit?: (item: Message) => void;
  forward?: (messages: readonly Message[]) => void;
  beginSelection?: (message: Message, album?: readonly Message[]) => void;
  narrow: boolean; photoWidth: number; gallery: string;
  slots: number; moving: ReturnType<typeof useSendMotion>['flight'];
  dateMotion?: SendDateMotion;
  reserveHeight?: number;
  tail?: React.RefObject<View | null>;
  receiptRef?: React.RefObject<View | null>;
  retiringHeight?: Animated.AnimatedInterpolation<number>;
  times: ReturnType<typeof useTimestamps>;
  reduceMotion: boolean;
  visible: boolean;
  highlight?: Animated.Value;
}) {
  const c = useColors();
  const chat = useChat();
  const { account, canReply, quickReactions = defaultQuickReactions, react, retry,
    removeLinkPreview, deleteMessage, history, loadAttachment, loadImage } = chat;
  const album = row.album;
  const selecting = React.useContext(Selection);
  // A partly confirmed stack can have an authenticated cover but a
  // provisional caption or sibling. Keep the whole surface read-only.
  const waiting = album && pendingAlbum(album);
  const preview = !!waiting || !!row.notificationPreview;
  const picked = selecting?.active || preview;
  const pending = pendingUpload(row);
  const index = waiting ? 0 : Math.max(0, album?.findIndex(photo => galleryKey(photo) === slide?.key) ?? 0);
  const item = album?.[index] ?? row;
  const emoji = !album && largeEmoji(item);
  const caption = albumCaption(item, album);
  const separateCaption = !!caption.body && isAlbumPhoto(caption);
  const content = useMessageContent(moving?.link && !caption.linkPreviewRemoved && !caption.editedAt ? moving.message : caption);
  const [resolveLink] = useState(!!content.pending);
  const point = messageLocation(item);
  const showAuthor = showGroupAuthor(run, row, { map: !!point, emoji: !!emoji });
  const showMention = React.useContext(MentionProfile);
  const onMention = picked || moving ? undefined : showMention;
  const [hover, setHover] = useState(false);
  const [error, setError] = useState('');
  const mine = item.sender === account.id;
  const pair = emoji && item.replyTo
    ? emojiReplyLayout(React.use(BubbleWidths)[mine ? 'outgoing' : 'incoming'], emojiFrame) : undefined;
  // A group already has the avatar gutter. Keep every Yoga constraint
  // fixed, including the outgoing composer slots and percentage wrapping.
  const shift = !mine && !run && selecting?.incoming;
  const gutter = mine && !item.image ? slots : 0;
  const stored = !peer.deleted && peerId(item, account.id) === peer.id && item.status !== 'queued' && item.status !== 'failed';
  const newDay = startsNewDay(before?.createdAt, row.createdAt);
  const end = run?.last ?? (!after || after.sender !== item.sender || after.createdAt - row.createdAt > 180000);
  const pills = useMemo(() => reactionPills(item, account, peer), [item, account, peer]);
  const captionPills = useMemo(() => separateCaption ? reactionPills(caption, account, peer, 'caption') : [],
    [separateCaption, caption, account, peer]);
  const plainText = !cardBody && !point && !item.image && !item.attachment && !row.replyTo && !content.links.length && !content.codes.length && !caption.mentions?.length;
  const hasHeader = !!row.replyTo || showAuthor || !!item.forwardedFrom;
  const expandPhoto = !!item.body || hasHeader;
  const size = album ? stackSize(row, photoWidth) : item.image && photoSize(item.image, photoWidth, expandPhoto);
  // On shallow videos keep a 40pt play target and its inset clear, even
  // before the first reaction arrives, so the control never jumps.
  const overlay = !caption.body ? size : undefined;
  const mediaTime = times.inline && overlay && fitsClock(overlay);
  const sidePlay = item.image?.kind === 'video' && !!overlay && overlay.height < 130 && overlay.width >= 94;
  const failed = item.status === 'failed' ? item : album?.find(photo => photo.status === 'failed');
  const retryID = failed && !peer.deleted && !botSendError(peer) && failed.submissionId;
  const { status, label: delivery } = receiptFor(item);
  const saved = peer.saved && stored;
  const noteTime = times.inline && (emoji || (overlay && !mediaTime)) ? time(item.createdAt) : undefined;
  const placement = receiptPlacement(!!receiptRef, peer.saved, item.status);
  const statusLabel = placement === 'footer' ? deliveryCaption(peer, item, delivery) : '';
  const readTime = statusLabel && !peer.bot ? readReceiptTime(item) : '';
  const prefix = receiptPrefix(!point && !!item.editedAt, statusLabel, readTime, noteTime);
  const align = mine ? 'flex-end' : 'flex-start';
  const textSurface = { ...bubbleInsets, backgroundColor: mine ? c.outgoing : c.surface };
  const captionStored = separateCaption && !peer.deleted && peerId(caption, account.id) === peer.id &&
    caption.status !== 'queued' && caption.status !== 'failed';
  const reactOnMessage = stored && canReactToMessage(peer, item, chat);
  const reactOnCaption = captionStored && canReactToMessage(peer, caption, chat, 'caption');
  function setReaction(emoji: string | null, target?: 'caption') {
    if (target === 'caption' && !reactOnCaption) return;
    try {
      react(target ? caption : item, emoji, target);
      setError('');
    } catch { setError('Couldn’t save reaction.'); }
  }
  const remove = stored && mine && content.card && removeLinkPreview &&
    caption.status !== 'queued' && caption.status !== 'failed' ? () => {
    try {
      removeLinkPreview(caption);
      setError('');
    } catch { setError('Couldn’t remove link preview.'); }
  } : undefined;
  const trackHover = !picked && ((!narrow && !times.inline) || !!remove);

  const editable = stored && mine && !!edit && !item.forwardedFrom && !point;
  const forwardable = !!forward && (album ? album.every(canForward) : canForward(item));
  const deleteScope = canDiscardFailed(chat, item) ? 'unsent' : stored && deleteMessage ? deletionMode(peer, item.sender, account.id) : undefined;
  const menuId = 'message-menu:' + React.useId() + (album ? ':' + galleryKey(item) : '');
  const bubbleIDs = React.useContext(BubbleIDs);
  const rowKey = albumKey(row);
  useLayoutEffect(() => {
    if (!bubbleIDs) return;
    bubbleIDs.set(rowKey, menuId);
    return () => { bubbleIDs.delete(rowKey); };
  }, [bubbleIDs, rowKey, menuId]);
  const { copyText, copyLink } = messageCopy(caption, undefined, content.links);
  // A keyboard menu has no hit location. For multiple links AppKit must
  // identify the clicked glyph or preview instead of choosing the first URL.
  const multipleLinks = content.links.length > 1;
  const menuOptions = {
    messageLift, copyLink: !!copyLink,
    copyLinkRanges: multipleLinks ? messageLinkRanges(content.parts) : undefined,
    previewHref: multipleLinks ? content.card?.link.href : undefined,
    select: stored && !!beginSelection, albumCount: album?.filter(canForward).length,
    reply: !botSendError(peer) && stored && !!canReply && !!reply, forward: forwardable, edit: editable, react: reactOnMessage, remove: !!remove,
    // The wire format for both regular videos and looping GIFs is MP4.
    copyMedia: item.image && loadImage ? (item.image.kind ? 'video' : 'photo') : undefined,
    copy: copyText, caption: !!(item.image || item.attachment),
    deleteScope: saved && deleteScope ? 'saved' : deleteScope, peerName: peer.name, errorColor: c.error,
    reaction: item.reactions?.mine, mineAll: mineReactions(item.reactions), quickReactions, accountId: account.id, menuId, showingTimes: times.shown, inlineTimes: times.inline,
    createdAt: item.createdAt, status: saved ? 'saved' : mine ? status : 'received',
    receiptLabel: saved ? 'Saved' : mine ? deliveryCaption(peer, item, delivery) : 'Received',
    receiptColor: item.status === 'read' ? c.primary : item.status === 'failed' ? c.error : c.muted,
  };
  const captionMenu = separateCaption ? {
    ...menuOptions, menuId: menuId + ':caption:' + caption.id,
    // The caption can belong to a hidden card. Only the photo menu
    // should expose actions that copy or delete a file.
    copyMedia: undefined, deleteScope: undefined,
    edit: captionStored && mine && !!edit && !caption.forwardedFrom,
    reply: captionStored && !!canReply && !!reply,
    react: reactOnCaption, reaction: caption.captionReactions?.mine, mineAll: mineReactions(caption.captionReactions),
  } : menuOptions;
  async function performAction(action: string | null, target?: 'caption', href?: string) {
    if (action === 'showTimes' || action === 'hideTimes') return times.show(action === 'showTimes');
    // Another device can delete the original while this menu or sheet is open.
    if (!action || (stored && history && !history.locate(peer.id, item))) return;
    if (target && history && !history.locate(peer.id, caption)) return;
    if (target && (action === 'copyMedia' || action === 'deleteMe' || action === 'deleteEveryone')) return;
    if (action === 'select' || action === 'selectAlbum') {
      if (menuOptions.select) {
        if (times.shown) times.show(false);
        beginSelection?.(item, action === 'selectAlbum' ? album : undefined);
      }
    } else if (action === 'reply') reply?.(target ? caption : item);
    else if (action === 'forward') {
      if (forwardable) forward(album ? [...album] : [item]);
    } else if (action === 'edit') {
      if (target ? captionMenu.edit : editable) edit?.(target ? caption : item);
    } else if (action === 'copy') { if (caption.body) Clipboard.setString(staticLocationBody(caption.body)); }
    else if (action === 'copyLink') {
      const link = messageCopy(caption, href, content.links).copyLink;
      if (link) Clipboard.setString(link);
    } else if (action === 'copyMedia') {
      if (!item.image || !loadImage) return;
      const available = () => !stored || !history || !!history.locate(peer.id, item);
      try {
        const clipboard = NativeModules.PepperAttachments;
        const token = await clipboard.beginMediaCopy();
        await withCopyMedia(item, chat, available, async uri => {
          if (available()) await clipboard.copyMedia(uri, item.image?.kind ?? 'photo', token);
        });
        setError('');
      } catch { setError(`Couldn’t copy this ${menuOptions.copyMedia}. Try again.`); }
    } else if (action === 'remove') remove?.();
    else if (action === 'deleteMe' || action === 'deleteEveryone') {
      if (deleteScope === 'unsent') {
        if (action === 'deleteMe') chat.discardFailed?.(item);
        return;
      }
      if (!deleteMessage || !deleteScope) return;
      const scope = action === 'deleteEveryone' ? 'everyone' : 'me';
      if (deleteScope !== 'direct' && deleteScope !== scope) return;
      try {
        await deleteMessage(item, scope);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Couldn’t delete this message.');
      }
    } else {
      setReaction(action, target);
    }
  }
  async function showMenu(target?: 'caption') {
    if (picked) return;
    await performAction(await NativeModules.MessageMenu.show(target ? captionMenu : menuOptions), target);
  }
  const copyCode = React.useContext(CopyCode);
  function menuAnchor(target?: 'caption') {
    return <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }}
      menuOptions={target ? captionMenu : menuOptions} onMessageAction={({ nativeEvent: { action, offset, href } }) => {
        if (action) void performAction(action, target, href);
        else if (offset != null) activateRun(content.parts, offset, copyCode, onMention);
      }} />;
  }
  const messageActions = {
    accessibilityActions: [{ name: 'Message actions' }],
    onAccessibilityAction: () => void showMenu(),
  };
  const reactions = { messageKey: item.sender + ':' + item.id, pills, colors: c, reduceMotion, photoBadge: !!item.image && !item.image.kind,
    onReact: !picked && reactOnMessage ? setReaction : undefined };
  const captionReaction = !picked && reactOnCaption ? (emoji: string | null) => setReaction(emoji, 'caption') : undefined;
  const timedCaption = times.inline && !!size;
  const tray = !overlay && <ReactionSpace
    messageKey={separateCaption ? 'caption:' + galleryKey(caption) : reactions.messageKey}
    pills={separateCaption ? captionPills : pills} colors={c} reduceMotion={reduceMotion} mine={mine}
    onReact={separateCaption ? captionReaction : reactions.onReact}
    mediaWidth={size && (timedCaption ? size.width - 2 * bubbleInsets.paddingHorizontal : size.width)}
    caption={size && !timedCaption ? textSurface.backgroundColor : undefined}
    timestamp={times.inline && !emoji ? item.createdAt : undefined} />;
  const quotedPhoto = gallery && NativeModules.MacWindow.showQuotedPhoto ? photoQuote(quote) : undefined;
  const original = row.replyTo && <MacPressable ref={moving?.emoji?.quote} disabled={!!picked || !quote}
    accessibilityRole={quote ? 'button' : 'text'} accessibilityLabel={quotedPhoto ? 'Open ' + quotedPhoto.label :
      quote ? 'Show original message' : 'Message unavailable'}
    focusable={!picked && !!quote} onPress={() => quote && locate(quote)} style={[quotedPhoto && !picked && { cursor: 'pointer' }, item.image && textSurface,
      pair && { ...emojiQuoteInsets, width: pair.width },
      album && !showAuthor && { borderTopLeftRadius: 15, borderTopRightRadius: 15, overflow: 'hidden' }]}>
    {pair && <EmojiQuoteBackground />}
    <Quote peer={peer} message={quote} />
  </MacPressable>;
  const captionView = !!caption.body && <View pointerEvents={picked ? 'none' : 'auto'} accessibilityElementsHidden={!!picked}
    style={point ? { marginHorizontal: -bubbleInsets.paddingHorizontal,
      marginTop: hasHeader ? 0 : -bubbleInsets.paddingVertical } : item.image && textSurface}>
    <View ref={moving?.target.caption} accessible={plainText}
      accessibilityLabel={run && plainText ? run.author.name + ', ' + content.text : undefined}
      {...(!picked && plainText && messageActions)}>
      {cardBody ?? (emoji ? <EmojiGlyph value={emoji} highlighted={!!searchTerm && !!matchRange(content.text, searchTerm)} /> :
      point ? <LocationCard point={point} message={item} color={mine ? c.onOutgoing : c.text} disabled={!!picked} hasHeader={hasHeader} end={end} mine={mine} hasFooter={times.inline || !!pills.length} /> :
      <MessageText wrapText={moving?.link ? text => linkTextFrame(moving, text) : undefined}
        content={content} onMention={onMention} colors={c} desktop outgoing={mine}
        mapPin={content.card?.map && <Glyph name="mappin.and.ellipse" color={c.primaryHover} size={13} />}
        flushArtwork={!hasHeader && !item.image && !item.attachment} moving={!!moving} pressable={MacPressable} hover={hover} remove={remove}
        match={searchTerm ? matchRange(content.text, searchTerm) : undefined}
        style={[textMetrics, { color: mine ? c.onOutgoing : c.text }]} />)}
    </View>
    {timedCaption && tray}
  </View>;

  const body = resolveLink ? <LinkSlot holding={!!content.pending} reduce={reduceMotion}>{captionView}</LinkSlot> : captionView;

  return <SendRow moving={moving} reserveHeight={reserveHeight} tail={tail}>
    {newDay && <Animated.View pointerEvents="none" style={dateMotion && {
      opacity: dateMotion.opacity, transform: [{ translateY: dateMotion.translateY }],
    }}>
      <DaySeparator createdAt={row.createdAt} />
    </Animated.View>}
    {unreadStart && <UnreadDivider color={c.primary} />}
    <View onMouseEnter={trackHover ? () => setHover(true) : undefined}
      onMouseLeave={trackHover || hover ? () => setHover(false) : undefined}
      style={{ marginBottom: end ? groupGap : continuationGap,
        opacity: moving && !moving.glass && !moving.emoji && !(moving.link && moving.to) ? 0 : undefined,
        backgroundColor: searchTerm != null ? c.primary + '16' : undefined, borderRadius: 10 }}>
      {highlight && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        marginHorizontal: narrow ? -10 : -15, backgroundColor: c.primary, opacity: highlight,
      }]} />}
      {/* Keep the handoff continuous across receipts. On the last row,
          stop at the bubble itself, above any edited indicator. */}
      {run && !run.last && <GroupPortrait run={run} reduce={reduceMotion} />}
      {/* Keep outgoing wrapping in the same layout pass as the composer.
          The hover clock can still use the space reserved for its buttons. */}
      <View style={[s.row, (moving?.glass || moving?.emoji) && { opacity: 0 }, { width: '100%', paddingLeft: run ? avatarGutter : gutter, flexDirection: mine ? 'row-reverse' : 'row', gap: 4 }]}>
        {run?.last && <GroupPortrait run={run} reduce={reduceMotion} />}
        <Animated.View ref={moving?.target.bubble} testID={picked ? 'dust:' + menuId : menuId} focusable={!picked} enableFocusRing={false}
          pointerEvents={picked ? album && !preview ? 'box-none' : 'none' : 'auto'} accessibilityElementsHidden={!!selecting?.active && !album}
          accessibilityLabel={preview ? [run?.author.name, waiting ? `Loading photo ${waiting.index + 1} of ${waiting.count}` :
            item.image && 'Loading photo', content.text].filter(Boolean).join(', ') : undefined}
          keyDownEvents={picked ? [] : [{ key: 'F10', shiftKey: true }, ...(album ? [{ key: 'ArrowLeft' }, { key: 'ArrowRight' }] : [])]}
          onKeyDown={({ nativeEvent }) => {
            if (picked) return;
            if (nativeEvent.shiftKey && nativeEvent.key === 'F10') void showMenu();
            if (album && (nativeEvent.key === 'ArrowLeft' || nativeEvent.key === 'ArrowRight')) {
              const step = nativeEvent.key === 'ArrowLeft' ? -1 : 1;
              if (album[index + step]) selectPhoto(album[index + step], step);
            }
          }}
          accessible={preview} {...(!picked && !plainText && messageActions)}
          style={[{ maxWidth: item.image ? photoWidth : mine ? maxTextBubble : '79%', borderRadius: 15,
            borderBottomLeftRadius: !mine && end ? 5 : 15, borderBottomRightRadius: mine && end ? 5 : 15 },
            shift, !!cardBody && { width: 396, maxWidth: '94%' },
            emoji ? { alignItems: align, gap: bubbleInsets.gap } :
              size ? { overflow: album ? 'visible' : 'hidden', width: size.width } : textSurface, mine && times.sent,
            expandPhoto && item.image && !item.image.kind && !album && { backgroundColor: textSurface.backgroundColor },
            album && { marginHorizontal: (photoWidth - size!.width) / 2 }, moving && linkTransform(moving)]}>
          {!picked && menuAnchor()}
          {/* Preserve VoiceOver attribution without grouping or disabling media controls. */}
          {run?.first && !showAuthor && !plainText && !preview && <View accessible
            accessibilityLabel={run.author.name + (run.author.bot ? ', Bot' : '')}
            style={{ position: 'absolute', width: 1, height: 1 }} />}
          {run && showAuthor && <Text numberOfLines={1} accessibilityLabel={run.author.bot ? run.author.name + ', Bot' : undefined} style={[s.note,
            { color: c[run.colorKey], fontWeight: '600' },
            item.image && { backgroundColor: c.surface, paddingHorizontal: 12, paddingVertical: 6,
              width: size?.width ?? photoWidth },
            album && { borderTopLeftRadius: 15, borderTopRightRadius: 15, overflow: 'hidden' }]}>
            {run.author.name}
          </Text>}
          {!!item.forwardedFrom && <View accessible accessibilityLabel={'Forwarded from ' + item.forwardedFrom}
            style={[s.row, { gap: 4, paddingBottom: 4 },
            item.image && { backgroundColor: textSurface.backgroundColor, paddingHorizontal: 10,
              paddingTop: showAuthor ? 0 : 7, paddingBottom: 7 },
            album && !showAuthor && { borderTopLeftRadius: 15, borderTopRightRadius: 15, overflow: 'hidden' }]}>
            <Glyph name="arrowshape.turn.up.right.fill" color={mine ? c.onOutgoing : c.primary} size={12} />
            <Text numberOfLines={1} style={[s.note, { flexShrink: 1, color: mine ? c.onOutgoing : c.primary, fontWeight: '600' }]}>
              Forwarded from {item.forwardedFrom}
            </Text>
          </View>}
          {!pair && original}
          {size && <View>
            {album ? <PhotoStack items={album} index={index} waiting={waiting} gallery={gallery} width={photoWidth}
              reactions={photo => <ReactionPills {...reactions} messageKey={galleryKey(photo)} photoBadge={!!photo.image && !photo.image.kind}
                pills={photo === item ? pills : reactionPills(photo, account, peer)}
                media={{ ...size, width: size.width - (mediaTime ? mediaClockWidth : 0) }}
                onReact={!picked && photo === item ? reactions.onReact : undefined} />}
              joinColor={textSurface.backgroundColor}
              header={hasHeader} caption={!!caption.body} direction={reduceMotion ? 0 : slide?.direction ?? 0} select={selectPhoto} /> :
              item.image?.kind ? <MessageClip item={item} size={size} sidePlay={sidePlay}
                gallery={gallery} visible={visible} reduce={reduceMotion} /> :
              item.image && <MessagePhoto message={item} width={photoWidth} fillWidth={expandPhoto}
                joinTop={hasHeader} joinBottom={!!caption.body}
                onOpen={() => NativeModules.MacWindow.showPhoto(gallery, galleryKey(item))}
                renderImage={(uri, onError, _, preview) => renderPhoto(gallery, galleryKey(item), uri, onError, item.image?.motionSize, preview)} />}
            {!album && separateCaption && !picked && <ReactionPills {...reactions} media={size} />}
            {pending && !picked && <UploadBadge row={row} size={size} />}
            {mediaTime && !(picked && album) && <BubbleTime createdAt={item.createdAt} mine={mine} media />}
          </View>}
          {item.attachment && <AttachmentRow message={item} searchTerm={searchTerm} loadAttachment={loadAttachment} outgoing={mine} visible={visible} />}
          {separateCaption ? <View testID={picked ? undefined : captionMenu.menuId} focusable={!picked}
            pointerEvents={picked ? 'none' : 'auto'} accessibilityElementsHidden={!!picked} enableFocusRing={false}
            accessibilityActions={[{ name: 'Caption actions' }]} onAccessibilityAction={() => void showMenu('caption')}
            keyDownEvents={[{ key: 'F10', shiftKey: true }]} onKeyDown={event => {
              if (!picked && event.nativeEvent.shiftKey && event.nativeEvent.key === 'F10') {
                event.stopPropagation();
                void showMenu('caption');
              }
            }}
            style={{ overflow: 'hidden', borderBottomLeftRadius: !mine && end ? 5 : 15, borderBottomRightRadius: mine && end ? 5 : 15 }}>
            {!picked && menuAnchor('caption')}
            {body}
            {!timedCaption && tray}
          </View> : pair ? <View style={{ flexDirection: pair.side ? mine ? 'row' : 'row-reverse' : 'column',
            alignItems: pair.side ? 'flex-start' : align, gap: pair.gap }}>
            {original}
            {body}
          </View> : body}
          {album || separateCaption ? null : overlay ? <ReactionPills {...reactions} media={{ ...overlay,
            width: overlay.width - (mediaTime ? mediaClockWidth : sidePlay ? 48 : 0) }} /> :
            !timedCaption && tray}
          {highlight && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: highlight }]}>
            <View style={[s.fill, { backgroundColor: c.primary, opacity: 0.6, borderRadius: 15,
              borderBottomLeftRadius: !mine && end ? 5 : 15, borderBottomRightRadius: mine && end ? 5 : 15 }]} />
          </Animated.View>}
        </Animated.View>
        {placement === 'beside' && !pending && !retryID && !moving && <Animated.View
          style={[savingClockStyle, times.sent]}>
          <SendingClock color={c.muted} reduced={reduceMotion} size={savingClockSize} receipt compact />
        </Animated.View>}
        {!picked && !times.inline && hover && !narrow && <Animated.Text pointerEvents="none" numberOfLines={1}
          style={[s.tiny, times.hover, mine && times.sent, { color: c.muted, flexShrink: 1, marginLeft: -gutter, marginRight: placement === 'beside' ? -savingClockStyle.marginLeft : 0 }]}>
          {time(item.createdAt)}
        </Animated.Text>}
        {!times.inline && <Animated.Text accessible={false} pointerEvents="none" numberOfLines={1} adjustsFontSizeToFit
          style={[s.tiny, times.clock, { position: 'absolute', right: -5, width: clockWidth,
            fontVariant: ['tabular-nums'], textAlign: 'right', color: c.muted }]}>
          {time(item.createdAt)}
        </Animated.Text>}
      </View>
      {!!(retryID || prefix || statusLabel || error) && <Animated.View
        ref={item.editedAt || noteTime || retryID || error ? undefined : receiptRef}
        style={[{ alignItems: align }, run && { marginLeft: avatarGutter }, shift, mine && times.sent,
          { opacity: moving?.glass?.receipt ?? moving?.emoji?.receipt ?? (moving?.link ? moving.progress : undefined) }]}>
        {retryID ? <Button label={receiptFor(failed).label + ' · Retry'} disabled={!!picked} danger onPress={() => retry(retryID)} />
          : placement === 'footer' && !pending && item.status === 'queued' ? <View
            style={{ marginTop: 3, marginHorizontal: 4, flexDirection: 'row', gap: 4 }}>
            {noteTime && <Text style={[s.tiny, { color: c.muted }]}>{noteTime}</Text>}
            <SendingClock color={c.muted} actionColor={c.primary} reduced={reduceMotion} size={13} receipt />
          </View>
          : !!(prefix || statusLabel) && <Text style={[s.tiny, { color: c.muted, marginTop: 3, marginHorizontal: 4 }]}>
            {pending ? noteTime ?? ' ' : <>{prefix}{readTime ? <>
              <Text style={{ fontWeight: '600' }}>{statusLabel}</Text>
              <Text style={{ fontWeight: '400', fontVariant: ['tabular-nums'] }}> {readTime}</Text>
            </> : statusLabel}</>}
          </Text>}
        {!!error && <Note error>{error}</Note>}
      </Animated.View>}
      {retiringHeight && !prefix && !statusLabel && !retryID && <Animated.View style={{ height: retiringHeight }} />}
      {selecting && !preview && <RowCheck row={row} />}
    </View>
  </SendRow>;
}

// Changing the footer or the live-edge anchor can revisit every mounted
// list cell. Reuse the bubble when its message and controls are unchanged.
const TranscriptBubble = React.memo(Bubble);

function UnreadDivider({ color }: { color: string }) {
  const rule = { flex: 1, height: 1, backgroundColor: color, opacity: 0.28 };
  return <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 }}>
    <View style={rule} />
    <Text accessibilityRole="header" style={{ fontSize: 12, fontWeight: '600', color }}>Unread messages</Text>
    <View style={rule} />
  </View>;
}

// An unread reference can point to any member of a photo stack, even
// when we haven't loaded the page containing that stack yet.
function matchesTarget(target: string | MessageRef | null, row: AlbumRow) {
  return typeof target === 'string' ? albumKey(row) === target : !!target && albumContains(row, target);
}

// AppKit can pin the transcript before the list observes a scroll. Use the
// measured rows and corrected viewport for both playback and read receipts.
function useTranscriptViewport(peer: string, focused: boolean, top: number, bottom: number,
  list: React.RefObject<ScrollView | null>, reduce: boolean, initialJump?: Message, initialOffset?: number) {
  const { markRead } = useChat();
  useReactionReceipts(peer, focused);
  useLayoutEffect(() => {
    if (!focused || !markRead) return;
    NativeModules.PepperPush.setReadingTranscript(true);
    return () => NativeModules.PepperPush.setReadingTranscript(false);
  }, [focused, markRead]);
  const frames = useRef(new Map<string, { y: number; height: number; incoming: string[] }>());
  const dates = useRef<DateHandle>(null);
  const mediaRows = useRef(new Map<string, { y: number; height: number; visible: boolean; setVisible: (value: boolean) => void }>());
  const target = useRef<string | MessageRef | null>(initialJump ? albumKey(initialJump) : null);
  const [restoring, setRestoring] = useState(initialOffset !== undefined);
  const restore = useRef(initialOffset);
  const setTarget = useCallback((destination: string | MessageRef | null) => {
    target.current = destination;
    const unread = !!destination && typeof destination !== 'string';
    restore.current = unread ? 0 : undefined;
    setRestoring(unread);
  }, []);
  const [highlight, setHighlight] = useState<{ id: string; opacity: Animated.Value }>();
  useEffect(() => {
    if (!highlight) return;
    // Let the native scroll land before drawing. Each jump owns its clock,
    // including consecutive visits to the same message.
    const fade = Animated.timing(highlight.opacity, {
      toValue: 0, duration: 300, easing: Easing.inOut(Easing.ease), useNativeDriver: false, isInteraction: false,
    });
    const clear = () => setHighlight(current => current === highlight ? undefined : current);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      highlight.opacity.setValue(0.16);
      timer = setTimeout(() => {
        if (reduce) clear();
        else fade.start(({ finished }) => { if (finished) clear(); });
      }, 700);
    });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); fade.stop(); };
  }, [highlight, reduce]);
  const viewport = useRef({ y: 0, height: 0 });
  const sizes = useRef({ viewport: 0, content: 0 });
  // Changing the composer or search height must not replace Cell and
  // remount every bubble. Read the insets only when measuring a jump.
  const header = useRef(top);
  const footer = useRef(bottom);
  useLayoutEffect(() => { header.current = top; footer.current = bottom; }, [top, bottom]);
  const visibilityFrame = useRef<number | undefined>(undefined);
  useLayoutEffect(() => () => {
    if (visibilityFrame.current !== undefined) cancelAnimationFrame(visibilityFrame.current);
    visibilityFrame.current = undefined;
  }, []);
  const reads = useRef<ReturnType<typeof readWindow> | undefined>(undefined);
  const schedule = useCallback((scrolling = false) => {
    // Coalesce the first page's cell layouts, including the final footer
    // pin. Media rows share a viewport pass. Maps also require chat focus.
    if (mediaRows.current.size && visibilityFrame.current === undefined) {
      visibilityFrame.current = requestAnimationFrame(() => {
        visibilityFrame.current = undefined;
        const { y, height } = viewport.current;
        for (const row of mediaRows.current.values()) {
          const visible = height > 0 && row.y < y + height && row.y + row.height > y;
          if (row.visible === visible) continue;
          row.visible = visible;
          row.setVisible(visible);
        }
      });
    }
    if (scrolling) reads.current?.scroll();
    else reads.current?.schedule();
  }, []);
  useLayoutEffect(() => {
    if (!focused || !markRead) return;
    const tracker = readWindow(ids => {
      if (target.current) return;
      const start = viewport.current.y + top;
      const end = viewport.current.y + viewport.current.height - bottom;
      for (const { y, height, incoming } of frames.current.values()) {
        if (incoming.length && readableRow(y, height, start, end)) incoming.forEach(id => ids.add(id));
      }
    }, ids => markRead(peer, ids));
    reads.current = tracker;
    tracker.schedule();
    return () => {
      reads.current = undefined;
      tracker.dispose();
    };
  }, [bottom, focused, markRead, peer, top]);

  const center = useCallback((id: string, frame: { y: number; height: number } | undefined = frames.current.get(id)) => {
    if (!frame || !viewport.current.height || !sizes.current.content || !list.current) return false;
    reads.current?.jump();
    const offset = restore.current === undefined ? jumpOffset(frame, viewport.current.height, header.current, footer.current)
      : restoreOffset(frame.y, header.current + restore.current, sizes.current);
    // AppKit need not emit a scroll event when this lands at the current
    // position. Keep the requested offset until we can clamp it to the page.
    viewport.current.y = offset;
    list.current.scrollTo({ y: offset, animated: false });
    if (restore.current === undefined) setHighlight({ id, opacity: new Animated.Value(0) });
    else {
      restore.current = undefined;
      setRestoring(false);
    }
    target.current = null;
    return true;
  }, [list]);
  const waiting = useRef<{ id: string; load: () => void } | null>(null);
  const [metrics] = useState(() => transcriptMetrics(albumKey));
  const Cell = useMemo(() => function Cell({ item, children }: CellProps) {
    const id = albumKey(item);
    const trackVisibility = item.image?.kind || item.attachment || messageLocation(item);
    const incoming = useMemo(() => albumReadIds(item), [item]);
    // A late album member changes the receipts without changing layout.
    useLayoutEffect(() => {
      const frame = frames.current.get(id);
      if (frame && (frame.incoming.length !== incoming.length || incoming.some((value, i) => value !== frame.incoming[i]))) {
        frame.incoming = incoming;
        schedule();
      }
    }, [id, incoming]);
    const cell = useRef<View>(null);
    const [visible, setVisible] = useState(false);
    useLayoutEffect(() => {
      // Fabric can measure the new page at commit, before the list's layout
      // event. Never briefly land on an estimated row height from the old page.
      if (matchesTarget(target.current, item)) cell.current?.measure((_, y, _width, height) => {
        if (!matchesTarget(target.current, item) || !height) return;
        center(id, { y, height });
      });
      return () => { frames.current.delete(id); mediaRows.current.delete(id); dates.current?.layout(); };
    }, [id]);
    return <View ref={cell} collapsable={false} onLayout={event => {
      const { y, height } = event.nativeEvent.layout;
      metrics.measure(id, height);
      if (waiting.current?.id === id) {
        const { load } = waiting.current;
        waiting.current = null;
        load();
      }
      frames.current.set(id, { y, height, incoming });
      dates.current?.layout();
      if (trackVisibility) mediaRows.current.set(id, { y, height, visible: mediaRows.current.get(id)?.visible ?? visible, setVisible });
      if (matchesTarget(target.current, item)) center(id);
      schedule();
    }}>
      {trackVisibility ? <MediaInView.Provider value={visible}>{children}</MediaInView.Provider> : children}
      {matchesTarget(target.current, item) && <JumpAnchor style={StyleSheet.absoluteFill}
        restoring={restore.current !== undefined} topInset={header.current + (restore.current ?? 0)} bottomInset={footer.current} />}
    </View>;
  }, [center, metrics, schedule]);
  return { Cell, waiting, metrics, viewport, sizes, schedule, target, setTarget, center, frames, dates, highlight, restoring, skipJump: () => reads.current?.jump() };
}

export function Conversation(props: ConversationProps) {
  const chat = useChat();
  const route = appRoute(chat, props.peer);
  if (route) return <AppPage key={route === 'loading' ? 'waiting' : route.id} {...props}/>;
  return <Transcript {...props}/>;
}

export type ConversationProps = {
  openQuality: (request: QualityRequest) => void;
  preview: () => void; inlineSearch: boolean; publishSearch?: PublishSearchActions; closeSearch: () => void;
  searchMatch?: { message: Message; term: string };
  forward?: (messages: readonly Message[]) => void;
  forwarding: boolean;
  backToSearch: boolean; backLabel?: string; underMenu: boolean;
  peer: Person; active: boolean; focused: boolean; obscured?: boolean; drafts: Map<string, Draft>;
  initialPosition?: ReadingPosition;
  destination?: BotDestination;
  notificationVisit: number;
  onComposerInput: () => void;
  find: () => void; searchActive: boolean; jump?: { message: Message; media?: boolean }; onJump: (found: boolean) => void;
  narrow: boolean; initialWidth: number; back?: () => void; details: () => void; sidebar?: SidebarAction; ref: React.Ref<ConversationHandle>;
};

function Transcript({ peer, destination, active: visible, focused: windowFocused, obscured, drafts, initialPosition, notificationVisit, narrow, initialWidth, back, backToSearch, backLabel, underMenu, details, sidebar, ref,
  onComposerInput, find, searchActive, jump, onJump, forward, forwarding, preview, openQuality, searchMatch, inlineSearch, publishSearch, closeSearch }: ConversationProps) {
  const c = useColors();
  const chat = useChat();
  const dark = isDarkTheme(useAppearance().active);
  const connectionTitle = useConversationTitle(chat);
  const empty = emptyNotice(chat, 'messages', connectionTitle);
  const controls = useChatSelection(peer, visible && !forwarding);
  const picked = controls.selection;
  const bot = useBotApp(chat, peer, destination, !!jump || searchActive || picked.active,
    windowFocused && visible && !obscured && !forwarding);
  const active = visible && !bot.panel;
  const focused = windowFocused && !bot.panel;
  const transition = React.useContext(ProfileTransition);
  const hiddenIdentity = transition?.moving === peer.id && { opacity: 0 };
  const previewId = 'profile-preview:' + React.useId();
  const present = !connectionTitle && contactOnline(peer, chat);
  const botError = botSendError(peer);
  const { sendPhotos, sendAttachment, canSendImages, account, editMessage } = chat;
  const [initialUnread] = useState(() =>
    jump || peer.saved || peer.deleted ? undefined : chat.history?.firstUnread(peer.id));
  // A blur at the live edge reopens the visit. A notification can also
  // request a new landing while the same conversation stays mounted.
  const [resumedVisit, setResumedVisit] = useState(jump || initialUnread ? notificationVisit : undefined);
  const resumeUnread = resumedVisit !== notificationVisit;
  // Even the newest message can be taller than the reading area. Let
  // the measured row choose the offset before releasing to the live edge.
  const opening = initialUnread ?? initialPosition;
  const history = useConversationHistory(chat, peer.id, jump?.message ?? opening, true);
  const { rows: thread, before, after, resolve, hasNewer, jumpTo, setReadingBack } = history;
  // A new sync can remove the saved row. Only detach from the live edge
  // if the position still exists, and always honor explicit search jumps.
  const returning = !jump && opening ? thread.find(row => albumContains(row, opening)) : undefined;
  const initial = jump?.message ?? returning;
  const { draft, update: setDraft, flush, media } = useDesktopDraft(chat, peer, drafts, focused);
  // Keep edits out of the outgoing draft. Replies, text and staged photos
  // remain intact and can't accidentally be submitted as an edit.
  const [editing, setEditing] = useState<Message>();
  const [revision, setRevision] = useState('');
  const [revisionMentions, setRevisionMentions] = useState<Mention[]>();
  const [saving, setSaving] = useState(false);
  const value = editing ? revision : draft.text;
  const mentions = editing ? revisionMentions : draft.mentions;
  const context = editing ?? draft.reply;
  const audience = !editing && botAudience(peer, draft);
  const [error, setError] = useState('');
  const list = useRef<ScrollView>(null);
  const [windowId, setWindowId] = useState(0);
  const pinned = useRef(!initial);
  const [detached, setDetached] = useState(!!initial);
  const [showJump, setShowJump] = useState(false);
  const paging = useRef<PendingPage | null>(null);
  const lastScroll = useRef<NativeScrollEvent | null>(null);
  const animatingToLatest = useRef(false);
  const field = useRef<TextInput>(null);
  const preparedEditor = useRef<TextInput | null>(null);
  const prepareEditor = useCallback(() => {
    // PhotoDrop walks the entire window to find new editors. The keyed edit
    // field needs its own registration, resizing the same field does not.
    if (!field.current || preparedEditor.current === field.current) return;
    NativeModules.MacWindow.preparePhotoEditor();
    preparedEditor.current = field.current;
  }, []);
  // Returning from a profile reuses the existing editor, so autoFocus
  // alone would leave keyboard input without a destination.
  const wasActive = useRef(active && !underMenu);
  const wasPreparing = useRef(media.preparing);
  useLayoutEffect(() => {
    if (!active) {
      animatingToLatest.current = false;
      media.cancel();
    }
    if (active && !underMenu && !searchActive && (!wasActive.current || (focused && wasPreparing.current && !media.preparing))) {
      field.current?.focus();
      if (!wasActive.current && !editing) {
        const saved = drafts.get(peer.id)?.text;
        if (saved) {
          const range = restoredSelection(drafts, peer.id, saved);
          field.current?.setSelection(range.start, range.end);
        }
      }
    }
    wasPreparing.current = media.preparing;
    wasActive.current = active && !underMenu;
  }, [active, focused, searchActive, media.cancel, media.preparing, underMenu, drafts, peer.id, editing]);
  const selection = useRef<{ start: number; end: number } | undefined>(undefined);
  const emoticon = useRef<ComposerInput>({});
  const { inset, editorHeight } = narrow ? compactChat : wideChat;
  const photoLeft = inset + (back ? chatToolbar.size + chatToolbar.gap : 0) + 4;
  useLayoutEffect(() => {
    const anchor = transition?.header.current;
    if (anchor?.id === peer.id) anchor.left = photoLeft;
  }, [transition, peer.id, photoLeft]);
  useCallProbe(peer);
  const calls = useCallTimeline(peer.id, history);
  const events = useMemo(() => withBotCards(calls, bot.app?.messages, history), [calls, bot.app?.messages, history]);
  const latest = thread.at(-1);
  const latestOutgoing = receiptRow(thread, account.id, hasNewer);
  const motion = useSendMotion(inset, latest, active && !detached && !hasNewer, latestOutgoing);
  const selecting = useSelectionMotion(picked, motion.reduce);
  const toolbarOpacity = selecting?.active ? selecting.progress : selecting?.resting;
  const times = useTimestamps(focused && !picked.active, motion.reduce);
  const { flight } = motion;
  const textOnly = !editing && !draft.images?.length && !draft.attachment && !draft.reply;
  const emptyGlass = textOnly && !value ? flight?.glass : undefined;
  // Keep the send target steady if a typing event arrives mid-flight.
  const typingHeight = !hasNewer && contactTyping(peer, chat) ? typingSpace : 0;
  const typingSlot = flight?.typingHeight ?? typingHeight;
  const counterLift = useMemo(() => flight && Animated.multiply(flight.lift, -1), [flight]);
  const [paneWidth, setPaneWidth] = useState(initialWidth > 0 ? initialWidth : 320);
  const [paneHeight, setPaneHeight] = useState(480);
  // Leave space for six complete lines on Liquid Glass. Otherwise the
  // native scroller can slice a glyph at the top as the draft lifts out.
  const draftLimit = motion.liquid && textOnly && paneHeight >= glassEditorHeight * 4 ? glassEditorHeight : editorHeight;
  // Match the draft's line width throughout the send. Editing temporarily
  // hides the plus button, but must not rewrap the whole transcript.
  const supportsPhotos = !!canSendImages && !!sendPhotos && !peer.deleted && (!peer.bot || canSendBotPhoto(peer));
  const supportsAttachments = !!sendAttachment && !peer.deleted && !peer.bot;
  const supportsVoice = supportsAttachments || (!!sendAttachment && canSendBotVoice(peer));
  const update = useCallback((next: Draft) => {
    setDraft(next);
    setError('');
  }, [setDraft]);
  const stageAttachment = useCallback((attachment: ChatAttachment) => {
    const current = drafts.get(peer.id) ?? { text: '' };
    if (current.images?.length || current.attachment) {
      discardDraft(attachment);
      return setError('Remove the existing attachment first.');
    }
    update({ ...current, attachment, botVoiceRevision: peer.bot?.accessRevision });
    if (focused) field.current?.focus();
  }, [drafts, focused, peer.id, peer.bot?.accessRevision, update]);
  const attachment = useAttachmentComposer(active && supportsVoice && !picked.active, focused, !!chat.canSendLargeFiles,
    stageAttachment, setError, peer.bot?.accessRevision);
  const { botRecording, invalidVoice } = botVoiceComposer(peer, draft, !!attachment.phase, !!editing);
  const transcriptChoice = useVoiceTranscriptChoice(chat, peer, editing ? undefined : draft.attachment);
  const photosEnabled = supportsPhotos && !picked.active && !editing && !draft.attachment && !attachment.phase && !media.preparing;
  const command = !peer.bot && !editing && !draft.attachment && !attachment.phase && gifQuery(value) !== null;
  const allowGif = !peer.bot && !!chat.canSendVideos && photosEnabled && !draft.images?.length;
  const gifs = useInlineGif(value, allowGif && active, peer.id);
  const slots = supportsPhotos || supportsAttachments ? sendSlot * 2 : sendSlot;
  const width = Math.min(maxTextBubble, paneWidth - 2 * inset - slots);
  const incoming = Math.floor((paneWidth - 2 * inset - (peer.group ? avatarGutter : 0)) * 0.79);
  const bubbleWidths = useMemo(() => ({ incoming, outgoing: width }), [incoming, width]);
  const photoWidth = Math.min(maxPhotoWidth, incoming);
  const sentPhotoWidth = Math.min(maxPhotoWidth, width);
  const captionWidth = photoStack(draft.images)
    ? stackWidth(sentPhotoWidth) : sentPhotoWidth;
  const limitCaption = !editing && !!draft.images?.length && width > captionWidth;
  const [measuredFooter, setFooterHeight] = useState(composerHeight + inset);
  const footerHeight = flight && !flight.to ? flight.footerHeight : measuredFooter;
  const transcriptTop = headerHeight + (inlineSearch ? 30 : 0) + (bot.tabs ? tabHeight : 0);
  const suggestions = focused && active && !picked.active && !saving && !gifs.active && !peer.deleted &&
    !attachment.phase && !media.preparing;
  const picker = useMentionPicker(value, mentions, peer, account, suggestions, allowGif);
  const emoji = useEmojiPicker(value, peer.id, suggestions && !command && !picker.menu &&
    paneHeight - footerHeight >= emojiStripHeight + 6, chat.quickReactions);
  const reading = bot.readable && focused && !obscured && !peer.saved && !peer.deleted && !gifs.active && !picker.menu && !emoji.menu;
  const arriving = chat.arrivingUnread?.[peer.id];
  // Focusing while the delivery ACK is in flight must not clear the
  // pending landing by reading the temporary tail.
  const read = useTranscriptViewport(peer.id, reading && !(resumeUnread && arriving),
    transcriptTop, footerHeight, list, motion.reduce, initial, returning ? (initialUnread ? 0 : initialPosition?.offset) : undefined);
  const { target, setTarget, center, highlight } = read;
  const { viewport, sizes, frames, dates, schedule } = read;
  const { waiting } = read;
  // A replacement page can deliver scrolls from the previous layout.
  // Follow the first real offset after landing, even if the search
  // highlight is still fading or this is the only scrollbar event.
  const acceptsScroll = useCallback((event: NativeScrollEvent) =>
    !target.current && (!!lastScroll.current || observedPage(event, sizes.current)), [target, sizes]);
  const syncViewport = useCallback(() => {
    const { content, viewport: height } = sizes.current;
    if (!content || !height || target.current) return;
    const end = Math.max(0, content - height);
    // If a search hit fits on the last screen the native offset may never
    // change. Restore the live edge as well as the button in that case.
    const y = pinned.current ? end : Math.min(end, viewport.current.y);
    viewport.current.y = y;
    if (!pinned.current && !paging.current && !hasNewer && end - y < 1) {
      pinned.current = true;
      setReadingBack(false);
      setDetached(false);
    }
    setShowJump(!pinned.current && end - y >= jumpThreshold);
    dates.current?.scroll(y, false);
    schedule();
  }, [target, viewport, dates, schedule, hasNewer, setReadingBack, sizes]);
  useLayoutEffect(() => {
    if (highlight || (!read.restoring && detached)) syncViewport();
  }, [highlight, read.restoring, detached, syncViewport]);
  // Don't advance twice on a queued wheel event from the previous page.
  // A prepend or append moves the clip away from that edge and re-arms it.
  const { loadOlder, loadNewer } = history;
  const pageAtEdge = useCallback((scroll: NativeScrollEvent) => {
    waiting.current = null;
    if (paging.current || target.current || !observedPage(scroll, sizes.current)) return;
    const older = history.hasOlder && scroll.contentOffset.y < pageThreshold;
    const newer = hasNewer && distanceFromEnd(scroll) < pageThreshold;
    if ((!older && !newer) || !thread.length) return;
    const id = albumKey(thread[older ? 0 : thread.length - 1]);
    const load = () => {
      paging.current = thread;
      if (older) loadOlder();
      else loadNewer();
    };
    // A scrollbar jump may land on a spacer. Mount a real anchor
    // before shifting the page or native position retention can't work.
    if (frames.current.has(id)) load();
    else waiting.current = { id, load };
  }, [target, sizes, history.hasOlder, hasNewer, loadOlder, loadNewer, thread, frames, waiting]);
  // A deletion can win the race with the destination cell's first layout.
  // Never leave receipts disabled waiting for an anchor that no longer exists.
  useLayoutEffect(() => {
    const pending = target.current;
    if (!pending || thread.some(row => matchesTarget(pending, row))) return;
    setTarget(null);
    pinned.current = !hasNewer;
    if (!hasNewer) setReadingBack(false);
    setDetached(hasNewer);
    setShowJump(hasNewer);
    syncViewport();
  }, [thread, hasNewer, setTarget, target, setReadingBack, syncViewport]);
  // A new arrival can hide the receipt on a frozen page, leaving no
  // scrollable range below the reader. Don't wait for a scroll event
  // that AppKit won't send when the clip view is already at the end.
  useLayoutEffect(() => {
    const scroll = lastScroll.current;
    if (detached && scroll) pageAtEdge(scroll);
  }, [detached, pageAtEdge]);
  const [slides, setSlides] = useState(() => {
    const map = new Map<string, Slide>();
    if (jump) map.set(albumKey(jump.message), { key: galleryKey(jump.message), direction: 0 });
    return map;
  });
  const selectPhoto = useCallback((message: Message, direction: number) => {
    const id = albumKey(message);
    if (id === galleryKey(message)) return;
    setSlides(previous => new Map(previous).set(id, { key: galleryKey(message), direction }));
  }, []);
  const replaceWindow = useCallback((destination: string | MessageRef) => {
    animatingToLatest.current = false;
    waiting.current = null;
    paging.current = null;
    lastScroll.current = null;
    sizes.current.content = 0;
    setTarget(destination);
    setWindowId(value => value + 1);
  }, [setTarget, sizes, waiting]);
  const locate = useCallback((message: Message) => {
    animatingToLatest.current = false;
    setResumedVisit(notificationVisit);
    const id = albumKey(message);
    const index = thread.findIndex(row => albumContains(row, message));
    if (index < 0 && !jumpTo(message)) {
      // A sync can delete the selection after the sidebar's availability
      // check. Release only that request so future reads aren't suppressed.
      if (target.current === id) {
        setTarget(null);
        pinned.current = !hasNewer;
        setDetached(hasNewer);
        setShowJump(hasNewer);
      }
      return false;
    }
    pinned.current = false;
    if (target.current !== id) setTarget(null);
    selectPhoto(message, 0);
    if (index >= 0) setReadingBack(true);
    setDetached(true);
    if (index >= 0 && center(id)) return true;
    // Distant targets may have no trustworthy measured offset. Mount their
    // window directly so the native JumpAnchor can center the real row.
    if (target.current !== id) replaceWindow(id);
    return true;
  }, [center, hasNewer, jumpTo, replaceWindow, setReadingBack, setTarget, target, thread, selectPhoto, notificationVisit]);
  useLayoutEffect(() => {
    if (!jump) return;
    const found = locate(jump.message);
    if (!found && jump.media) setError('Message no longer available.');
    onJump(found);
  }, [jump, locate, onJump]);

  // Draw the divider with the incoming row, even before focus. Keep it
  // through wake-up, but only use a confirmed archive row for navigation.
  const unread = chat.unreadByPeer?.[peer.id] ?? 0;
  const [frozenBoundary, setBoundary] = useState(initialUnread);
  const interrupted = !!jump || searchActive || picked.active || peer.saved || peer.deleted;
  const arrival = useArrivalDivider((!reading || resumeUnread) && !detached && !hasNewer && !interrupted,
    peer.id, thread, unread, chat.history?.firstUnread, arriving);
  const boundary = arrival ?? frozenBoundary;
  // As local reads sync, moving the separator to the next unseen row
  // would shift content under the reader.
  useLayoutEffect(() => {
    if (arrival) setBoundary(arrival);
    else if (!reading && !interrupted && !detached && !hasNewer && !unread && !arriving &&
        !chat.unreadPending && !chat.catchingUp) setBoundary(undefined);
  }, [arrival, reading, interrupted, detached, hasNewer, unread, arriving, chat.unreadPending, chat.catchingUp]);
  useLayoutEffect(() => {
    if (interrupted) {
      setResumedVisit(notificationVisit);
      return;
    }
    if (!reading) {
      if (pinned.current) setResumedVisit(undefined);
      return;
    }
    if (!resumeUnread) return;
    const first = chat.history?.firstUnread(peer.id);
    if (!first && (unread || arriving || arrival || chat.unreadPending || chat.catchingUp || chat.connection === 'connecting' ||
        chat.history?.previews?.some(item => inConversation(item, peer.id, account.id)))) return;
    // Notification Center can activate a chat before the first mailbox
    // update. Bound this grace period so an old, already read alert can't
    // steal the next live arrival. A known sync above can take longer.
    const grace = notificationVisit + 5000 - Date.now();
    if (!first && grace > 0) {
      const timer = setTimeout(() => {
        setResumedVisit(notificationVisit);
        setBoundary(undefined);
      }, grace);
      return () => clearTimeout(timer);
    }
    setResumedVisit(notificationVisit);
    if (!first) return setBoundary(undefined);
    // If the first unread row fits above the composer, leave the list
    // mounted and pinned even when more messages followed it in the batch.
    const row = thread.find(item => albumContains(item, first));
    if (!hasNewer && row && frozenBoundary && albumContains(row, frozenBoundary) && pinned.current && !target.current) {
      const frame = frames.current.get(albumKey(row));
      const { y, height } = viewport.current;
      if (frame && frame.height > 0 && frame.y >= y + transcriptTop &&
          frame.y + frame.height <= y + height - footerHeight) return;
    }
    if (row) setReadingBack(true);
    else if (!jumpTo(first)) return;
    pinned.current = false;
    setDetached(true);
    setBoundary(first);
    replaceWindow(first);
  }, [reading, unread, arriving, arrival, interrupted, notificationVisit, resumeUnread,
    chat.history, chat.unreadPending, chat.catchingUp, chat.connection, peer.id, account.id, hasNewer,
    thread, setReadingBack, jumpTo, replaceWindow, target, frozenBoundary, frames, viewport, transcriptTop, footerHeight]);

  const { change: typingChanged, stop: stopTyping } = useComposerTyping(peer, !peer.bot && focused && !editing && !picked.active, chat.setTyping);

  // Finder usually owns window focus during a drag. Only the visible route
  // may receive a drop, even when the previous chat is still animating out.
  const { composerID, preparing, canAttach, hovering } =
    usePhotoAttachments(peer, drafts, update, setError, active && !forwarding && photosEnabled && !command, attachment.takeDrop);
  const canAddMedia = active && !picked.active && !command && !draft.attachment && !attachment.phase &&
    !draft.images?.length && !preparing;
  const canAddFile = canAddMedia && supportsAttachments;
  const busy = preparing || !!attachment.phase || media.preparing;
  const keys = useBotKeyboard(bot, !botError && !editing && !draft.reply && !draft.images?.length &&
    !draft.attachment && !value && !busy && !picked.active && !searchActive, focused && active && !obscured);
  function closeKeys() {
    if (keys.pending) return;
    keys.pick(undefined);
    field.current?.focus();
  }
  const previewEnabled = active && !forwarding && !picked.active && !peer.bot && !peer.deleted && !command &&
    !editing && !busy && !draft.attachment && !draft.images?.length;
  const linkPreview = useComposerPreview(chat, peer.id, value, previewEnabled);
  const paste = linkPreview.paste;
  const pasteID = active && !forwarding && photosEnabled ? composerID : previewEnabled
    ? composerID.replace('photo-composer:', 'text-composer:') : undefined;
  useLayoutEffect(() => {
    if (!previewEnabled) return;
    const subscription = DeviceEventEmitter.addListener('PepperTextPaste', (event: { composer: string; insertedText: string }) => {
      if (event.composer === pasteID) paste(event.insertedText);
    });
    return () => subscription.remove();
  }, [paste, pasteID, previewEnabled]);
  // Selecting messages or opening the switcher doesn't create unsent work.
  const changedEdit = !!editing && canSaveRevision(editing, revision, revisionMentions);
  useLayoutEffect(() => {
    if (active) reportUpdateWork(drafts, changedEdit || saving || busy || gifs.sending);
  }, [active, drafts, draft, changedEdit, saving, busy, gifs.sending]);
  useLayoutEffect(() => {
    if (active) return () => reportUpdateWork(drafts, false);
  }, [active, drafts]);
  function removeAttachment() {
    const current = drafts.get(peer.id);
    if (!current?.attachment || current.attachment !== draft.attachment) return;
    discardDraft(current.attachment);
    update({ ...current, attachment: undefined, botVoiceRevision: undefined });
    field.current?.focus();
  }

  function cancelGif() {
    update({ ...draft, text: '' });
    field.current?.focus();
  }

  const startEdit = useCallback((item: Message) => {
    stopTyping();
    setError('');
    setRevision(item.body);
    setRevisionMentions(item.mentions);
    setEditing(item);
  }, [stopTyping]);
  // Set the caret only when a draft or edit is restored. During input leave
  // selection and IME composition to AppKit.
  useLayoutEffect(() => {
    selection.current = undefined;
    emoticon.current = {};
    const text = editing?.body ?? drafts.get(peer.id)?.text ?? '';
    if (!text) return;
    const range = editing ? { start: text.length, end: text.length } : restoredSelection(drafts, peer.id, text);
    // AppKit need not echo a programmatic selection before the next Back.
    if (!editing) selection.current = range;
    field.current?.setSelection(range.start, range.end);
  }, [editing, drafts, peer.id]);
  function endEdit() {
    setEditing(undefined);
    setRevision('');
    setRevisionMentions(undefined);
    setError('');
  }
  // Page eviction is not deletion. Check the full mailbox on sync, including
  // when reopening a draft whose original was deleted on another device.
  useLayoutEffect(() => {
    if (!chat.history) return;
    if (editing && !chat.history.locate(peer.id, editing)) endEdit();
    if (draft.reply && !chat.history.locate(peer.id, draft.reply)) {
      const current = drafts.get(peer.id);
      if (current?.reply === draft.reply) update({ ...current, reply: undefined });
    }
  }, [chat.history, chat.messages, draft.reply, drafts, editing, peer.id, update]);
  const canSave = editing && editMessage && !saving && !peer.deleted && changedEdit;
  async function saveEdit() {
    if (!canSave) return;
    setSaving(true);
    setError('');
    try {
      await editMessage(editing, emoticonSend(revision, emoticon.current.undo), revisionMentions);
      endEdit();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t save this edit.');
    } finally {
      setSaving(false);
    }
  }

  useImperativeHandle(ref, () => ({
    switchBlocked: picked.active || !!editing || saving || busy || gifs.active,
    position() {
      if (!editing) rememberSelection(drafts, peer.id, draft.text, selection.current);
      // The first wheel event can be the only scroll sample before ⌘K.
      // Pinning needs two samples to distinguish scrolling from a resize,
      // but for restoration we can use the visible viewport directly.
      if (target.current || (pinned.current && sizes.current.content - viewport.current.height - viewport.current.y < 1)) return;
      const top = viewport.current.y + transcriptTop;
      for (const row of thread) {
        const frame = read.frames.current.get(albumKey(row));
        if (frame && frame.y + frame.height > top && frame.y < viewport.current.y + viewport.current.height) {
          return { sender: row.sender, id: row.id, offset: frame.y - top };
        }
      }
    },
    selecting: picked.active,
    focus: () => { if (active) field.current?.focus(); },
    async finishQuality(request, choice) {
      if (request.peer !== peer.id || request.images !== drafts.get(peer.id)?.images ||
          !media.items.some(item => item.id === request.item.id && item.index === request.item.index)) return;
      if (choice && !busy) {
        setError('');
        if (choice === 'original') {
          try {
            const next = await media.original(request.item.id);
            if (next) update(next);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Couldn’t attach this file.');
          }
        } else media.select(choice.quality, choice.all ? undefined : request.item.id);
      }
      field.current?.focus();
    },
    dismissSelection() {
      if (!picked.active) return false;
      controls.cancel();
      return true;
    },
    dismissAction() {
      if (keys.open) { closeKeys(); return true; }
      if (bot.panel) return false;
      if (media.preparing) { media.cancel(); return true; }
      if (picker.key('Escape') === 'dismiss' || emoji.key('Escape') === 'dismiss') return true;
      if (command) { cancelGif(); return true; }
      if (editing) {
        if (!saving) endEdit();
        return true;
      }
      if (attachment.phase) attachment.cancel();
      else if (draft.attachment) removeAttachment();
      else if (draft.reply) update({ ...draft, reply: undefined });
      else return false;
      return true;
    },
  }));

  // Keep list props stable while typing, including after a reply is selected.
  const beginEdit = !peer.bot && editMessage && !editing && !busy ? startEdit : undefined;
  // Up is a shortcut for the last visible turn only. Preserve normal cursor
  // navigation in nonempty drafts, including a single space.
  const editLast = active && beginEdit && !peer.deleted && !hasNewer && !draft.text && !draft.reply &&
    !draft.images?.length && !draft.attachment && latest?.sender === account.id && peerId(latest, account.id) === peer.id &&
    !latest.botNotice && !latest.forwardedFrom && !messageLocation(latest) &&
    latest.status !== 'queued' && latest.status !== 'failed' ? latest : undefined;
  // Include the neighbors outside the visible page when deciding whether
  // the first name or the last portrait belongs on a boundary row.
  const runs = useMemo(() => {
    if (!peer.group) return;
    const neighbors = [...(before ? [before] : []), ...thread, ...(after ? [after] : [])];
    return thread.map((_, index) => groupRun(peer, neighbors, index + (before ? 1 : 0), account.id));
  }, [peer, before, thread, after, account.id]);
  const beginReply = useCallback((item: Message) => {
    update({ text: '', ...drafts.get(peer.id), reply: item });
    field.current?.focus();
  }, [drafts, peer.id, update]);
  const allowPhotoReply = chat.canReply && !botError && !peer.deleted && !forwarding && !busy && !editing && !saving && !picked.active;
  const [bubbleIDs] = useState(() => new Map<string, string>());
  const gallery = usePhotoGallery(peer.id, active, history.gallery, item => {
    if (!hasChatMessage(chat, peer.id, item)) return setError('Message no longer available.');
    if (searchActive) closeSearch();
    if (!locate(item)) setError('Message no longer available.');
  }, allowPhotoReply ? item => {
    if (chat.history && !chat.history.locate(peer.id, item)) return;
    if (searchActive) closeSearch();
    beginReply(item);
  } : undefined);
  useLayoutEffect(() => {
    if (gallery) return () => NativeModules.MessageDust?.cancel(gallery);
  }, [gallery, peer.id]);
  const replyPhoto = editing ? undefined : photoQuote(draft.reply);
  const openQuote = useCallback((item: Message) => {
    const photo = photoQuote(item);
    if (photo && gallery && NativeModules.MacWindow.showQuotedPhoto && photoReplyTarget(history.gallery(), photo.key)) {
      NativeModules.MacWindow.showQuotedPhoto(gallery, photo.key);
    } else locate(item);
  }, [gallery, history.gallery, locate]);
  const startSelection = useCallback((message: Message, album?: readonly Message[]) => {
    if (inlineSearch) closeSearch();
    if (album) picked.startAlbum(album);
    else picked.start(message);
  }, [picked.startAlbum, picked.start, inlineSearch, closeSearch]);
  const beginSelection = active && !forwarding && !busy && !editing && !saving && !flight && !picked.active
    ? startSelection : undefined;
  useSearchActions(publishSearch, chat, peer, closeSearch, beginSelection ? {
    reply: allowPhotoReply && !media.preparing ? beginReply : undefined,
    edit: beginEdit,
    forward: forward && (item => forward([item])),
    select: item => { if (locate(item)) picked.start(item); },
  } : {});
  const renderMessage = useCallback(({ item, index }: { item: AlbumRow; index: number }) =>
    item.botNotice ? <>
      {boundary && albumContains(item, boundary) && <UnreadDivider color={c.primary} />}
      <BotNotice peer={peer} row={item} c={c} Button={Button} chat={chat}
        onOpen={picked.active || searchActive ? undefined : bot.choose} />
    </> :
    <TranscriptBubble cardBody={bot.archive(item) && <Surface bot={bot} view={bot.archive(item)!}/>} item={item} slide={slides.get(albumKey(item))} selectPhoto={selectPhoto}
      unreadStart={!!boundary && albumContains(item, boundary)}
      beginSelection={beginSelection}
      peer={peer} before={thread[index - 1] ?? before} after={thread[index + 1] ?? after}
      highlight={highlight?.id === albumKey(item) ? highlight.opacity : undefined}
      searchTerm={searchMatch && albumContains(item, searchMatch.message) ? searchMatch.term : undefined}
      edit={beginEdit} forward={forward} times={times} reduceMotion={motion.reduce}
      visible={active && !gifs.active}
      run={runs?.[index]}
      tail={item === latest && !hasNewer ? motion.tail : undefined}
      receiptRef={item === latestOutgoing ? motion.receipt : undefined}
      retiringHeight={flight?.retiringReceipt?.key === albumKey(item) ? flight.retiringReceipt.height : undefined}
      narrow={narrow} photoWidth={item.image ? (item.sender === account.id ? sentPhotoWidth : photoWidth) : 0} gallery={gallery}
      slots={slots} moving={item === latest ? flight : undefined}
      // A mixed batch places its date on the first row and flies the last.
      dateMotion={flight?.date && !startsNewDay(item.createdAt, flight.message.createdAt) ? flight.date : undefined}
      reserveHeight={flight && !flight.to && flight.previous?.key === albumKey(item) ? flight.previous.height : undefined}
      quote={item.replyTo ? resolve(item.replyTo) : undefined} locate={openQuote}
      reply={editing || media.preparing ? undefined : beginReply} />,
    [bot, c, chat, searchActive, account.id, active, boundary, slides, selectPhoto, gifs.active, highlight, searchMatch, motion.reduce, runs, after, before, beginEdit, beginReply, forward, editing, media.preparing, beginSelection,
      flight, latest, latestOutgoing, hasNewer, motion.tail, motion.receipt, openQuote, resolve, narrow, gallery, peer, photoWidth, sentPhotoWidth, thread, times, slots]);

  const completionCaret = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const caret = completionCaret.current;
    completionCaret.current = undefined;
    if (caret !== undefined) field.current?.setSelection(caret, caret);
  }, [value]);
  function complete(next: { text: string; mentions: Mention[]; caret: number }) {
    if (next.text === value) return;
    emoticon.current = {};
    completionCaret.current = next.caret;
    edit(next.text, next.mentions);
    selection.current = { start: next.caret, end: next.caret };
    picker.selection(selection.current);
    emoji.selection(selection.current);
    field.current?.focus();
  }
  function chooseMention(choice: MentionChoice) {
    if (picker.menu) complete(insertMention(value, mentions, picker.menu, choice));
  }
  function searchGifs() {
    const next = gifShortcut(drafts.get(peer.id));
    if (next) complete(next);
  }
  function chooseEmoji(choice: string) {
    if (!emoji.menu || (!editing && drafts.get(peer.id)?.text !== value)) return;
    const next = insertEmoji(value, emoji.menu, choice);
    complete({ ...next, mentions: editMentions(value, next.text, mentions, emoji.menu) });
  }
  function changeText(text: string) {
    const change = textChanged(emoticon.current, value, text,
      !command && selection.current?.start === selection.current?.end);
    if (!change) return;
    onComposerInput();
    const next = change.replacement;
    if (next) complete({ ...next, mentions: editMentions(value, next.text, mentions) });
    else edit(text);
    emoticon.current = change.input;
  }
  function edit(text: string, tokens = editMentions(value, text, mentions, selection.current)) {
    if (editing) {
      setError('');
      setRevision(text);
      setRevisionMentions(tokens);
      return;
    }
    update({ ...drafts.get(peer.id), text, mentions: tokens });
    typingChanged(text);
  }
  function resetToLatest() {
    // A replacement page has no shared visible anchor. Reset both
    // the mounted range and AppKit's saved row.
    animatingToLatest.current = false;
    setResumedVisit(notificationVisit);
    setTarget(null);
    waiting.current = null;
    paging.current = null;
    lastScroll.current = null;
    sizes.current.content = 0;
    pinned.current = true;
    setDetached(false);
    setShowJump(false);
    setWindowId(value => value + 1);
    history.latest();
  }
  function jumpToLatest() {
    read.skipJump();
    const scroll = lastScroll.current;
    // AppKit animates to a fixed offset. A virtualized tail can move by
    // screens as its spacers become measured rows. Mount the live page
    // under TranscriptAnchor unless the real tail is already nearby.
    if (hasNewer || motion.reduce || !list.current || !latest || !frames.current.has(albumKey(latest)) ||
        !scroll || !observedPage(scroll, sizes.current) ||
        !canAnimateToLatest(distanceFromEnd(scroll), sizes.current.viewport)) return resetToLatest();
    setResumedVisit(notificationVisit);
    setTarget(null);
    animatingToLatest.current = true;
    list.current.scrollTo({ y: sizes.current.content - sizes.current.viewport, animated: true });
  }
  async function submit(gif?: ChatImage) {
    if (botError || forwarding) return;
    if (editing) return void saveEdit();
    const current = drafts.get(peer.id);
    const file = current?.attachment;
    if (gif && (!gifs.active || current?.text !== value || current.images?.length || file)) return;
    if (!peer.bot && !gif && !file && gifQuery(current?.text ?? '') !== null) return;
    const outgoing = gif ? { text: '', images: [gif], reply: current?.reply } : current;
    if (!outgoing || !hasContent(outgoing) || peer.deleted || busy || invalidVoice) return;
    const mediaError = botMediaError(peer, outgoing);
    if (mediaError) return setError(mediaError);
    if (outgoing.attachment?.localFileId && !chat.canSendLargeFiles) return setError('Update your node to send larger files.');
    const text = emoticonSend(outgoing.text, emoticon.current.undo);
    let prepared = outgoing;
    if (!gif && media.items.length) {
      if (!media.available) return setError('Choose a quality for your attachments.');
      setError('');
      try {
        const next = await media.prepare(outgoing);
        if (!next) return;
        prepared = next;
      } catch (cause) {
        return setError(cause instanceof Error ? cause.message : 'Couldn’t prepare this media.');
      }
    }
    try {
      const result = sendDraft(chat, peer.id, { ...prepared, text }, linkPreview.submission(text));
      if (result.error) return setError(result.error);
      const { sent, stack, image } = result;
      if (!pinned.current) resetToLatest();
      else {
        // Once enqueued, animate the bounded draft preview. Decoding a
        // full-size export here would stall the first frame on the UI thread.
        const preview = stack ? outgoing.images?.[0] : outgoing.images?.at(-1);
        const uri = preview && draftPoster(preview);
        if (!image || uri) motion.launch(field.current, sent, { footerHeight, typingHeight, uri, stack,
          singlePhoto: prepared.images?.length === 1 && !prepared.images[0].kind && !sent.replyTo });
      }
      // A synchronous preview-store invalidation must not expose the new
      // row before the measured origin has been installed.
      linkPreview.clear();
      setResumedVisit(notificationVisit);
      setTarget(null);
      setFooterHeight(composerHeight + inset);
      stopTyping();
      emoticon.current = {};
      update({ text: '' });
      field.current?.focus();
      pinned.current = true;
      setShowJump(false);
    } catch { setError('Couldn’t save this message. Your draft is still here.'); }
  }

  return <View ref={motion.stage} collapsable={false} testID={canAttach ? 'photo-drop:' + composerID : 'photo-drop:disabled'}
    style={s.fill} onLayout={({ nativeEvent: { layout } }) => {
    if (layout.width > 0) setPaneWidth(layout.width);
    if (layout.height > 0) setPaneHeight(layout.height);
    if (flight && (layout.width !== flight.stage.width || layout.height !== flight.stage.height)) motion.stop();
  }}>
    <View style={[s.fill, !!bot.panel && { opacity: 0 }]} pointerEvents={bot.panel ? 'none' : 'box-none'}
      accessibilityElementsHidden={!!bot.panel}>
    <CodeClipboard colors={c} bottom={footerHeight + 10}>
    <BubbleIDs.Provider value={bubbleIDs}>
    <DeletionMotion chat={chat} peer={peer.id} rows={thread}
      beforeRemoval={gallery && !motion.reduce && !peer.deleted ? keys => {
        const ids = keys.flatMap(key => bubbleIDs.get(key) ?? []);
        if (ids.length) NativeModules.MessageDust?.removeRows?.(ids, gallery, closeGap.duration, closeGap.curve);
      } : undefined}>
    <DateHeaders ref={read.dates} rows={thread} before={before} frames={read.frames} top={transcriptTop}
      colors={c} Glass={Glass} reduce={motion.reduce}>
    {latest || events.tail.length > 0 || typingSlot > 0 ? <Animated.View testID={active && !forwarding && !picked.active && !times.inline ? times.id : undefined}
      style={[s.fill, flight && { transform: [{ translateY: flight.atOrigin ? flight.to!.lift : flight.lift }] }]}>
      {!times.inline && <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }}
        menuOptions={{ menuId: times.id, showingTimes: times.shown }}
        onMessageAction={({ nativeEvent }) => times.show(nativeEvent.action === 'showTimes')} />}
      <BubbleWidths value={bubbleWidths}>
      <PortraitStage.Provider value={motion.stage}>
      <AvatarInset.Provider value={footerHeight}>
      <Selection.Provider value={selecting}>
      <MapPreviewsEnabled.Provider value={focused && !gifs.active && !read.restoring}>
      <TranscriptList key={windowId} ref={list} data={thread} metrics={read.metrics} top={transcriptTop} acceptsScroll={acceptsScroll}
      cards={reading && !picked.active && !searchActive ? bot.app : undefined} bottom={footerHeight}
      events={events} renderEvent={record => 'surface' in record ?
        <BotCard bot={bot} view={record}/> : <View key={'call:' + record.id} style={[s.center, { height: callEventHeight }]}>
        <CallButton peer={peer} record={record} selecting={picked.active}/>
      </View>}
      paging={paging} destination={read.target.current} paneHeight={paneHeight}
      maintainVisibleContentPosition={detached ? { minIndexForVisible: 1 } : undefined}
      footer={<View pointerEvents="none">
        <OverlayScroller />
        {!detached && !hasNewer && <TranscriptAnchor style={{ position: 'absolute', width: 1, height: 1 }} />}
        <TypingSpace key={latest && albumKey(latest)} height={typingSlot} immediate={motion.reduce || detached} />
        {typingSlot > 0 && <Animated.View style={{ position: 'absolute', left: 0, bottom: groupGap,
          transform: counterLift ? [{ translateY: counterLift }] : undefined }}>
          <TypingIndicator peer={peer} accountId={account.id} ids={chat.typingMembers?.[peer.id]}
            avatar={(person, size) => <Avatar person={person} size={size} />} background={c.background}
            color={c.surface} dotColor={c.text} reduceMotion={motion.reduce} />
        </Animated.View>}
      </View>}
      contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: inset, paddingBottom: footerHeight + listGap }}
      onLayout={({ nativeEvent: { layout } }) => {
        const resized = sizes.current.viewport !== layout.height;
        sizes.current.viewport = read.viewport.current.height = layout.height;
        if (resized && animatingToLatest.current) return resetToLatest();
        if (target.current) {
          const row = thread.find(item => matchesTarget(target.current, item));
          if (row) center(albumKey(row));
        }
        syncViewport();
      }}
      onContentSizeChange={(_, height) => {
        // A resize or composer change invalidates even a short animation.
        if (animatingToLatest.current && sizes.current.content !== height) return resetToLatest();
        sizes.current.content = height;
        if (target.current) {
          const row = thread.find(item => matchesTarget(target.current, item));
          if (row) center(albumKey(row));
        }
        syncViewport();
        // A tall window can fit a whole page, leaving no scroll gesture
        // to request the next one. Wait for the last cell to be measured.
        if (height <= sizes.current.viewport && history.hasOlder && !hasNewer && latest &&
            read.frames.current.has(albumKey(latest))) history.loadOlder();
      }}
      onScrollBeginDrag={() => { animatingToLatest.current = false; }}
      onScroll={({ nativeEvent: e }) => {
        const prev = lastScroll.current;
        lastScroll.current = e;
        const moved = Math.abs(read.viewport.current.y - e.contentOffset.y) >= 1;
        read.viewport.current.y = e.contentOffset.y;
        const sameLayout = prev && prev.layoutMeasurement.width === e.layoutMeasurement.width &&
          prev.layoutMeasurement.height === e.layoutMeasurement.height &&
          prev.contentSize.width === e.contentSize.width && prev.contentSize.height === e.contentSize.height;
        read.dates.current?.scroll(e.contentOffset.y, !!sameLayout && prev.contentOffset.y !== e.contentOffset.y);
        read.schedule(!!sameLayout);
        if (moved && sameLayout && resumeUnread) setResumedVisit(notificationVisit);
        // A resize or new message can send scroll events before the content
        // settles. Only movement within the same viewport leaves the bottom.
        const distance = distanceFromEnd(e);
        const wasPinned = pinned.current;
        if (distance < 1) {
          animatingToLatest.current = false;
          pinned.current = !hasNewer;
        } else if ((sameLayout && prev.contentOffset.y > e.contentOffset.y) ||
            (!prev && moved && observedPage(e, sizes.current))) {
          animatingToLatest.current = false;
          pinned.current = false;
        }
        if (wasPinned !== pinned.current) {
          setReadingBack(!pinned.current);
          setDetached(!pinned.current);
        }
        // Even a small deliberate scroll releases the live edge. Keep the
        // jump control out of the way until there is something to jump over.
        const show = !pinned.current && distance >= jumpThreshold;
        if (show !== showJump) setShowJump(show);
        if (pinned.current || !detached) return;
        pageAtEdge(e);
      }}
      keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      scrollEventThrottle={16} Cell={read.Cell}
      renderItem={renderMessage} />
      </MapPreviewsEnabled.Provider>
      </Selection.Provider>
      </AvatarInset.Provider>
      </PortraitStage.Provider>
      </BubbleWidths></Animated.View>
      : <View style={[s.fill, s.center, { gap: 12 }]}>
        <Avatar person={peer} size={64} />
        {peer.bot ? <BotIntro person={peer} c={c} /> : peer.saved ? <>
          <Text style={[s.name, { color: c.text, fontSize: 17 }]}>{peer.name}</Text>
          <Text style={[s.note, { color: c.muted, maxWidth: 232, textAlign: 'center' }]}>
            Keep notes, files and links here across your devices.
          </Text>
        </> : empty && <>
          <Note>{empty.label}</Note>
          {empty.reconnect && <Button label="Reconnect" onPress={empty.reconnect} />}
        </>}
      </View>}
    </DateHeaders>
    </DeletionMotion>
    </BubbleIDs.Provider>
    </CodeClipboard>
    {/* Toolbar glass provides contrast locally. Only fade beneath the composer. */}
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: footerHeight,
      experimental_backgroundImage: `linear-gradient(to top, ${c.background}, ${c.background}DA 54%, ${c.background}00)` }} />
    </View>
    {bot.tabs && <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, right: 0,
      height: headerHeight, backgroundColor: c.background }}/>}
    <BotPanel bot={bot} top={headerHeight}/>
    <Animated.View testID="conversation-toolbar" pointerEvents="box-none"
      style={[s.row, { position: 'absolute', top: chatToolbar.top, gap: chatToolbar.gap, left: inset, right: inset, opacity: toolbarOpacity }]}>
      {picked.active ? <SelectionTitle controls={controls} /> : inlineSearch ? null : <>
      {back && <ChatBackBadge counts={backLabel ? undefined : chat.unreadByPeer} peer={peer.id} colors={c} desktop toSearch={backToSearch}>
        {label => <GlassButton toolbarButton label={(!backToSearch && backLabel) || label} onPress={back} style={toolbarCircle}>
          <Glyph name="chevron.left" size={16} color={c.primary} />
        </GlassButton>}
      </ChatBackBadge>}
      <GlassButton toolbarButton testID={previewId}
        onLongPress={preview} keyDownEvents={[{ key: 'F10', shiftKey: true }]}
        onKeyDown={({ nativeEvent }) => { if (nativeEvent.shiftKey && nativeEvent.key === 'F10') preview(); }}
        accessibilityActions={[{ name: 'Preview profile' }]} onAccessibilityAction={preview}
        label={peer.name + (peer.bot ? ', Bot' : '') + (present ? ', Online' : '') +
          (connectionTitle ? ', Pepper ' + connectionTitle : '') + (peer.group ? ', group details' : ', profile')}
        onPress={() => { field.current?.blur(); details(); }}
        style={[s.row, { flexShrink: 1, height: 36, paddingLeft: 4, paddingRight: 13, gap: 7, borderRadius: 18,
          cursor: 'default' }]}>
        <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }}
          menuOptions={{ menuId: previewId }} onMessageAction={preview} />
        <View pointerEvents="none" style={hiddenIdentity}>
          <Avatar person={peer} size={28} />
          {!connectionTitle && <OnlineDot size={28} online={present} reduceMotion={motion.reduce} colors={c} background={c.surface} />}
        </View>
        <View pointerEvents="none" style={[{ flexShrink: 1, height: 28, justifyContent: 'center', alignItems: 'flex-start' }, hiddenIdentity]}>
          <Text style={[s.name, { color: c.text, maxWidth: '100%' }, connectionTitle && { lineHeight: 16 },
            dark && { textShadowColor: c.background, textShadowRadius: 1.5, textShadowOffset: { width: 0, height: 0 } }]}
            numberOfLines={1} onLayout={({ nativeEvent: { layout } }) => {
              if (transition) transition.header.current = {
                id: peer.id, left: photoLeft, labelWidth: layout.width,
                labelCenter: (chatToolbar.size - avatarSize) / 2 + layout.y + layout.height / 2,
              };
            }}>{peer.name}</Text>
          {connectionTitle && <ConversationStatus title={connectionTitle} reduced={motion.reduce} />}
        </View>
        <Glyph name="chevron.right" color={c.muted} size={11} />
      </GlassButton>
      <View pointerEvents="none" style={s.fill} />
      <ToolbarActions search={peer.deleted ? undefined : find} sidebar={sidebar} />
      </>}
    </Animated.View>
    <View style={[StyleSheet.absoluteFill, !!bot.panel && { opacity: 0 }]} pointerEvents={bot.panel ? 'none' : 'box-none'}
      accessibilityElementsHidden={!!bot.panel}>
    <JumpToLatest visible={showJump || (detached && hasNewer)} unread={chat.unreadByPeer?.[peer.id]}
      reduce={motion.reduce} bottom={footerHeight + 8} right={inset} jump={jumpToLatest} />
    {picker.menu && <MentionPanel menu={picker.menu} index={picker.selected} onHoverIndex={picker.setIndex} choose={chooseMention} colors={c}
      avatar={(person, size) => <Avatar person={person} size={size} />} reduce={motion.reduce}
      bottom={footerHeight + 6} inset={inset} available={paneHeight - footerHeight - transcriptTop - 10} />}
    {emoji.menu && <EmojiStrip menu={emoji.menu} index={emoji.selected} select={emoji.setIndex} choose={chooseEmoji}
      dismiss={() => emoji.setIndex()} bottom={footerHeight + 6} available={paneWidth - 2 * inset}
      inset={Math.max(inset, (paneWidth - maxTextBubble - slots) / 2)} />}
    {gifs.active && <GifPanel search={gifs} reduce={motion.reduce} bottom={footerHeight + 6}
      width={Math.min(gifPanel.width, paneWidth - 2 * inset)}
      height={Math.max(90, Math.min(gifPanel.height, paneHeight - footerHeight - headerHeight - 10, paneHeight * 0.62))}
      choose={item => void gifs.choose(item, submit)} />}
    {/* Keep the three action glyphs mounted. Reusing the composer's image
        surfaces can cross-fade stale symbols into the buttons on macOS. */}
    <Animated.View pointerEvents={picked.active ? 'box-none' : 'none'} accessibilityElementsHidden={!picked.active}
      style={{ position: 'absolute', zIndex: 2, left: inset, right: inset,
        bottom: inset, gap: 6, opacity: selecting?.progress ?? 0 }}>
      <SelectionBar controls={controls} forward={forward} />
    </Animated.View>
    {/* Preserve the draft's inset while the action bar replaces it. */}
    {!picked.active && <Animated.View pointerEvents="box-none" style={{ position: 'absolute', zIndex: 2, left: inset, right: inset,
      bottom: 0, paddingBottom: inset, gap: 6, opacity: toolbarOpacity }}
      onLayout={e => setFooterHeight(e.nativeEvent.layout.height)}>
      <BotKeys bot={bot} keys={keys} close={closeKeys} height={paneHeight} width={maxTextBubble + slots}/>
      {botError || peer.deleted ? <Glass style={[s.center, { padding: 10 }]}><Note>{botError || 'This account has been deleted.'}</Note></Glass>
        : <View pointerEvents="box-none" style={[s.row, { alignItems: 'flex-end', width: '100%',
          maxWidth: maxTextBubble + slots, alignSelf: 'center' }]}>
          {!editing && (supportsPhotos || supportsAttachments) && <View ref={attachment.anchor} collapsable={false}>
            <GlassButton label={peer.bot ? 'Attach photo' : canAddFile ? 'Add attachment' : 'Attach photos or videos'}
              disabled={!canAttach && !canAddFile} style={circle} onPress={() => {
                keys.pick(undefined);
                const photos = () => {
                  field.current?.focus();
                  NativeModules.MacWindow.pickPhotos(composerID);
                };
                if (canAddFile) attachment.choose(canAttach ? photos : undefined,
                  canAttach && allowGif && !value ? searchGifs : undefined);
                else photos();
              }}>
              <Glyph name="plus" size={18} color={c.primary} />
            </GlassButton>
          </View>}
          <Glass testID={pasteID} style={s.fill}
            backdropTop={emptyGlass?.backdropTop}>
            {/* NSTextView uses symmetric insets. Constrain its actual width for
                a caption, keeping the trailing space in the glass clickable. */}
            {limitCaption && <MacPressable accessible={false} focusable={false} onPress={() => field.current?.focus()}
              style={{ position: 'absolute', left: captionWidth, right: 0, top: 0, bottom: 0 }} />}
            {context && <ComposerContext message={context} peer={peer} accountId={account.id} colors={c} previewRef={motion.reply}
              label={replyPhoto?.label} thumbnail={replyPhoto && <QuoteThumbnail key={replyPhoto.key} item={context} />}
              wrapPreview={replyPhoto && gallery ? preview => <MacPressable accessibilityRole="button" focusable
                accessibilityLabel={'Open ' + replyPhoto.label} style={{ cursor: 'pointer' }}
                onPress={() => openQuote(context)}>{preview}</MacPressable> : undefined}
              pencil={editing && <Glyph name="pencil" color={c.primary} size={16} />}>
              <Button label={editing ? 'Cancel edit' : 'Cancel reply'} disabled={saving || media.preparing}
                onPress={editing ? endEdit : () => update({ ...draft, reply: undefined })}
                style={editing ? { width: 30, paddingHorizontal: 0 } : circle}>
                <Glyph name="xmark.circle.fill" color={c.muted} size={16} />
              </Button>
            </ComposerContext>}
            {linkPreview.href && <LinkSlot key={linkPreview.href} holding={!!linkPreview.card} reduce={motion.reduce}>
              {linkPreview.card && <DraftLink cardRef={motion.link} card={linkPreview.card} height={paneHeight} reply={!!draft.reply}
                reduce={motion.reduce} dismiss={() => { linkPreview.dismiss(); field.current?.focus(); }} />}
            </LinkSlot>}
            {audience && <View style={{ paddingTop: 8, paddingHorizontal: 12 }}><Note>{audience}</Note></View>}
            {attachment.phase && attachment.phase !== 'file' && <VoiceRecorder {...attachment} />}
            {transcriptChoice && <Button label={transcriptChoice.label} onPress={transcriptChoice.open}
              style={{ alignSelf: 'center', marginTop: 4 }} />}
            {!editing && draft.attachment && <DraftAttachment ref={motion.thumbnail} attachment={draft.attachment} remove={removeAttachment} />}
            {!editing && !!draft.images?.length && <DraftPhotos ref={motion.thumbnail} images={draft.images}
              items={media.items} disabled={busy || forwarding}
              open={item => {
                if (!draft.images || busy || forwarding) return;
                field.current?.blur();
                openQuality({ peer: peer.id, images: draft.images, items: media.items, item });
              }} remove={index => {
                update({ ...draft, botPhotoRevision: undefined, images: draft.images?.filter((_, i) => i !== index) });
                field.current?.focus();
              }} />}
            {(!!error || preparing || attachment.phase === 'file' || (command && !gifs.active)) && <View style={{ paddingTop: 8, paddingHorizontal: 12 }}>
              <Note error={!!error}>{error || (preparing || attachment.phase === 'file' ? 'Preparing media…' : draft.images?.length ?
                'Remove attachments to search GIFs.' : 'Update your node to send GIFs.')}</Note>
            </View>}
            {gifs.active && value.length === 5 && <GifHint
              style={{ position: 'absolute', left: bubbleInsets.paddingHorizontal, bottom: 9, flexDirection: 'row' }}>
              <Text style={{ ...textMetrics, color: 'transparent' }}>{value}</Text>
              <Text style={{ ...textMetrics, color: c.muted }}> Search GIFs</Text>
            </GifHint>}
            {/* NSTextView skips JS key handling during IME composition. */}
            <TextInput testID="composer" nativeID="pepper-composer" key={editing ? 'edit' : 'draft'} ref={field} enableFocusRing={false} autoFocus={active && !underMenu && (!searchActive || !!editing)} multiline
              onLayout={prepareEditor} caretHidden={!!emptyGlass}
              {...editorText(value, mentions, peer, account)} editable={active && !saving && !media.preparing && !botRecording}
              placeholder={flight || botRecording ? '' : editing?.image || editing?.attachment ||
                (!editing && (draft.attachment || (peer.bot && draft.images?.length))) ? 'Caption' : 'Message'}
              accessibilityLabel={editing ? editTitle(editing) : 'Message'}
              accessibilityHint={emoji.menu ? 'Arrow keys to choose an emoji, Return or Tab to insert, Escape to dismiss' :
                command ? 'Choose a GIF to send, Escape to cancel' :
                editing ? 'Return to save, Escape to cancel' : 'Return to send, Shift-Return for a new line'}
              placeholderTextColor={c.muted}
              onPressIn={() => keys.pick(undefined)}
              onChangeText={changeText}
              onBlur={() => {
                // Clicking Send can blur the editor before onPress runs.
                const { undo } = emoticon.current;
                emoticon.current = undo?.pending ? { undo } : {};
                emoji.selection();
                flush();
                stopTyping();
              }}
              onScroll={event => { motion.scroll.current = event.nativeEvent.contentOffset.y; }}
              onSelectionChange={({ nativeEvent }) => {
                // Fabric echoes the pre-conversion text with its old caret.
                // Applying it would overwrite the substitution in edit mode.
                if ('text' in nativeEvent && nativeEvent.text === emoticon.current.raw) return;
                // AppKit can report the first edit to prefilled text only
                // with the caret event, even for a single backspace.
                if (editing && 'text' in nativeEvent && typeof nativeEvent.text === 'string' && nativeEvent.text !== revision) {
                  changeText(nativeEvent.text);
                  if (emoticon.current.raw !== undefined) return;
                }
                emoticon.current = selectionChanged(emoticon.current, nativeEvent.selection);
                // AppKit may deliver this before or after the matching text.
                // Both menus use its absolute range, never a second edit delta.
                picker.selection(nativeEvent.selection);
                emoji.selection(nativeEvent.selection);
                selection.current = nativeEvent.selection;
              }}
              keyDownEvents={emoji.menu ? emojiKeys : picker.menu ? pickerKeys : editLast ? editKeys : submitKeys}
              onKeyDown={({ nativeEvent: e }) => {
                // Only suppress duplicate callbacks from the same edit.
                emoticon.current = { undo: emoticon.current.undo };
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                emoticon.current.key = e.key;
                if (emoji.menu && !e.shiftKey) {
                  const result = emoji.key(e.key);
                  if (result === 'choose') return chooseEmoji(emoji.menu.choices[emoji.selected]);
                  if (result !== undefined) return;
                }
                if (picker.menu && !e.shiftKey) {
                  const result = picker.key(e.key);
                  if (result === 'choose') return chooseMention(picker.menu.choices[picker.selected]);
                  if (result !== undefined) return;
                }
                if (e.key === 'ArrowUp' && !e.shiftKey && editLast && !drafts.has(peer.id)) return beginEdit?.(editLast);
                if (e.key === 'Enter' && !e.shiftKey) submit();
              }}
              style={{ ...textMetrics, color: c.text, backgroundColor: 'transparent',
                minHeight: composerHeight, maxHeight: !value ? composerHeight : draftLimit,
                maxWidth: limitCaption ? captionWidth : undefined,
                paddingVertical: 8, paddingHorizontal: bubbleInsets.paddingHorizontal,
                // NSTextView has symmetric insets. Reserve the keyboard button outside the editor.
                ...(botRecording && { ...botVoiceEditorSize, paddingVertical: 0 }),
                ...(keys.available && { marginRight: 40 - bubbleInsets.paddingHorizontal }) }} />
            <KeyboardButton keys={keys} close={closeKeys}/>
          </Glass>
          <Animated.View style={emptyGlass && { opacity: emptyGlass.sendOpacity }}>
            {/* Keep the thumbnail and caption at their launch coordinates throughout export. */}
            {media.preparing ? <GlassButton label="Cancel preparing media" onPress={media.cancel} style={circle}>
              <Glyph name="xmark" size={16} color={c.primary} />
            </GlassButton> : command ? <GlassButton label="Cancel GIF search" onPress={cancelGif} style={circle}>
              <Glyph name="xmark" size={16} color={c.muted} />
            </GlassButton> : canAddMedia && supportsVoice && attachment.canRecord && !value && !editing && !forwarding && !flight ?
              <GlassButton label="Record Voice Message" onPress={attachment.record} style={circle}>
                <VoiceRecordIcon color={c.muted} />
              </GlassButton> : <Button label={editing ? 'Save edit' : 'Send'} primary onPress={() => submit()} style={circle}
              disabled={editing ? !canSave : busy || invalidVoice || !media.available || !hasContent(draft)}>
              <Glyph name={editing ? 'checkmark' : 'arrow.up'} size={18} color={c.onPrimary} />
            </Button>}
          </Animated.View>
        </View>}
    </Animated.View>}
    </View>
    {hovering && <PhotoDropFeedback />}
    {flight && <SendingBubble key={galleryKey(flight.message)} flight={flight} photoWidth={sentPhotoWidth} finish={motion.stop}
      draftGrowth={flight.glass && !emptyGlass ? Math.max(0, footerHeight - composerHeight - inset) : undefined}
      showTimestamps={times.inline} quote={flight.message.replyTo && <Quote message={resolve(flight.message.replyTo)} peer={peer} />}>
      {flight.message.attachment && <AttachmentContents info={flight.message.attachment} outgoing />}
    </SendingBubble>}
  </View>;
}
