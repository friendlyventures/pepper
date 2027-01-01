import { QuickAdd } from './QuickAdd';
import { useSearchActions, type PublishSearchActions } from '../../shared/searchActions';
import { messageCopy } from '../../shared/messageCopy';
import { navigatePane } from './navigation';
import { messageLocation } from '../../../mobile/location';
import { OpenLocation, useLocationViewer } from '../../shared/useLocationViewer';
import { LocationCard, LocationViewer, MapPreviewsEnabled } from './Location';
import { Component, type ReactNode, type RefObject, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellOff, ChevronDown, ChevronLeft, ChevronRight, MapPin, X } from 'lucide-react';
import { SendingClock } from './SendingClock';
import { matchRange } from '../../../mobile/useChatSearch';
import { foldSearch } from '../../../mobile/searchIndex';
import { useConversationTitle } from '../../../mobile/useConnectionTitle';
import { useChat, useReactionReceipts, VoicePreviewsEnabled } from '../../../mobile/chatContext';
import { useTypingHeads } from '../../../mobile/useTypingHeads';
import { groupMemberProfile, groupRun, peerId, reactionPills, showGroupAuthor } from '../../../mobile/groups';
import { messageContent, pendingLink } from '../../../mobile/links/preview';
import { emojiReplyMetrics, largeEmoji } from '../../../mobile/largeEmoji';
import type { WebLink } from '../../../mobile/links/messageLinks';
import { linkCaption, linkCard, loadingLinkAspect, loadingLinkWidth } from '../../../mobile/links/linkCard';
import { CodeCopy } from '../../../mobile/links/CodeCopy';
import { MentionProfile } from './Mentions';
import { mentionMember, validMentions } from '../../../mobile/mentions';
import { MessageRuns, writeCode } from './MessageRuns';
import { albumCaption, albumContains, albumKey, unreadRows, isAlbumPhoto, type AlbumRow } from '../../../mobile/albums';
import { canForward } from '../../../mobile/forwarding';
import { useMessageSelection, type MessageSelection } from '../../../mobile/useMessageSelection';
import { AlbumGrid, RowCheck, SelectionActions } from './chatSelection';
import { ForwardDialog, ForwardLabel } from './ForwardDialog';
import { PhotoStack } from './PhotoStack';
import { PhotoUpload } from './TransferProgress';
import { galleryKey, hasChatMessage } from '../../../mobile/mediaGallery';
import { photoQuote, photoReplyTarget } from '../../shared/photoReply';
import { useArrivalDivider } from '../../../mobile/useArrivalDivider';
import { useConversationHistory, useGallery } from '../../../mobile/useConversationHistory';
import { jumpToLatestLabel } from '../../../mobile/jumpToLatest';
import { canAnimateToLatest } from '../../shared/layout';
import { checkDiameter, checkGutter, selectionEnterMs, selectionExitMs } from '../../shared/selectionMotion';
import { avatarSize, bubbleInsets, emptyNotice, jumpThreshold, receiptPlacement, replyOrigin } from '../../shared/transcript';
import { portraitRange } from '../../../mobile/portraitMotion';
import { contactOnline, contactTyping, type Message, type MessageRef, type Person } from '../../../mobile/model';
import { localTime } from '../../../mobile/localClock';
import { dayTitle, startsNewDay } from '../../../mobile/transcriptDates';
import { linkFlightDuration, photoFlightFrames, photoFlightDuration, sendDateFadeStart } from '../../shared/sendMotion';
import { DatePin, dateStyle } from './DatePin';
import { canDiscardFailed, readReceiptTime, receiptFor } from '../../../mobile/receipt';
import { receiptPrefix, receiptRow } from '../../../mobile/receiptRow';
import { useShowTimestamps } from '../../../mobile/showTimestamps';
import { trackReads } from './trackReads';
import { trackTextCursor } from './trackTextCursor';
import { ReactionStrip } from './ReactionStrip';
import { OverlayScrollbar } from './OverlayScrollbar';
import { Avatar, OnlineDot } from './Avatar';
import { ProfilePreview } from './ProfilePreview';
import type { SidebarAction } from '../../shared/transcript';
import { appRoute, tabHeight, withBotCards, type ChatEvent, type BotDestination } from '../../shared/botSurfaces';
import { useAppPage, useBotApp } from '../../shared/useBotApp';
import { AppMenu, AppError, BotPanel, BotCard, Surface } from './BotApp';
import { callEventHeight } from '../../shared/callDisplay';
import { useCallProbe, useCallTimeline } from '../../shared/useCalls';
import { CallButton, PeerProfile, ToolbarActions } from './PeerProfile';
import { Composer, desktopChatStyle, Quote, type Draft, type Action, type Launch } from './chatComposer';
import { DeleteMessageDialog, MessageMenu, type MenuTarget } from './chatMenu';
import { DeletionMotion } from '../../shared/deletionMotion';
import { useMessageDeletion } from './chatDeletion';
import { BubblePhoto, Gallery, type PhotoSelection } from './chatPhotos';
import { AttachmentRow, stopVoicePreview } from './AttachmentRow';
import { showAlertChoices, timesMenu } from './shell';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { notificationLabel } from '../../shared/chatMute';
import { openWebLink } from './openWebLink';
import { botSendError, canReactToMessage, canSendBotPhoto } from '../../../mobile/bots';
import { deliveryCaption } from '../../shared/botContacts';
import { BotIntro, BotNotice } from './Bots';
import { Glass } from './Glass';
import './chat.css';

const fade = portraitRange(avatarSize);
const emojiReplyStyle = {
  '--quote-min': emojiReplyMetrics.minWidth + 'px',
  '--quote-max': emojiReplyMetrics.maxWidth + 'px',
  '--quote-gap': emojiReplyMetrics.gap + 'px',
  '--quote-stacked-gap': emojiReplyMetrics.stackedGap + 'px',
};
const portraitStyle = {
  '--portrait-size': avatarSize + 'px',
  '--portrait-start': fade.start + 'px',
  '--portrait-end': fade.end + 'px',
  '--portrait-scale': 1 - fade.shrink,
  '--portrait-reduced-start': portraitRange(avatarSize, true).start + 'px',
};

const selectionStyle = {
  '--check-gutter': checkGutter + 'px',
  '--check-diameter': checkDiameter + 'px',
  '--select-enter': selectionEnterMs + 'ms',
  '--select-exit': selectionExitMs + 'ms',
};

export type { Draft } from './chatComposer';

// Move the real bubble and reveal its caption at the final line measure.
// Lock its layout box so growing the photo never moves the rows above it.
function flyPhoto(bubble: HTMLElement, photo: Element, from: DOMRect, to: DOMRect, timing: KeyframeAnimationOptions) {
  const height = bubble.getBoundingClientRect().height;
  const dw = to.width - from.width, dh = to.height - from.height;
  const frames = photoFlightFrames(dw, dh).map(({ p, grow, inset, arc }) => {
    const x = (from.left - to.left) * (1 - p) + inset;
    const y = (from.top - to.top) * (1 - p) - arc;
    const right = dw * (1 - grow);
    const bottom = dh * (1 - grow) + (height - to.height) * (1 - p);
    return {
      image: { width: to.width - right + 'px', height: from.height + dh * grow + 'px' },
      box: { transform: 'translate(' + x + 'px,' + y + 'px)', height: height + 'px', overflow: 'visible',
        clipPath: 'inset(0 ' + right + 'px ' + bottom + 'px 0 round ' + (12 + 3 * p) + 'px)' },
    };
  });
  photo.animate(frames.map(frame => frame.image), timing);
  photo.querySelector('.chat-transfer')?.animate([{ opacity: 0 }, { opacity: 1 }],
    { delay: photoFlightDuration * .65, duration: photoFlightDuration * .35, fill: 'backwards' });
  return bubble.animate(frames.map(frame => frame.box), timing);
}

const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Keep the transcript's line measure and image frame throughout the move.
// In short windows a thumbnail starts in the composer. Reveal the tall
// artwork from behind its caption instead of flattening the entire picture.
function flyLink(bubble: HTMLElement, card: Element, motion: Launch, timing: KeyframeAnimationOptions) {
  const from = motion.link!;
  const to = bubble.getBoundingClientRect();
  // Match the card itself. Surrounding text should neither push it away
  // from the draft origin nor stretch the artwork to a long line.
  const body = bubble.querySelector('.chat-text');
  const target = body ? card.getBoundingClientRect() : to;
  const top = !body && motion.reply ? motion.reply.top : from.top;
  const scaleX = from.width / target.width;
  const scaleY = Math.max((from.bottom - top) / target.height, Math.min(1, scaleX) * .8);
  const hidden = Math.max(0, target.height - (from.bottom - top) / scaleY);
  const above = target.top - to.top;
  const left = target.left - to.left;
  const x = from.left - target.left;
  const y = top - target.top;
  const crop = [above, to.right - target.right, to.bottom - target.bottom + hidden, left].map(v => v + 'px').join(' ');
  const style = getComputedStyle(bubble);
  if (body) {
    // Keep every line inside the expanding surface, including captions
    // that follow the card as it grows out of a compact preview.
    const after = body.previousElementSibling === card;
    const transformOrigin = after ? 'left top' : 'left bottom';
    const shift = after ? -hidden : 0;
    body.animate([
      { transformOrigin, transform: 'translateY(' + shift + 'px) scale(' + target.width / to.width + ',0)', opacity: 0 },
      { opacity: 0, offset: .4 },
      { transformOrigin, transform: 'none', opacity: 1 },
    ], timing);
    const art = card.querySelector('img, .link-placeholder');
    const width = art?.getBoundingClientRect().width;
    if (width) art?.animate([{ scale: target.width / width + ' 1' }, { scale: 'none' }], timing);
  }
  if (hidden) card.animate([
    { transform: 'translateY(' + -hidden + 'px)', clipPath: 'inset(' + hidden + 'px 0 0)' },
    { transform: 'none', clipPath: 'inset(0)' },
  ], timing);
  // Move the scale origin with the clip edge. Its top then follows the
  // same translation curve as the preceding row even for very long text.
  return bubble.animate([
    { transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scaleX + ',' + scaleY + ')',
      transformOrigin: left + 'px ' + above + 'px', clipPath: 'inset(' + crop + ' round 14px)',
      backgroundColor: style.getPropertyValue('--surface') },
    { transform: 'none', transformOrigin: '0 0', clipPath: 'inset(0 round ' + style.borderRadius + ')', backgroundColor: style.backgroundColor },
  ], timing);
}

// A lookup can finish during the send or seconds afterwards. Only watch
// locally pending links. The existing tail observer follows this resize,
// while a reader who has scrolled away retains their normal scroll anchor.
function usePendingLinkSize(pending: boolean) {
  const bubble = useRef<HTMLDivElement>(null);
  const previous = useRef<number>(0);
  useLayoutEffect(() => {
    const node = bubble.current!;
    if (pending) {
      const watch = new ResizeObserver(() => { previous.current = node.offsetHeight; });
      watch.observe(node);
      return () => watch.disconnect();
    }
    const height = previous.current;
    previous.current = 0;
    if (!height || reduced()) return;
    const timing = { duration: 210, easing: 'cubic-bezier(.22,.61,.36,1)' };
    if (height !== node.offsetHeight) node.animate([{ height: height + 'px' }, { height: node.offsetHeight + 'px' }], timing);
    // Only the metadata is new. Keep the host and original text legible
    // throughout, including when the lookup falls back to a plain link.
    node.querySelectorAll('.chat-card :is(img, strong, span)').forEach(part => {
      part.animate([{ opacity: .45 }, { opacity: 1 }], timing);
    });
  }, [pending]);
  return bubble;
}
const stored = (message: Message, peer: Person, local: string) => !peer.deleted &&
  message.status !== 'failed' && message.status !== 'queued' && peerId(message, local) === peer.id;

export type ReadingPosition = { sender: string; id: string; offset: number };
type RowPosition = { row: HTMLElement; top: number };
type Opening = { initial?: ReadingPosition; first?: MessageRef; visit: number; explicit: boolean };

// Chromium can keep scrolling while React renders another page. Capture the
// surviving row (or live offset) immediately before the DOM changes. Reading
// at request time would rewind any wheel movement during the render.
type HistoryProps = {
  rows: readonly Message[];
  anchor: RefObject<{ row: Element | null; top: number }>;
  content: RefObject<HTMLDivElement | null>;
  children: ReactNode;
};
class History extends Component<HistoryProps> {
  getSnapshotBeforeUpdate(previous: HistoryProps) {
    if (previous.rows === this.props.rows) return null;
    return this.props.anchor.current.row?.getBoundingClientRect().top
      ?? this.props.content.current?.parentElement?.scrollTop ?? null;
  }
  componentDidUpdate(_: HistoryProps, __: unknown, top: number | null) {
    if (top !== null) this.props.anchor.current.top = top;
  }
  render() {
    return <div className="chat-history" ref={this.props.content}>{this.props.children}</div>;
  }
}

function useTimeline(peer: string, active: boolean, page: ReturnType<typeof useConversationHistory>, selecting: boolean,
  positions: Map<string, ReadingPosition>, { initial, first, visit, explicit }: Opening) {
  const { rows: thread, hasOlder, hasNewer, loadOlder, loadNewer, jumpTo, setReadingBack } = page;
  const { markRead, account, history: archive, unreadByPeer, arrivingUnread, catchingUp, connection } = useChat();
  const arriving = arrivingUnread?.[peer];
  const [boundary, setBoundary] = useState<MessageRef | 'arriving' | undefined>(
    first ?? (arriving && !explicit ? 'arriving' : undefined));
  const [landing, setLanding] = useState(first);
  const count = unreadByPeer?.[peer];
  const previous = useRef({ visit, active });
  const waiting = useRef(!first && !explicit && (!!count || !!arriving || catchingUp || connection === 'connecting'));
  const smoothTail = useRef(false);
  function tookControl() {
    waiting.current = false;
    smoothTail.current = false;
  }
  const latestOutgoing = receiptRow(thread, account.id, hasNewer);
  useReactionReceipts(peer, active);
  const list = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const tailTop = useRef(0);
  function alignTail(node: HTMLElement) {
    smoothTail.current = false;
    node.scrollTop = node.scrollHeight;
    // The typing bubble or window can resize before the browser delivers
    // this scroll event. Remember where our write actually landed.
    tailTop.current = node.scrollTop;
  }
  const [jump, setJump] = useState(false);
  const [showTimes, setShowTimes] = useState(false);
  const inlineTimes = useShowTimestamps();
  const flight = useRef<(Launch & { newDay: boolean; previous?: RowPosition; receipt?: RowPosition }) | null>(null);
  const anchor = useRef<{ row: Element | null; top: number }>({ row: null, top: 0 });
  const target = useRef<Message | null>(null);
  const reveal = useRef<AbortController | null>(null);
  const [slides, setSlides] = useState(() => new Map<string, string>());
  const selectPhoto = useCallback((photo: Message) => {
    const row = albumKey(photo);
    const key = galleryKey(photo);
    if (row !== key) setSlides(current => current.get(row) === key ? current : new Map(current).set(row, key));
  }, []);
  const reads = useRef<ReturnType<typeof trackReads> | undefined>(undefined);

  useLayoutEffect(() => () => reveal.current?.abort(), []);
  useEffect(() => trackTextCursor(list.current!), []);

  // The transcript is keyed by peer. Save only the row under the header
  // and its visual offset, never a DOM node or a snapshot of the history.
  const committed = useRef(page);
  useLayoutEffect(() => { committed.current = page; }, [page]);
  useLayoutEffect(() => {
    const node = list.current!;
    return () => {
      const { rows, hasNewer } = committed.current;
      positions.delete(peer);
      if (!hasNewer && node.scrollHeight - node.scrollTop - node.clientHeight <= 1) return;
      const top = node.getBoundingClientRect().top;
      const edge = top + parseFloat(getComputedStyle(node).scrollPaddingTop);
      for (const cell of node.querySelectorAll<HTMLElement>('[data-key]')) {
        const rect = cell.getBoundingClientRect();
        if (rect.bottom <= edge) continue;
        const row = rows.find(item => albumKey(item) === cell.dataset.key);
        if (!row) continue;
        positions.set(peer, { sender: row.sender, id: row.id, offset: rect.top - top });
        break;
      }
    };
  }, [peer, positions]);

  const locate = useCallback((message: Message, smooth = !reduced()) => {
    tookControl();
    const node = list.current!;
    const mounted = findRow(node, message);
    if (!mounted && !jumpTo(message)) return false;
    selectPhoto(message);
    reveal.current?.abort();
    reveal.current = new AbortController();
    reads.current?.jump();
    pinned.current = false;
    anchor.current.row = null;
    target.current = mounted ? null : message;
    if (mounted) {
      // The newest result may already be visible at the bottom. Keep
      // following new arrivals even if the jump generated no scroll event.
      const follow = () => {
        pinned.current = !hasNewer && node.scrollHeight - node.clientHeight - node.scrollTop <= 1;
        setReadingBack(!pinned.current);
        if (pinned.current) setJump(false);
      };
      revealRow(node, mounted, smooth, reveal.current.signal, follow);
    }
    return true;
  }, [hasNewer, jumpTo, setReadingBack, selectPhoto]);

  useLayoutEffect(() => {
    const node = list.current!;
    function align() {
      if (!node.clientHeight) return;
      node.style.setProperty('--foot', foot.current!.offsetHeight + 4 + 'px');
      // The wheel can move the pane before its scroll event unpins it.
      if (pinned.current && (smoothTail.current || node.scrollTop >= tailTop.current)) alignTail(node);
    }
    align();
    if (initial) {
      const row = page.resolve(initial);
      const cell = row && findRow(node, row);
      if (cell) {
        node.scrollTop += cell.getBoundingClientRect().top - node.getBoundingClientRect().top - initial.offset;
        pinned.current = !hasNewer && node.scrollHeight - node.scrollTop - node.clientHeight <= 1;
        setReadingBack(!pinned.current);
      }
    }
    tailTop.current = node.scrollTop;
    const observer = new ResizeObserver(align);
    observer.observe(history.current!);
    observer.observe(node);
    observer.observe(foot.current!);
    return () => observer.disconnect();
  }, []);

  // Measure after the new message lands and the composer has collapsed.
  // Apply visual offsets without animating the scroll position.
  useLayoutEffect(() => {
    const node = list.current!;
    const { row: saved, top: oldTop } = anchor.current;
    anchor.current.row = null;
    // A minimized pane can commit a new page before it has a viewport.
    // A zero scrollHeight isn't a short page. Don't page back or overwrite
    // the live edge until the resize observer gets a real layout.
    if (!node.clientHeight) {
      flight.current = null;
      return;
    }
    if (target.current && reveal.current) {
      const row = findRow(node, target.current);
      if (row) revealRow(node, row, false, reveal.current.signal);
      target.current = null;
    } else if (pinned.current && (smoothTail.current || oldTop >= tailTop.current)) {
      node.style.setProperty('--foot', foot.current!.offsetHeight + 4 + 'px');
      alignTail(node);
    } else if (saved?.isConnected) {
      // Apply only what browser anchoring didn't absorb, notably at the top.
      const delta = saved.getBoundingClientRect().top - oldTop;
      if (delta) node.scrollTop += delta;
    }
    if (node.scrollHeight <= node.clientHeight && hasOlder && !hasNewer) loadOlder();
    setJump(hasNewer || node.scrollHeight - node.clientHeight - node.scrollTop >= jumpThreshold);
    const motion = flight.current;
    if (!motion) return;
    flight.current = null;
    if (reduced()) return;
    const row = findRow(node, motion.sent);
    const bubble = row?.querySelector<HTMLElement>('.chat-bubble');
    if (!row || !bubble) return;
    const stack = bubble.closest<HTMLElement>('[data-stack]');
    const link = motion.link?.width && motion.link.height ? bubble.querySelector('.chat-card') : null;
    const destination = bubble.querySelector(motion.image ? '.chat-stack, .chat-photo' : motion.sent.attachment ? '.chat-attachment, .voice-memo' : '.chat-text') ?? bubble;
    const to = destination.getBoundingClientRect();
    const emoji = destination.classList.contains('chat-large-emoji');
    const text = !motion.image && !motion.sent.attachment;
    const field = text && foot.current?.querySelector('textarea');
    const editor = field ? getComputedStyle(field) : undefined;
    const scale = emoji && editor ? parseFloat(editor.fontSize) / parseFloat(getComputedStyle(destination).fontSize)
      : motion.image ? motion.source.width / to.width : 1;
    // Carry the backing cards along with the cover in a single send flight.
    const top = stack ? to.top - stack.getBoundingClientRect().top : 0;
    let x = motion.source.left - to.left;
    // The field and bubble have different vertical insets. Line up the
    // glyphs, not the boxes, and start at rest like the Mac send animation.
    const baseline = editor ? parseFloat(editor.paddingTop) - parseFloat(getComputedStyle(destination).paddingTop) : 0;
    let y = motion.source.top - to.top - (motion.image ? 0 : motion.offset) + top * (1 - scale) + baseline;
    if (emoji && editor) {
      // Center the scaled glyph on the editor's first character. Keep the
      // final line box throughout the flight so the transcript lays out once.
      x += parseFloat(editor.paddingLeft) + (parseFloat(editor.fontSize) - scale * to.width) / 2;
      y += (parseFloat(editor.lineHeight) - scale * to.height) / 2;
    }
    const color = getComputedStyle(bubble).backgroundColor;
    // Invert the actual displacement before paint. This accounts for the
    // old receipt, collapsed draft and any attachment strip in one pass.
    const { previous, receipt } = motion;
    let shift = previous?.row.isConnected ? previous.top - previous.row.getBoundingClientRect().top : 0;
    const visible: { cell: Element; shift: number }[] = [];
    if (previous && (shift || receipt)) {
      const edge = node.getBoundingClientRect().top;
      for (let cell: Element | null = previous.row.parentElement; cell; cell = cell.previousElementSibling) {
        // Replies below a retiring receipt travel farther than the rows above it.
        if (cell === receipt?.row.parentElement) shift = receipt.top - receipt.row.getBoundingClientRect().top;
        if (cell.getBoundingClientRect().bottom + Math.max(0, shift) < edge) break;
        if (shift) visible.push({ cell, shift });
      }
    }
    // Start together on the document timeline. Add translations so that
    // rapid sends preserve the remaining movement of earlier rows.
    const singlePhoto = motion.singlePhoto && !stack && destination.matches('.chat-photo[data-still]');
    const timing = { duration: singlePhoto ? photoFlightDuration : link ? linkFlightDuration : 290, easing: text ? 'cubic-bezier(.28,0,.18,1)' : 'cubic-bezier(.24,.47,.23,1)' };
    let moveTiming = timing;
    const quote = !link && motion.reply && text && bubble.querySelector('.chat-ref .chat-quote');
    if (motion.reply && quote && emoji) {
      // Only the glyph scales. Fly the quote from the composer independently
      // so its text stays legible and the chip settles beside the glyph.
      const chip = quote.parentElement!;
      const end = quote.getBoundingClientRect();
      const start = replyOrigin(motion.reply, end);
      if (end.right < to.left) {
        // Round the corner below the excerpt before lifting and growing.
        destination.animate([{ translate: x + 'px' }, { translate: 'none' }],
          { ...timing, duration: 185 });
        x = 0;
        moveTiming = { ...timing, easing: 'cubic-bezier(.4,0,.23,1)' };
      }
      chip.animate([
        { translate: start.left + 'px ' + start.top + 'px', backgroundColor: 'transparent' },
        { translate: 'none', backgroundColor: getComputedStyle(chip).backgroundColor },
      ], timing);
    } else if (motion.reply && quote) {
      // The actual quote travels with its bubble. Undo just the difference
      // between the editor and transcript insets, including textarea scroll.
      const end = quote.getBoundingClientRect();
      const start = replyOrigin(motion.reply, { left: end.left + x, top: end.top + y });
      quote.animate([{ translate: start.left + 'px ' + start.top + 'px' }, { translate: 'none' }], timing);
      if (motion.offset > 0) {
        destination.animate([{ clipPath: 'inset(' + motion.offset + 'px 0 0)' }, { clipPath: 'inset(0)' }], timing);
      }
      if (start.width < end.width) {
        // Keep the final line measure while removing the space reserved
        // for Cancel. A long quote can reveal more text during the flight.
        const width = bubble.getBoundingClientRect().width + 'px';
        bubble.animate([{ width }, { width }], timing);
        quote.animate([{ width: start.width + 'px' }, { width: end.width + 'px' }], timing);
      }
    }
    const move = link ? flyLink(bubble, link, motion, timing) :
      singlePhoto ? flyPhoto(bubble, destination, motion.source, to, timing) :
      (emoji ? destination : stack ?? bubble).animate([{ transform: 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' }, { transform: 'none' }],
      moveTiming);
    if (motion.newDay) {
      // A mixed batch flies its last item, but the separator precedes the first.
      // Keep the grid slot at rest and leave sticky visibility to DatePin.
      const days = node.querySelectorAll<HTMLElement>('.chat-day');
      const day = days[days.length - 1];
      if (day && !startsNewDay(Number(day.dataset.day), motion.sent.createdAt)) {
        const delay = timing.duration * sendDateFadeStart;
        // Linear time control points reproduce sendDateOpacity's smoothstep.
        day.querySelector('.chat-date-chip')?.animate([{ opacity: 0 }, { opacity: 1 }],
          { delay, duration: timing.duration - delay, easing: 'cubic-bezier(.333333,0,.666667,1)', fill: 'backwards' });
      }
    }
    // The transcript starts loading its own media after intersection.
    // Keep the decoded draft frame behind it for this flight only.
    if (motion.poster) {
      const photo = stack ? destination.querySelector('.chat-slide:not([inert]) .chat-photo') : destination;
      if (photo?.matches('.chat-photo')) {
        // Paint the draft only until decoding finishes. A translucent PNG
        // would otherwise show two different resolutions on top of each other.
        const poster = { '--photo-poster': 'url("' + motion.poster + '")' };
        photo.animate([poster, poster], timing);
      }
    }
    for (const { cell, shift } of visible) cell.animate([{ translate: '0 ' + shift + 'px' }, { translate: 'none' }],
      { ...timing, composite: 'add' });
    if (text || singlePhoto) {
      row.dataset.sending = singlePhoto ? 'photo' : link ? 'link' : 'text';
      move.onfinish = move.oncancel = () => { delete row.dataset.sending; };
    }
    if (!emoji && !link) bubble.animate([{ backgroundColor: 'transparent' }, { backgroundColor: color }],
      { duration: 180, easing: text ? 'ease-in-out' : 'ease-out' });
    // Reserve the footer in the measured destination, but keep it invisible
    // until the text has cleared the composer. No layout change at handoff.
    bubble.querySelector('.chat-timestamp')?.animate(
      [{ opacity: 0 }, { opacity: 1 }], { delay: 150, duration: 120, fill: 'backwards' });
  }, [thread, hasOlder, hasNewer, loadOlder]);

  // Draw the first arrival in the same commit as its row. Keep watching
  // through focus until the archive confirms it or withdraws the hint.
  const watch = (!active || boundary === 'arriving') && !explicit && !selecting && !hasNewer && !jump;
  const arrival = useArrivalDivider(watch, peer, thread, count, archive?.firstUnread, arriving);
  const unread = arrival ?? (boundary === 'arriving' ? undefined : boundary);

  // Only an archive-backed reference can move the viewport. A notification
  // may reopen the mounted peer, but ordinary focus respects manual scroll.
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { visit, active };
    if (boundary === 'arriving' && !arrival) setBoundary(undefined);
    if (explicit) return tookControl();
    if (visit !== last.visit || (active && !last.active && pinned.current)) waiting.current = true;
    if (!active) {
      if (arrival && pinned.current) setBoundary('arriving');
      return;
    }
    if (!waiting.current || !archive) return;
    if (!count) {
      if (!arrival && !arriving && !catchingUp && connection !== 'connecting') tookControl();
      return;
    }
    const ref = archive.firstUnread(peer);
    if (!ref) return;
    tookControl();
    const node = list.current!;
    if (!hasNewer && pinned.current && unread?.id === ref.id && unread.sender === ref.sender) {
      const line = node.querySelector('.chat-unread');
      if (node.clientHeight && line &&
          line.getBoundingClientRect().top >= node.getBoundingClientRect().top + parseFloat(getComputedStyle(node).scrollPaddingTop)) {
        setBoundary(ref);
        return;
      }
    }
    if (!thread.some(row => albumContains(row, ref)) && !jumpTo(ref)) return;
    reveal.current?.abort();
    target.current = null;
    anchor.current.row = null;
    reads.current?.jump();
    setBoundary(ref);
    setLanding(ref);
  }, [visit, active, explicit, archive, peer, count, jumpTo, thread, hasNewer, boundary, arrival, arriving, unread, catchingUp, connection]);

  // Keep this visit's divider fixed when marking rows read changes the
  // unread frontier. Chromium clamps to the bottom when all new rows fit.
  useLayoutEffect(() => {
    const node = list.current!;
    const divider = landing && node.querySelector<HTMLElement>('.chat-unread');
    if (!divider) return;
    const place = () => {
      const top = node.getBoundingClientRect().top + parseFloat(getComputedStyle(node).scrollPaddingTop);
      node.scrollTop += divider.getBoundingClientRect().top - top;
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      pinned.current = !hasNewer && distance <= 1;
      tailTop.current = node.scrollTop;
      setReadingBack(!pinned.current);
      setJump(hasNewer || distance >= jumpThreshold);
      reads.current?.schedule();
    };
    if (node.clientHeight) return place();
    // Focus can return before Chromium restores the window. Place once
    // before the first visible paint, without needing a user scroll.
    const observer = new ResizeObserver(() => {
      if (!node.clientHeight) return;
      observer.disconnect();
      if (node.contains(divider)) place();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [landing]);

  useLayoutEffect(() => {
    // A delayed count can still change the landing page. Don't read the
    // temporary tail before we know which messages will remain visible.
    if (!active || !markRead || (waiting.current && arriving && !count)) return;
    const node = list.current!;
    // Exclude provisional push previews and acknowledge the exact revisions
    // that were visible, including individual messages in a photo stack.
    const pending = unreadRows(thread, peer, page.pendingReadIds);
    if (!pending.size) return;
    const tracker = trackReads(node, foot.current!, keys => {
      const ids = keys.flatMap(key => pending.get(key) ?? []);
      if (ids.length) markRead(peer, ids);
    });
    // A saved position can be laid out while the notification's matching
    // page is still syncing. Don't collect that interim scroll on disposal.
    if (node.hasAttribute('data-seeking') || (waiting.current && count)) tracker.jump();
    reads.current = tracker;
    const resize = new ResizeObserver(tracker.schedule);
    resize.observe(node);
    resize.observe(history.current!);
    resize.observe(foot.current!);
    return () => {
      resize.disconnect();
      reads.current = undefined;
      tracker.dispose();
    };
  }, [active, markRead, peer, thread, page.pendingReadIds, count, arriving]);

  useLayoutEffect(() => {
    if (inlineTimes || selecting) {
      setShowTimes(false);
      return;
    }
    const node = list.current!;
    let settle: number;
    let offset = 0;
    function reset() {
      offset = 0;
      node.classList.remove('chat-swiping');
      node.style.removeProperty('--clock');
    }
    function reveal(e: WheelEvent) {
      if (e.ctrlKey) return;
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) {
        // Only manual scrolling dismisses Show Times. The list also scrolls
        // when messages arrive, media loads or the composer changes height.
        if (showTimes && e.deltaY) setShowTimes(false);
        return;
      }
      e.preventDefault();
      if (showTimes) return;
      offset = Math.min(64, Math.max(0, offset + e.deltaX));
      node.classList.add('chat-swiping');
      node.style.setProperty('--clock', offset + 'px');
      window.clearTimeout(settle);
      settle = window.setTimeout(reset, 145);
    }
    node.addEventListener('wheel', reveal, { passive: false });
    return () => {
      node.removeEventListener('wheel', reveal);
      window.clearTimeout(settle);
      reset();
    };
  }, [showTimes, inlineTimes, selecting]);

  function scroll() {
    const node = list.current!;
    if (!node.clientHeight) return;
    const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
    // Intermediate animation frames aren't a request to read older messages.
    // Keep following the tail if a bubble, composer or window resizes in flight.
    if (smoothTail.current && !hasNewer && distance > 1) return;
    smoothTail.current = false;
    // The first frames of a smooth jump are still within the tail threshold.
    // Pinning there cancels the scroll and highlights an offscreen bubble.
    const seeking = node.hasAttribute('data-seeking');
    // A smaller viewport moves the tail down. Scrolling down can still
    // leave the reader in the middle, so direction can't identify a pin.
    const atEnd = !seeking && !hasNewer && (distance <= 1 || (pinned.current && node.scrollTop === tailTop.current));
    if (atEnd) tailTop.current = node.scrollTop;
    if (atEnd !== pinned.current) setReadingBack(!atEnd);
    pinned.current = atEnd;
    setJump(hasNewer || (!pinned.current && distance >= jumpThreshold));
    if (seeking || anchor.current.row || target.current) return;
    const older = hasOlder && node.scrollTop < 240;
    if (!older && !(hasNewer && distance < 240)) return;
    // The row at the requested end survives trimming the opposite end.
    const edge = older ? thread[0] : thread.at(-1);
    const row = edge && findRow(node, edge);
    if (!row) return;
    anchor.current.row = row;
    if (older) loadOlder();
    else loadNewer();
  }
  function latest() {
    tookControl();
    reveal.current?.abort();
    reads.current?.jump();
    anchor.current.row = null;
    target.current = null;
    pinned.current = true;
    tailTop.current = 0;
    setJump(false);
    if (hasNewer) {
      page.latest();
      return;
    }
    setReadingBack(false);
    const node = list.current!;
    const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
    if (!reduced() && canAnimateToLatest(distance, node.clientHeight)) {
      smoothTail.current = true;
      node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    } else alignTail(node);
  }
  function launch(motion: Launch) {
    tookControl();
    reveal.current?.abort();
    const tail = thread.at(-1);
    const previous = pinned.current && tail && !reduced()
      ? findRow(list.current!, tail) : null;
    if (!pinned.current) page.latest();
    pinned.current = true;
    tailTop.current = 0;
    setJump(false);
    const receipt = previous && latestOutgoing && latestOutgoing !== tail ? findRow(list.current!, latestOutgoing) : null;
    anchor.current.row = null;
    flight.current = { ...motion,
      newDay: !hasNewer && startsNewDay(tail?.createdAt, motion.sent.createdAt),
      previous: previous ? { row: previous, top: previous.getBoundingClientRect().top } : undefined,
      receipt: receipt ? { row: receipt, top: receipt.getBoundingClientRect().top } : undefined,
    };
  }

  return { history, anchor, foot, list, scroll, latest, latestOutgoing, jump, launch, locate, slides, selectPhoto, inlineTimes, showTimes, setShowTimes, unread, tookControl };
}

function findRow(node: Element, message: Message) {
  return node.querySelector<HTMLElement>('[data-key="' + CSS.escape(albumKey(message)) + '"]');
}

function revealRow(node: HTMLElement, row: HTMLElement, smooth: boolean, signal: AbortSignal, settled?: () => void) {
  // Use the visible transcript between the floating header and composer.
  // A clamped or repeated jump can be a no-op, which fires no scrollend.
  const frame = (row.querySelector<HTMLElement>('.chat-bubble') ?? row).getBoundingClientRect();
  const style = getComputedStyle(node);
  const center = node.getBoundingClientRect().top +
    (node.clientHeight + parseFloat(style.scrollPaddingTop) - parseFloat(style.scrollPaddingBottom)) / 2;
  const top = Math.max(0, Math.min(node.scrollHeight - node.clientHeight,
    node.scrollTop + frame.top + frame.height / 2 - center));
  function landed() {
    delete node.dataset.seeking;
    if (signal.aborted) return;
    settled?.();
    if (!node.contains(row) || Math.abs(node.scrollTop - top) > 1) return;
    row.dataset.landed = '';
    const clear = () => { delete row.dataset.landed; };
    signal.addEventListener('abort', clear, { once: true });
    row.addEventListener('animationend', event => {
      if (event.target === row && event.animationName === 'chat-landed') clear();
    }, { signal });
  }
  if (smooth && Math.abs(node.scrollTop - top) > 1) {
    node.dataset.seeking = '';
    // A preceding wheel gesture can emit scrollend mid-jump. Only accept
    // an off-target end once scrolling stays idle (a genuine interruption).
    let idle: number | undefined;
    const moving = () => window.clearTimeout(idle);
    const finish = () => {
      moving();
      node.removeEventListener('scroll', moving);
      node.removeEventListener('scrollend', ended);
      landed();
    };
    const ended = () => {
      moving();
      if (Math.abs(node.scrollTop - top) <= 1) finish();
      else idle = window.setTimeout(finish, 100);
    };
    signal.addEventListener('abort', () => {
      moving();
      delete node.dataset.seeking;
    }, { once: true });
    node.addEventListener('scroll', moving, { signal });
    node.addEventListener('scrollend', ended, { signal });
    node.scrollTo({ top, behavior: 'smooth' });
  } else {
    node.scrollTo({ top, behavior: 'instant' });
    landed();
  }
}

function Reactions({ message, peer, report, target, inactive, timestamp }: {
  message: Message; peer: Person; report: (error: string) => void; target?: 'caption';
  inactive?: boolean; timestamp?: React.ReactNode;
}) {
  const chat = useChat();
  const { account, react } = chat;
  const pills = useMemo(() => reactionPills(message, account, peer, target), [message, account, peer, target]);
  const enabled = !inactive && stored(message, peer, account.id) && canReactToMessage(peer, message, chat, target);
  const label = target ? 'Caption · ' : isAlbumPhoto(message) ? 'Photo · ' : '';
  const photo = !target && message.image && !message.image.kind;
  const strip = <ReactionStrip pills={pills}>
    {pills.map(({ emoji, mine, count, people }, index) => {
      const known = people.length === count;
      const names = known ? people.map(p => p.id === account.id ? 'You' : p.name).join(', ') :
        count + (count === 1 ? ' reaction' : ' reactions');
      const button = <button key={emoji} type="button" aria-pressed={mine} title={names}
        className={photo ? 'chat-photo-badge' : undefined}
        aria-label={label + emoji + ' · ' + names} disabled={!enabled}
        onClick={() => {
          try { react(message, mine ? null : emoji, target); }
          catch { report('Couldn’t save this reaction.'); }
        }}>
        <span className="chat-emoji">{emoji}</span>
        {!photo && known && count <= 3 ? <span className="chat-reactors">
          {people.map((person, index) => <span key={person.id} data-reactor={person.id} style={{ zIndex: count - index }}>
            <Avatar person={person} size={22}/>
          </span>)}
        </span> : <span className="chat-reaction-count">{count}</span>}
      </button>;
      if (!timestamp) return button;
      return <span key={emoji} className="chat-reaction-item">
        {button}
        {index === pills.length - 1 && timestamp}
      </span>;
    })}
  </ReactionStrip>;
  return <>{strip}{!pills.length && timestamp}</>;
}

const Bubble = memo(function Bubble({ cardBody, row, slide, showMember, selectPhoto, quote, locate, peer, last, end, run, menu, open, report, inlineTimes, selection, match }: {
  cardBody?: React.ReactNode;
  match?: string;
  showMember: (id: string) => void;
  selection?: MessageSelection;
  inlineTimes: boolean;
  row: AlbumRow; slide?: string; selectPhoto: (message: Message) => void; quote?: Message; peer: Person; last: boolean; end: boolean;
  run: ReturnType<typeof groupRun>;
  locate: (message: Message) => void;
  menu: (target: MenuTarget) => void; open: (selection: PhotoSelection) => void; report: (error: string) => void;
}) {
  const { account, removeLinkPreview, retry, loadAttachment } = useChat();
  const { album } = row;
  const index = Math.max(0, album?.findIndex(item => galleryKey(item) === slide) ?? 0);
  const message = album?.[index] ?? row;
  const mine = message.sender === account.id;
  // Keep the shared caption in place. An edited slide may have its own caption.
  const caption = albumCaption(message, album);
  const { body, linkPreview, linkPreviewRemoved, mentions } = caption;
  const emoji = !album && largeEmoji(message);
  const reference = quote ? <button className="chat-ref" inert={!!selection} onClick={() => locate(quote)}>
    <Quote message={quote} peer={peer}/></button> :
    row.replyTo ? <span className="chat-ref"><Quote peer={peer}/></span> : undefined;
  const glyph = emoji && <div className="chat-text chat-large-emoji">{emoji}</div>;
  const point = messageLocation(message);
  const showAuthor = showGroupAuthor(run, row, { map: !!point, emoji: !!emoji });
  const { status, createdAt } = message;
  const content = useMemo(() => messageContent(body, linkPreviewRemoved ? undefined : linkPreview,
    mentions && validMentions(body, mentions).filter(token => mentionMember(token.id, peer, account))),
    [body, linkPreview, linkPreviewRemoved, mentions, peer, account]);
  const card = linkCard(content);
  const pending = mine && caption.previewPending && !linkPreviewRemoved && !caption.editedAt && !card
    ? pendingLink(content.links) : undefined;
  const standalone = card?.standalone || (pending && !pending.destination && content.text.trim() === pending.text);
  const bubble = usePendingLinkSize(!!pending);
  const link = card?.link ?? pending;
  const removable = mine && !!card && !!removeLinkPreview && stored(caption, peer, account.id);
  const separateCaption = !!body && isAlbumPhoto(caption);
  const overlay = message.image && !body && !card;
  const timestamp = inlineTimes && !emoji && <time className="chat-timestamp">{localTime(createdAt)}</time>;
  // Each card keeps its own pills throughout the turn, including when it
  // passes behind the next photo. The caption never measures those pills.
  const mediaOverlay = (photo: Message) => <>
    {(overlay || separateCaption) && <Reactions message={photo} peer={peer} report={report}/>}
    {overlay && photo === message && timestamp}
  </>;
  // A selected slide can already be delivered while a sibling is uploading.
  const pendingMedia = mine && (message.image || message.attachment) &&
    (status === 'queued' || album?.some(item => item.status === 'queued'));
  const progress = pendingMedia && message.image && <PhotoUpload row={row}/>;
  const show = (x: number, y: number, origin: EventTarget, bubble: HTMLElement) => {
    const hit = origin instanceof Element ? origin : undefined;
    const text = hit?.closest('.chat-text, .chat-card, .chat-bubble > .chat-reactions');
    const target = text ? caption : message;
    // Both the card and an inline link can be present for different URLs.
    const pressedHref = hit?.closest('.chat-card') ? link?.href : hit?.closest('.chat-text a')?.getAttribute('href') ?? undefined;
    menu({ message: target, slide: message, album, x, y, bubble, removable: removable && target === caption,
      ...messageCopy(target, pressedHref, target === caption ? content.links : undefined),
      reactionTarget: text && separateCaption ? 'caption' : undefined });
  };
  const openLink = (link: WebLink) => void openWebLink(link.destination ? { confirm: link.href } : link.href)
    .catch(() => report('Couldn’t open this link.'));
  const description = link && match === undefined ? linkCaption(content) : undefined;
  const text = body && !standalone && <div className="chat-text" inert={!!selection} dir="auto"
    tabIndex={separateCaption ? 0 : undefined} aria-keyshortcuts={separateCaption ? 'Shift+F10 ContextMenu' : undefined}>
    {description ? description.text :
      <MessageRuns onMention={showMember} parts={content.parts} open={openLink} match={match ? matchRange(content.text, foldSearch(match.trim())) : undefined} />}
  </div>;
  const failed = status === 'failed' ? message : album?.find(item => item.status === 'failed');
  const retryID = !peer.deleted && !botSendError(peer) && failed?.submissionId;
  const placement = receiptPlacement(mine && last, peer.saved, status);
  const showReceipt = placement === 'footer' && status !== 'queued';
  const label = showReceipt ? deliveryCaption(peer, message, receiptFor(message).label) : '';
  const readTime = showReceipt && !peer.bot ? readReceiptTime(message) : '';
  const prefix = receiptPrefix(!point && !!message.editedAt, label, readTime,
    emoji && inlineTimes ? localTime(createdAt) : undefined);
  return <div className="chat-row" data-key={albumKey(row)} data-search-hit={match !== undefined || undefined} data-mine={mine} data-end={end}
    role={run ? 'group' : undefined} aria-label={run && run.author.name + (run.author.bot ? ', Bot' : '')}>
    <RowCheck selection={selection} message={message} album={album}/>
    <div className="chat-group" inert={!!selection && !album} data-stack={album?.length}>
      <div ref={bubble} className="chat-bubble" data-photo={!!message.image} data-emoji={emoji ? true : undefined} data-incoming={mine ? undefined : albumKey(row)}
        tabIndex={selection ? undefined : 0} aria-haspopup={selection ? undefined : 'dialog'}
        aria-keyshortcuts={selection ? undefined : 'Shift+F10 ContextMenu'}
        onKeyDown={e => {
          if (selection) return;
          if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
          e.preventDefault();
          const frame = (e.target instanceof Element ? e.target : e.currentTarget).getBoundingClientRect();
          show(frame.left + frame.width / 2, frame.top + frame.height / 2, e.target, e.currentTarget);
        }}
        onContextMenuCapture={e => {
          if (selection || (e.target instanceof Element && e.target.closest('dialog'))) return;
          // Preserve Chromium's selected range for Copy, including captions.
          const range = window.getSelection();
          if (range && !range.isCollapsed && range.containsNode(e.currentTarget, true)) return;
          e.preventDefault();
          show(e.clientX, e.clientY, e.target, e.currentTarget);
        }}>
        {run && showAuthor && <bdi className="chat-author" style={{ color: 'var(--' + run.colorKey + ')' }}>{run.author.name}</bdi>}
        {message.forwardedFrom && <ForwardLabel name={message.forwardedFrom}/>}
        {!emoji && reference}
        {album && selection ? <AlbumGrid album={album} selection={selection}/> :
          album ? <PhotoStack items={album} index={index} select={selectPhoto} open={open} progress={progress}>
          {mediaOverlay}
        </PhotoStack> : message.image && <BubblePhoto message={message} open={open}>
          {mediaOverlay(message)}
          {progress}
        </BubblePhoto>}
        {message.attachment && <AttachmentRow message={message} searchTerm={match && foldSearch(match.trim())} loadAttachment={loadAttachment}/>}
        {cardBody ? <div className="bot-archive">{cardBody}</div> : point ? <LocationCard point={point} message={message} /> : glyph ? (
          message.replyTo ? <div className="chat-emoji-reply">
            {reference}
            {glyph}
          </div> : glyph
        ) : !description?.after && text}
        {!cardBody && link && <div className="chat-card" inert={!!selection}
          style={{ width: card?.place ? card.width + 2 * bubbleInsets.paddingHorizontal : card?.width ?? loadingLinkWidth }}>
          <button onClick={() => openLink(link)} title={link.href} data-place={card?.place && true}
            aria-label={card ? card.place && card.label : 'Loading preview for ' + link.host}>
            {!card ? <>
              <div className="link-placeholder" style={{ aspectRatio: loadingLinkAspect }} aria-hidden />
              <small>{link.host}</small>
              <div className="link-placeholder-title" aria-hidden />
            </> : card.place ? <>
              <strong dir="auto">{card.place.name}</strong>
              {card.place.address && <span dir="auto" className="chat-address">{card.place.address}</span>}
              {card.place.details && <span dir="auto">{card.place.details}</span>}
              <small><MapPin size={13} aria-hidden="true"/>{card.link.host}</small>
            </> : <>
              {card.artwork && <img src={card.artwork.uri} alt="" draggable={false}
                style={{ aspectRatio: card.artwork.aspectRatio }} />}
              <small>{card.link.host}</small>
              <strong>{card.page.title}</strong>
              {!card.artwork && card.page.description && <span>{card.page.description}</span>}
            </>}
          </button>
          {removable && <button aria-label="Remove preview" onClick={() => {
            try { removeLinkPreview(caption); } catch { report('Couldn’t remove preview.'); }
          }}><X size={13}/></button>}
        </div>}
        {!cardBody && description?.after && text}
        {!overlay &&
          <Reactions inactive={!!selection} key={galleryKey(caption)} message={caption} peer={peer} report={report} timestamp={timestamp}
            target={separateCaption ? 'caption' : undefined}/>}
      </div>
      {retryID ? <button className="chat-retry" inert={!!selection} onClick={() => retry(retryID)}>Not sent · Retry</button> :
        pendingMedia && placement === 'footer' ? <small className="chat-status" aria-hidden="true"/> :
        placement === 'footer' && status === 'queued' ? <SendingClock receipt /> :
        (prefix || label) && <small className="chat-status">{prefix}{readTime
          ? <><strong>{label}</strong> <time>{readTime}</time></> : label}</small>}
      {placement === 'beside' && !pendingMedia && !retryID && <SendingClock receipt compact />}
    </div>
    {!inlineTimes && <span className="chat-clock-rail"><time className="chat-clock">{localTime(createdAt)}</time></span>}
  </div>;
});

function TypingIndicator({ peer, accountId, ids }: { peer: Person; accountId: string; ids?: string[] }) {
  const { heads, departing, label } = useTypingHeads(peer, accountId, ids);
  return <>
    {peer.group && <div className="chat-typing-people" aria-hidden>
      {[...heads, ...departing].map(({ person, x, y, size }, index) => {
        const leaving = index >= heads.length;
        return <div key={person.id} style={{ opacity: leaving ? 0 : 1,
          transform: `translate(${x}px,${y}px) scale(${leaving ? .45 : size / 28})` }}>
          <Avatar person={person} size={28} />
        </div>;
      })}
    </div>}
    <div className="chat-typing" role="status" aria-label={label}><span/><span/><span/></div>
  </>;
}

type Props = {
  destination?: BotDestination;
  messageMember?: (id: string) => void;
  showInChat?: (peer: string, message: Message) => void;
  peer: Person; drafts: Map<string, Draft>; positions: Map<string, ReadingPosition>; focused: boolean; covered: boolean; obscured?: boolean;
  back?: { label: string; badge?: string; onClick: () => void };
  sidebar?: SidebarAction;
  onGalleryOpen?: () => void;
  match?: Message; needle?: string; closeSearch?: () => void; inlineSearch: boolean; publishSearch?: PublishSearchActions;
  find: () => void; target?: Message; handled: () => void; visit?: number; callVisit?: number;
};

export function Conversation(props: Props) {
  const route = appRoute(useChat(), props.peer);
  if (route) return <AppPage key={route === 'loading' ? 'waiting' : route.id} {...props}/>;
  return <Thread key={props.peer.id} {...props} />;
}

function AppPage({ peer, destination, back, sidebar, covered, focused, obscured, target, handled, visit,
  messageMember }: Props) {
  const chat = useChat();
  const [details, setDetails] = useState(false);
  const { bot, view, bell, title } =
    useAppPage(chat, peer, destination, focused && !details && !covered && !obscured);
  const app = bot.app;
  const mute = chatMuteMenu(chat, peer);
  const bellLabel = notificationLabel(mute, !!view?.alerts, bell);
  async function notifications(button: HTMLButtonElement) {
    if (!view || !app || app.pending) return;
    const toggle = () => app.alerts(view, !view.alerts);
    if (!mute) return toggle();
    bot.setMenuOpen(true);
    try {
      await showAlertChoices(button, [...mute.choices, {
        label: view.alerts ? 'Mute tab notifications' : 'Enable tab notifications', run: toggle,
      }]);
    } finally { bot.setMenuOpen(false); }
  }
  useLayoutEffect(() => setDetails(false), [visit, destination]);
  useEffect(() => { if (target && view) handled(); }, [target, view, handled]);
  useLayoutEffect(() => {
    if (details || !app?.pending || covered || obscured) return;
    function dismiss(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      // Closing the drawer restores focus to its trigger. Back still belongs
      // to the pending app there, while sidebar search keeps its own shortcuts.
      if (event.target instanceof Element && event.target.closest('.win-sidebar') &&
          !event.target.closest('.win-menu-trigger')) return;
      if (event.key === 'Escape' || event.key === 'BrowserBack' || (event.altKey && event.key === 'ArrowLeft')) {
        event.preventDefault();
      }
    }
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [details, covered, obscured, app?.pending]);

  return <section className="chat-pane" aria-label={peer.name} inert={covered} style={desktopChatStyle}
    data-switch-blocked={!!app?.pending || undefined}>
    <header className="chat-head" inert={details}>
      {back && <button className="chat-back chat-round chat-glass" disabled={!!app?.pending}
        aria-label={back.label} onClick={back.onClick}>
        <Glass/><ChevronLeft size={18}/>
        {back.badge && <span className="win-badge" aria-hidden>{back.badge}</span>}
      </button>}
      <button className="chat-person chat-glass" title={peer.group ? 'Group details' : 'View profile'}
        onClick={() => navigatePane('detail', true, () => setDetails(true), true)}>
        <Glass/><span className="win-chat-photo"><Avatar person={peer} size={28}/></span>
        <span className="chat-identity"><strong>{peer.name}</strong>
          {title && title !== peer.name && <small className="win-truncate">{title}</small>}
        </span>
        <ChevronRight size={14}/>
      </button>
      {view && app && <button key={peer.id + ':' + view.id} className="chat-round chat-glass"
        aria-label={bellLabel} title={bellLabel} aria-haspopup={mute ? 'menu' : undefined}
        disabled={!!app.pending} onClick={event => void notifications(event.currentTarget)}>
        <Glass/>{view.alerts && !mute?.muted ? <Bell size={17}/> : <BellOff size={17}/>}
      </button>}
      {view && <AppMenu bot={bot} toolbar/>}
      <ToolbarActions sidebar={sidebar}/>
    </header>
    <div className="bot-app" inert={details}>
      {view && app && <QuickAdd bot={app} view={view} />}
      {!view ? <div role="status" className="bot-content">Loading…</div> :
        <div className="bot-page" role="region" aria-label={view.title} tabIndex={0}>
          <div className="bot-content"><Surface bot={bot} view={view}/></div>
        </div>}
      <AppError bot={bot}/>
    </div>
    {details && <PeerProfile peer={peer} sidebar={sidebar} messageMember={messageMember}
      close={() => navigatePane('detail', false, () => setDetails(false), true)}/>}
  </section>;
}

function Thread({ peer, destination, back, sidebar, onGalleryOpen, focused, covered, obscured, drafts, positions, find, messageMember, showInChat, match, needle, closeSearch, publishSearch, inlineSearch, target, handled, visit = 0, callVisit }: Props) {
  const chat = useChat();
  const connectionTitle = useConversationTitle(chat);
  const empty = emptyNotice(chat, 'messages', connectionTitle);
  const selection = useMessageSelection(chat, peer);
  const selecting = selection.active;
  const { account, editMessage, canReply, removeLinkPreview } = chat;
  const [menu, setMenu] = useState<MenuTarget>();
  const [memberId, showMember] = useState<string>();
  const member = memberId && mentionMember(memberId, peer, account);
  const [forwarding, setForwarding] = useState<{ messages: readonly Message[]; selected?: boolean }>();
  const [notice, notify] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(''), 2200);
    return () => clearTimeout(timer);
  }, [notice]);
  const [deleting, setDeleting] = useState<Message>();
  const [pending, setPending] = useState<Action>();
  const [error, report] = useState('');
  const [gallery, setGallery] = useState<PhotoSelection & { profilePeer?: string }>();
  const pane = useRef<HTMLElement>(null);
  const [reader, setReader] = useState<{ width: number; height: number; view: DOMRect }>();
  // An explicit selection (including this same conversation from a search
  // result or notification) returns to the existing transcript.
  const [profile, setProfile] = useState<{ visit: number; author?: string }>();
  useLayoutEffect(() => setProfile(undefined), [callVisit]);
  const author = profile?.visit === visit ? profile.author : undefined;
  const resolved = author ? groupMemberProfile(peer, author, chat) : undefined;
  const portrait = resolved?.kind === 'self' ? undefined : resolved;
  const details = profile?.visit === visit && (!author || !!portrait);
  useLayoutEffect(() => {
    if (profile && !details) setProfile(undefined);
  }, [profile, details]);
  const profileButton = useRef<HTMLButtonElement>(null);
  const closeProfile = useCallback(() => navigatePane('detail', false, () => setProfile(undefined), !author && !peer.saved && !peer.deleted), [author, peer.saved, peer.deleted]);
  const [preview, setPreview] = useState<'open' | 'held'>();
  const hold = useRef<number>(undefined);
  function cancelHold() { window.clearTimeout(hold.current); }
  useEffect(() => cancelHold, []);
  const openProfile = useCallback((author?: string) => {
    closeSearch?.();
    navigatePane('detail', true, () => setProfile({ visit, author }), !author && !peer.saved && !peer.deleted);
  }, [closeSearch, visit, peer.saved, peer.deleted]);
  const [hovering, setHovering] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const drop = useRef<((files: File[]) => void) | null>(null);
  useEffect(() => {
    if (details || gallery || covered || peer.deleted) void stopVoicePreview();
    return () => { void stopVoicePreview(); };
  }, [details, gallery, covered, peer.deleted]);
  const [first] = useState(() => target || peer.saved || peer.deleted ? undefined : chat.history?.firstUnread(peer.id));
  const [initial] = useState(() => target || first ? undefined : positions.get(peer.id));
  const page = useConversationHistory(chat, peer.id, target ?? first ?? initial);
  const botError = botSendError(peer);
  const { rows: thread, resolve, hasNewer, before: predecessor, after: successor } = page;
  const loadGallery = useGallery(chat, gallery?.profilePeer ?? portrait?.person.id ?? peer.id);
  const media = useMemo(() => gallery && loadGallery(), [gallery, loadGallery]);
  const location = useLocationViewer(chat, peer.id);
  const active = focused && !location.point && !preview && !member && !menu && !forwarding && !deleting && !gallery && !details && !peer.deleted;
  const bot = useBotApp(chat, peer, destination, !!target || !!closeSearch || selecting, active && !covered && !obscured);
  const showChat = !bot.panel;
  // Don't mark messages as read behind the inline results panel.
  const timeline = useTimeline(peer.id, bot.readable && active && !covered && !obscured && !pickerOpen && !peer.saved && !closeSearch, page, selecting,
    positions, { initial, first, visit, explicit: !!target || !!closeSearch });
  useLayoutEffect(() => {
    if (!selecting || covered) return;
    const node = timeline.list.current!;
    node.querySelector<HTMLElement>('[aria-checked=true]')?.focus({ preventScroll: true });
    function escape(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (e.ctrlKey && e.key.toLowerCase() === 'f') return e.preventDefault();
      if (e.key !== 'Escape' && !(e.altKey && e.key === 'ArrowLeft')) return;
      e.preventDefault();
      selection.cancel();
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [selecting, covered, timeline.list]);
  const composerHidden = useRef(false);
  useLayoutEffect(() => {
    if (showChat && !details && !selecting && !closeSearch && composerHidden.current) {
      const field = timeline.foot.current?.querySelector('textarea');
      (field ?? profileButton.current)?.focus({ preventScroll: true });
    }
    composerHidden.current = !showChat || details || selecting || !!closeSearch;
  }, [showChat, details, selecting, closeSearch, timeline.foot]);
  const { inlineTimes, showTimes, setShowTimes } = timeline;
  const jump = jumpToLatestLabel(chat.unreadByPeer?.[peer.id]);
  useLayoutEffect(() => {
    if (!target) return;
    if (peerId(target, account.id) !== peer.id || !timeline.locate(target, false)) {
      report('Message no longer available.');
    }
    // Consume the request so selecting the very same result jumps again.
    handled();
  }, [target, handled, timeline.locate, peer.id, account.id]);
  const beforeRemoval = useMessageDeletion(timeline.list);
  const composing = !hasNewer && contactTyping(peer, chat);
  const end = useCallback(() => setPending(undefined), []);
  // Paging a message off screen does not mean it has been deleted.
  const present = useCallback((message: Message) =>
    !!resolve(message) || !!chat.history?.locate(peer.id, message), [resolve, chat.history, peer.id]);
  useLayoutEffect(() => {
    if (menu && !present(menu.message)) setMenu(undefined);
    if (deleting) {
      const available = deleting.status === 'failed'
        ? !!chat.discardFailed && resolve(deleting)?.status === 'failed'
        : !!chat.deleteMessage && !peer.deleted && present(deleting);
      if (!available) setDeleting(undefined);
    }
    if (pending && !present('edit' in pending ? pending.edit : pending.reply)) end();
  }, [menu, deleting, pending, present, resolve, end, chat.deleteMessage, chat.discardFailed, peer.deleted]);
  const open = useCallback((selection: PhotoSelection) => {
    // Electron expands the entire window for the viewer. Keep both scrollers
    // at their prior size so the larger viewport can't clamp their offsets.
    setReader({ width: window.innerWidth, height: window.innerHeight, view: pane.current!.getBoundingClientRect() });
    onGalleryOpen?.();
    setGallery(selection);
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
  }, [onGalleryOpen]);
  const openQuote = useCallback((item: Message) => {
    const photo = photoQuote(item);
    const message = photo && photoReplyTarget(loadGallery(), photo.key);
    if (message) open({ message });
    else timeline.locate(item);
  }, [loadGallery, open, timeline.locate]);
  const dismiss = useCallback(() => {
    setGallery(undefined);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else setReader(undefined); // A windowed dialog has no native resize left to wait for.
  }, []);
  function jumpFromMedia(id: string, message: Message) {
    if (gallery) dismiss();
    if (!hasChatMessage(chat, id, message)) return notify('Message no longer available.');
    setProfile(undefined);
    showInChat?.(id, message);
  }
  useEffect(() => {
    if (!gallery) return;
    // Fullscreen is optional. Losing it to the system must leave the
    // dialog and its player running in the restored window.
    return () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [gallery]);
  useLayoutEffect(() => {
    if (gallery || !reader) return;
    const release = () => setReader(undefined);
    if (window.innerWidth === reader.width && window.innerHeight === reader.height) {
      release();
      return;
    }
    // The native window can finish restoring after the fullscreenchange event.
    window.addEventListener('resize', release, { once: true });
    return () => window.removeEventListener('resize', release);
  }, [gallery, reader]);

  useCallProbe(peer);
  const calls = useCallTimeline(peer.id, page);
  const cards = bot.app?.messages;
  const events = useMemo(() => withBotCards(calls, cards, page), [calls, cards, page]);
  const rows = useMemo(() => {
    const neighbors = [...(predecessor ? [predecessor] : []), ...thread, ...(successor ? [successor] : [])];
    const cells = [];
    // Keep messages keyed independently, even when paging adds a new start
    // to a sender's run. Only its avatar spans multiple rows of the grid.
    let line = 1, runStart = 1;
    const eventRow = (record: ChatEvent) => 'surface' in record ?
      <div key={'card:' + record.id} style={{ gridRow: line++, minWidth: 0 }}>
        <BotCard bot={bot} view={record} visible={bot.readable && active && showChat && !covered && !obscured && !selecting}/>
      </div> : <div key={'call:' + record.id} className="chat-call-event"
      style={{ gridRow: line++, height: callEventHeight }}>
      <CallButton peer={peer} record={record} selecting={selecting}/>
    </div>;
    for (const [index, message] of thread.entries()) {
      const calls = events.before.get(message);
      if (calls) cells.push(...calls.map(eventRow));
      const before = thread[index - 1] ?? predecessor;
      const after = thread[index + 1] ?? successor;
      const nextDay = startsNewDay(before?.createdAt, message.createdAt);
      const run = groupRun(peer, neighbors, index + (predecessor ? 1 : 0), account.id);
      const last = run ? run.last : !after || after.sender !== message.sender || after.createdAt - message.createdAt > 180000;
      const key = albumKey(message);
      if (nextDay) {
        cells.push(<div className="chat-day" key={'day:' + key} data-day={message.createdAt} style={{ gridRow: line++ }}>
          <span className="chat-date-chip">{dayTitle(message.createdAt)}</span>
        </div>);
      }
      if (timeline.unread && albumContains(message, timeline.unread)) {
        cells.push(<div key="unread" className="chat-unread" style={{ gridRow: line++ }}>Unread messages</div>);
      }
      if (message.botNotice) {
        cells.push(<div key={key} data-key={key} style={{ gridRow: line++ }}>
          <BotNotice peer={peer} row={message} onOpen={selecting || closeSearch ? undefined : bot.choose}/>
        </div>);
        continue;
      }
      if (run) {
        if (!index || run.first) runStart = line;
        if (run.last || index === thread.length - 1) {
          cells.push(<div key={'avatar:' + runStart} className="chat-gutter" title={run.author.name}
            style={{ gridRow: runStart + ' / ' + (line + 1) }}>
            {run.canOpenProfile && !selecting ? <button className="chat-portrait" type="button"
              aria-label={'Open profile for ' + run.author.name} onClick={() => openProfile(run.author.id)}>
              <Avatar person={run.author} size={avatarSize}/>
            </button> : <span className="chat-portrait"><Avatar person={run.author} size={avatarSize}/></span>}
          </div>);
        }
      }
      const archive = bot.archive(message);
      cells.push(<div key={key} style={{ gridRow: line }}>
        <Bubble cardBody={archive && <Surface bot={bot} view={archive} />} showMember={showMember} row={message} inlineTimes={inlineTimes} slide={timeline.slides.get(key)} selectPhoto={timeline.selectPhoto}
          match={match && albumKey(match) === key ? needle : undefined}
          selection={selecting ? selection : undefined}
          peer={peer} quote={message.replyTo && resolve(message.replyTo)} locate={openQuote}
          last={message === timeline.latestOutgoing} end={last} run={run} menu={setMenu} open={open} report={report}/>
      </div>);
      line++;
    }
    cells.push(...events.tail.map(eventRow));
    return cells;
  }, [events, bot, closeSearch, active, showChat, covered, obscured, thread, peer, resolve, timeline.unread, timeline.latestOutgoing, openQuote, timeline.slides, timeline.selectPhoto, predecessor, successor, open, openProfile, account.id, inlineTimes, selection, selecting, match, needle]);

  const allowed = menu && stored(menu.message, peer, account.id);
  const sources = menu && (menu.album ?? [menu.message]);
  const selectable = menu?.album?.filter(canForward);
  const editing = pending && 'edit' in pending;
  const acceptsDrop = showChat && !botError && (!peer.bot || canSendBotPhoto(peer)) && !selecting && !details && !peer.deleted && !editing;
  function editAction(message?: Message) {
    if (!message || peer.bot || message.botNotice || message.forwardedFrom || messageLocation(message) ||
        editing || !editMessage || message.sender !== account.id || !stored(message, peer, account.id)) return;
    return () => setPending({ edit: message });
  }
  useSearchActions(publishSearch, chat, peer, closeSearch, !editing && !selecting && !forwarding && !details && !covered ? {
    reply: canReply && !botError ? message => setPending({ reply: message }) : undefined,
    edit: editMessage && !peer.bot ? message => editAction(message)?.() : undefined,
    forward: chat.forward && (message => setForwarding({ messages: [message] })),
    select: message => { if (timeline.locate(message, false)) selection.start(message); },
  } : {});
  return <section ref={pane} inert={covered} className="chat-pane" aria-label={peer.name}
    data-app={!!bot.panel || undefined} data-tabs={bot.tabs || undefined}
    data-switch-blocked={!!(selecting || editing || menu || preview || forwarding || gallery || deleting || member || location.point) || undefined} data-selecting={selecting || undefined}
    style={{ ...desktopChatStyle, ...dateStyle, ...{ '--tabs-height': tabHeight + 'px' }, ...selectionStyle, ...portraitStyle, ...emojiReplyStyle, maxWidth: reader?.view.width, maxHeight: reader?.view.height }}
    onDragOver={e => {
      if (!e.dataTransfer.types.includes('Files')) return;
      e.preventDefault();
      if (acceptsDrop) setHovering(true);
    }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHovering(false); }}
    onDrop={e => {
      e.preventDefault();
      setHovering(false);
      if (acceptsDrop) drop.current?.(Array.from(e.dataTransfer.files));
    }}>
    {/* Keep the same laid-out scroller and composer behind the profile.
        Inert removes them from keyboard, pointer and accessibility navigation. */}
    <CodeCopy write={writeCode} notice={message => <div role="status" className="chat-copied">{message}</div>}>
    <div className="chat-scroll" role="log" inert={details || !showChat} data-group={peer.group ? '' : undefined} ref={timeline.list} onScroll={timeline.scroll}
      onWheel={event => { if (event.deltaY) timeline.tookControl(); }}
      onMouseDownCapture={closeSearch ? event => {
        // Let the dialog restore the search field, not the underlying link.
        if (event.button === 2 && (event.target as Element).closest('.chat-bubble')) event.preventDefault();
      } : undefined}
      data-times={showTimes && !inlineTimes ? '' : undefined}
      onContextMenu={async e => {
        if (selecting) return e.preventDefault();
        if (e.defaultPrevented || (e.target as Element).closest('.chat-bubble, button, .win-scrollbar')) return;
        e.preventDefault();
        if (!inlineTimes && await timesMenu(showTimes, Math.round(e.clientX), Math.round(e.clientY))) setShowTimes(!showTimes);
      }}
      onKeyDown={e => {
        if (!e.defaultPrevented && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
          timeline.tookControl();
          if (showTimes) setShowTimes(false);
        }
      }}
      onPointerDown={e => {
        timeline.tookControl();
        if (showTimes && e.button === 0 && (e.target as Element).closest('.win-scrollbar')) setShowTimes(false);
      }}
      onPointerCancel={e => { if (showTimes && e.pointerType === 'touch') setShowTimes(false); }}>
      <OverlayScrollbar />
      <DeletionMotion chat={chat} peer={peer.id} rows={thread}
        beforeRemoval={focused && !covered && !details && !gallery && !peer.deleted ? beforeRemoval : undefined}>
      <History rows={thread} anchor={timeline.anchor} content={timeline.history}>
        {!rows.length && !composing && <div className="chat-empty">
          <Avatar person={peer} size={60}/>
          {peer.bot ? <BotIntro person={peer}/> : peer.saved ? <>
            <strong>{peer.name}</strong>
            <p>Keep notes, links and files here across your devices.</p>
          </> : empty && <>
            {empty.label}
            {empty.reconnect && <button className="win-action" onClick={empty.reconnect}>Reconnect</button>}
          </>}
        </div>}
        <MapPreviewsEnabled value={showChat && !covered && !details}>
          <VoicePreviewsEnabled value={active && showChat && !covered && !obscured}>
            <OpenLocation.Provider value={location.open}>{rows}</OpenLocation.Provider>
          </VoicePreviewsEnabled>
        </MapPreviewsEnabled>
        <div key={thread.length ? galleryKey(thread.at(-1)!) : 'start'} className="chat-typing-space" data-typing={composing}>
          {composing && <TypingIndicator peer={peer} accountId={account.id} ids={chat.typingMembers?.[peer.id]} />}
        </div>
      </History>
      </DeletionMotion>
    </div>
    </CodeCopy>
    <DatePin history={timeline.history} rows={thread} preceding={predecessor?.createdAt} inlineSearch={inlineSearch} />
    {selecting ? <header className="chat-head chat-select-head">
      <strong role="status" className="chat-glass"><Glass/>{selection.messages.length ? selection.messages.length + ' selected' : 'Select messages'}</strong>
      <button className="chat-glass" aria-label="Cancel selection" disabled={selection.busy} onClick={selection.cancel}><Glass/>Cancel</button>
    </header> : !inlineSearch && <header className="chat-head" inert={details}>
      {back && <button aria-label={back.label} className="chat-back chat-round chat-glass" onClick={back.onClick}>
        <Glass/><ChevronLeft size={18}/>
        {back.badge && <span className="win-badge" aria-hidden="true">{back.badge}</span>}
      </button>}
      <button className="chat-person chat-glass" title={peer.saved ? 'Saved media' : peer.group ? 'Group details' : 'View profile'}
        aria-label={peer.bot || connectionTitle ? peer.name + (peer.bot ? ', Bot' : '') +
          (connectionTitle ? ', Pepper ' + connectionTitle : '') : undefined}
        ref={profileButton} aria-haspopup="dialog" aria-keyshortcuts="Shift+F10 ContextMenu"
        onClick={() => { if (!preview) openProfile(); }}
        onContextMenu={e => { e.preventDefault(); cancelHold(); setPreview('open'); }}
        onKeyDown={e => {
          if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
          e.preventDefault();
          setPreview('open');
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          cancelHold();
          hold.current = window.setTimeout(() => setPreview('held'), 450);
        }}
        onPointerUp={cancelHold} onPointerLeave={cancelHold} onPointerCancel={cancelHold}>
        <Glass/><span className="win-chat-photo">
          <Avatar person={peer} size={28}/>
          <OnlineDot online={!connectionTitle && contactOnline(peer, chat)} portraitSize={28} />
        </span>
        <span className="chat-identity">
          <strong>{peer.name}</strong>
          {connectionTitle && <small key={connectionTitle} className="win-truncate">{connectionTitle}</small>}
        </span>
        <ChevronRight size={14}/>
      </button>
      <ToolbarActions find={peer.deleted ? undefined : find} sidebar={sidebar}/>
    </header>}
    <BotPanel bot={bot} hidden={details} />
    <footer className="chat-foot" ref={timeline.foot} inert={details || !showChat}>
      {timeline.jump && <button aria-label={jump.label} onClick={timeline.latest} className="chat-jump chat-round chat-glass">
        <Glass/><ChevronDown size={20}/>
        {jump.badge && <span className="win-badge" aria-hidden="true">{jump.badge}</span>}
      </button>}
      {botError || peer.deleted ? <div className="chat-deleted chat-glass"><Glass/>{botError || 'This account has been deleted.'}</div> :
        <Composer bot={bot} drafts={drafts} peer={peer} focused={showChat && active && !selecting && !closeSearch}
          obscured={covered || !!obscured} pending={pending} present={present} launch={timeline.launch}
          openQuote={openQuote} editLatest={hasNewer ? undefined : editAction(page.messages.at(-1))}
          end={end} fileDrop={drop} error={error} report={report} setPickerOpen={setPickerOpen}/>}
      {selecting && <SelectionActions peer={peer} selection={selection} forward={messages => setForwarding({ messages, selected: true })}/>}
    </footer>
    {hovering && <div className="chat-drop">{peer.bot ? 'Drop one photo here' : chat.sendAttachment ? 'Drop files here' :
      chat.canSendVideos ? 'Drop photos and videos here' : 'Drop photos here'}</div>}
    {details && <PeerProfile peer={portrait?.person ?? peer} member={portrait?.kind} groupId={portrait ? peer.id : undefined} open={open}
      close={closeProfile} showInChat={showInChat && jumpFromMedia} sidebar={portrait ? undefined : sidebar} find={portrait ? undefined : find} messageMember={messageMember}/>}
    {member && <MentionProfile person={member} dismiss={() => showMember(undefined)}
      open={member.id !== account.id && groupMemberProfile(peer, member.id, chat)
        ? () => { showMember(undefined); openProfile(member.id); } : undefined}/>}
    {preview && <ProfilePreview peer={peer} pane={pane} held={preview === 'held'} dismiss={() => setPreview(undefined)}
      open={openProfile} find={find}/>}
    {menu && <MessageMenu key={galleryKey(menu.message)} target={menu} peer={peer} stored={!!allowed} dismiss={() => setMenu(undefined)} failed={report}
      select={stored(menu.slide, peer, account.id) ? () => { closeSearch?.(); selection.start(menu.slide); } : undefined}
      selectAlbum={!peer.deleted && selectable && selectable.length > 1
        ? { count: selectable.length, start: () => { closeSearch?.(); selection.startAlbum(selectable); } } : undefined}
      showTimes={showTimes} toggleTimes={inlineTimes ? undefined : () => setShowTimes(!showTimes)}
      requestDelete={!menu.reactionTarget && ((allowed && chat.deleteMessage) || canDiscardFailed(chat, menu.message)) ? () => setDeleting(menu.message) : undefined}
      reply={allowed && !botError && !editing && canReply ? () => setPending({ reply: menu.message }) : undefined}
      forward={allowed && chat.forward && sources?.every(canForward) ? () => setForwarding({ messages: sources }) : undefined}
      edit={editAction(menu.message)}
      remove={() => { try { removeLinkPreview?.(menu.message); } catch { report('Couldn’t remove preview.'); } }}/>}
    {forwarding && <ForwardDialog messages={forwarding.messages}
      stale={peer.deleted || !chat.forward || (forwarding.selected && forwarding.messages !== selection.messages)}
      dismiss={(result, sent) => {
        setForwarding(undefined);
        if (forwarding.selected && sent) selection.cancel();
        if (result) notify(result);
      }}/>}
    {notice && <div role="status" className="chat-copied">{notice}</div>}
    {deleting && <DeleteMessageDialog message={deleting} peer={peer} deleteMessage={chat.deleteMessage}
      dismiss={() => setDeleting(current => current === deleting ? undefined : current)}/>}
    {gallery && media && <Gallery items={media} start={gallery} dismiss={dismiss}
      showInChat={showInChat && (item => jumpFromMedia(gallery.profilePeer ?? peer.id, item))}
      reply={canReply && !peer.deleted && !botError && !editing && !selecting && !details && !gallery.profilePeer ? key => {
        const item = photoReplyTarget(loadGallery(), key);
        if (!item || !stored(item, peer, account.id) || !present(item)) return;
        dismiss();
        closeSearch?.();
        setPending({ reply: item });
      } : undefined}/>}
    {location.session && <LocationViewer key={location.session.token} session={location.session} close={location.close} detach={location.detach} />}
  </section>;
}
