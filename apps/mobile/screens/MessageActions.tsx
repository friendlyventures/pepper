import { requireNativeModule, requireNativeView } from 'expo';
import { Image } from 'expo-image';
import { type ReactNode, type Ref, useContext, useImperativeHandle, useRef, useState } from 'react';
import {
  Platform, Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View,
  type NativeSyntheticEvent, type ViewProps,
} from 'react-native';
import { showAlert } from '../showAlert';
import Animated, { cubicBezier, FadeOut, LayoutAnimationConfig, useReducedMotion } from 'react-native-reanimated';

import { botSendError, canReactToMessage } from '../bots';
import { canDiscardFailed } from '../receipt';
import { useChat } from '../chatContext';
import { messagePreview } from '../chatPreview';
import { locationCoordinates, messageLocation, staticLocationBody } from '../location';
import { canForward } from '../forwarding';
import { groupAuthor, mineReactions, reactionPills } from '../groups';
import type { MessagePart, WebLink } from '../links/messageLinks';
import { messageCopy, messageLinkRanges } from '../links/messageCopy';
import { sharedSpeech } from '../searchIndex';
import { openLink } from '../links/MessageText';
import { CopyCode } from '../links/CodeCopy';
import { photoReplyLabel } from '../albums';
import { galleryKey, isReplyablePhoto } from '../mediaGallery';
import { MediaCopyActions, MediaReactionOverlay, PhotoPresentation, photoQuoteCorners, usePhotoSource } from '../MessagePhoto';
import { SymbolView } from './symbols';
import { defaultQuickReactions, mediaLabel, type Message, type Person } from '../model';
import { reactionPillHeight, ReactionPills } from '../ReactionPills';
import { deferredVideo } from '../receivedVideo';
import { downloadVideoCopy, removeClip } from '../receivedVideoFile';
import { copyCachedVideo, copyMedia } from '../savePhoto';
import { DeleteMessageDialog } from './DeleteMessageDialog';
import { DeletingClip } from './MessageDust';
import { BubbleTime } from './MessageMotion';
import { Sheet, useScreen } from './Screen';
import { SwipeReply } from './SwipeReply';
import { themedStyles } from './theme';
import { ControlSurface, IconButton, noScrollIndicators, SendingClock } from './ui';

type Action = { action: 'react'; emoji: string } | { action: 'copyLink'; href: string } |
  { action: 'reply' | 'forward' | 'select' | 'selectAlbum' | 'edit' | 'delete' | 'retry' | 'details' | 'share' | 'removePreview' | 'copy' | 'copyMedia' };
// Earlier binaries can load the same JS update but don't accept these view props.
const nativeSelection = (Platform.OS === 'ios' || Platform.OS === 'android') &&
  requireNativeModule<{ hasMessageSelection?: boolean }>('PepperActions').hasMessageSelection;
const iosSelection = Platform.OS === 'ios' && nativeSelection;
const Menu = Platform.OS === 'ios' || Platform.OS === 'android'
  ? requireNativeView<ViewProps & {
      ref: Ref<{ nativeTag: number | null }>;
      body: string; choices: string[]; mine: string; mineAll: string[]; canReply: boolean; canForward: boolean; canRetry: boolean; canEdit: boolean;
      accountId: string; outgoing: boolean; canRemovePreview: boolean; railLeft?: number; railRight?: number;
      canDelete: boolean; canSelect?: boolean; selectAlbumCount?: number; mediaCopyLabel: string;
      copyOnly: boolean; canCopyText: boolean; copyLinks: { start: number; length: number; href: string; preview: boolean }[];
      selectionScale?: number; selectionRuns?: Exclude<MessagePart, string>[];
      menuColors?: Record<'background' | 'surface' | 'text' | 'muted' | 'primary' | 'selection' | 'error', string>;
      onAction: (event: NativeSyntheticEvent<Action>) => void;
    }>('PepperActions')
  : null;

const fadePill = FadeOut.duration(200);
const footerInset = 8;
const collapsed = { minWidth: 0, minHeight: 0 };
function PillContainer({ children }: { children: ReactNode }) {
  return <Animated.View exiting={fadePill}>{children}</Animated.View>;
}

const resize = {
  transitionProperty: ['minWidth', 'minHeight'] as ('minWidth' | 'minHeight')[],
  transitionDuration: 400,
  transitionTimingFunction: cubicBezier(0.22, 0.9, 0.24, 1),
};
// Only the first part of a width collapse is visible. Once the footer
// reaches the text width, the text keeps the bubble from shrinking further.
const collapse = {
  ...resize,
  transitionTimingFunction: [cubicBezier(0.38, 0.08, 0.5, 0.94), resize.transitionTimingFunction],
};

// Measure the live pills at the available bubble width, independently of the
// reveal. This keeps them from rewrapping during a resize. The inverted list
// moves older rows as the footer grows, leaving the photo and text unscaled.
function ReactionFooter({ width, children, timestamp }: { width: number; children: ReactNode; timestamp?: ReactNode }) {
  const { s } = useStyles();
  // History with existing reactions starts at its natural size. Attach the
  // transition only once we know the initial geometry, never animating it in.
  const [size, setSize] = useState(children ? undefined : collapsed);
  if (!children && !size?.minHeight) return timestamp;
  // Keep the original time as the minimum during the reveal. Only the
  // final line grows around it, even when earlier lines wrap.
  const clockHeight = children && size?.minHeight !== 0 ? reactionPillHeight + footerInset : 0;
  return <LayoutAnimationConfig skipExiting>
    <Animated.View style={[s.reveal, children ? size : collapsed, size && (children ? resize : collapse)]}
      onCSSTransitionEnd={event => {
        if (!children && event.propertyName === 'minHeight') setSize(collapsed);
      }}>
      <View style={size && { position: 'absolute', top: 0, width }} pointerEvents="box-none">
        <View style={[s.start, s.footer]} onLayout={({ nativeEvent: { layout } }) => {
          if (!children) return;
          const { width: minWidth, height: minHeight } = layout;
          setSize(last => last?.minWidth === minWidth && last.minHeight === minHeight ? last : { minWidth, minHeight });
        }}>{children}</View>
      </View>
      {!!timestamp && <Animated.View pointerEvents="none" style={[s.clock, !size && s.initialClock,
        { minHeight: clockHeight }, size && resize]}>{timestamp}</Animated.View>}
    </Animated.View>
  </LayoutAnimationConfig>;
}

export function MessageActions({ item, album, region, contact, outgoing, delivery, label, links, codes, parts, previewHref, overlay, timestamp, reactionWidth, children, onReply, onJump, jumpLabel, onEdit, onForward, onSelect, onSelectAlbum, selecting }: {
  item: Message; contact?: Person; outgoing: boolean; delivery: string; label: string;
  overlay?: { width: number; height: number };
  reactionWidth: number;
  timestamp?: { time: string; ref?: Ref<React.ComponentRef<typeof View>> };
  // Album photos and their shared caption have sibling native menus. The
  // enclosing swipe gesture still owns the entire row.
  region?: 'photo' | 'caption' | 'result';
  children: (reactions: (photo?: Message) => ReactNode, wrapPhoto?: (photo: ReactNode) => ReactNode, quickReact?: () => void) => ReactNode;
  links: WebLink[]; codes: string[]; parts: MessagePart[]; previewHref?: string;
  onReply?: (item: Message) => void;
  onJump?: () => void;
  jumpLabel?: string;
  onEdit?: (item: Message) => void;
  album?: readonly Message[];
  onForward?: (messages: readonly Message[]) => void;
  onSelect?: (item: Message) => void;
  onSelectAlbum?: (items: readonly Message[]) => void;
  selecting?: boolean;
}) {
  const { color, s } = useStyles();
  const { fontScale } = useWindowDimensions();
  const point = messageLocation(item);
  const speech = region === 'result' && !item.body && sharedSpeech(item);
  const copiedBody = speech || staticLocationBody(item.body);
  const displayBody = point ? locationCoordinates(point) : speech || item.body;
  const runs = iosSelection && !point && (parts.length > 1 || typeof parts[0] !== 'string')
    ? parts.map(part => typeof part === 'string' ? { text: part } : part) : undefined;
  const copy = useContext(CopyCode);
  const { paddingLeft, paddingRight, vertical } = useScreen();
  const chat = useChat();
  const {
    account, quickReactions = defaultQuickReactions, canReply, react, removeLinkPreview,
    deleteMessage, retry, setBusy, connection, loadImage, history,
  } = chat;
  const [dialog, setDialog] = useState<'details' | 'delete'>();
  const bubbleRef = useRef<{ nativeTag: number | null }>(null);
  const target = region === 'caption' ? 'caption' : undefined;
  const copyOnly = region === 'result' && !contact;
  const selectedReactions = target ? item.captionReactions : item.reactions;
  const pills = contact ? reactionPills(item, account, contact, target) : [];
  const reduceMotion = useReducedMotion();
  const writable = !!contact && !contact.deleted && connection !== 'revoked';
  const stored = writable && item.status !== 'failed' && item.status !== 'queued';
  const enabled = stored && canReactToMessage(contact, item, chat, target);
  const reply = stored && canReply && onReply ? () => onReply(item) : undefined;
  const edit = stored && outgoing && !point && !item.forwardedFrom && onEdit ? () => onEdit(item) : undefined;
  const forward = onForward && connection !== 'revoked' && (album ? album.every(canForward) : canForward(item))
    ? () => onForward(album ? [...album] : [item]) : undefined;
  // A shared caption can belong to a photo that isn't visible. Deleting
  // its message would silently remove that photo too. Delete on the card.
  const discard = !target && canDiscardFailed(chat, item);
  const canDelete = !target && (discard || (stored && !!deleteMessage));
  function requestDelete() {
    if (!canDelete) return;
    if (!discard) return setDialog('delete');
    showAlert('Delete unsent message?', 'This removes it from this device.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => chat.discardFailed?.(item) },
    ]);
  }
  const select = stored && onSelect ? () => onSelect(item) : undefined;
  const eligible = writable && onSelectAlbum && album?.filter(canForward);
  const selectAlbum = eligible && eligible.length > 1 && onSelectAlbum ? () => onSelectAlbum(eligible) : undefined;
  const selectAlbumCount = eligible && selectAlbum ? eligible.length : 0;
  const canRetry = !target && writable && !botSendError(contact) && item.status === 'failed' && !!item.submissionId;
  const canRemovePreview = region !== 'photo' && stored && outgoing && !!previewHref && !!removeLinkPreview;
  const author = contact && groupAuthor(contact, item.sender, item.botAuthorName);
  const sender = outgoing ? 'You' : author?.name ?? 'Unknown contact';
  const align = outgoing ? s.end : s.start;
  // A photo and its caption can have separate menus. Only the visible
  // paragraph owns its links. A preview uses its verified body destination.
  const copyLinks = !point && region !== 'photo' && links.length ? messageLinkRanges(parts)
    .map(range => ({ ...range, preview: range.href === previewHref })) : [];
  const canCopyText = !copyLinks.length || messageCopy(item, undefined, links).copyText;
  const mediaCopyLabel = !copyOnly && !target && item.image && loadImage ? (item.image.kind ? 'Copy video' : 'Copy photo') : '';

  function copyLink(href: string) {
    if (!href) return;
    const target = messageCopy(item, href, links).copyLink;
    if (target) copy(target, 'Link');
  }

  function copyOriginal() {
    if (target || !item.image || !loadImage) return;
    const image = item.image;
    copy({
      subject: image.kind ? 'Video' : 'Photo',
      async write(isCurrent) {
        const video = deferredVideo(item) ? await downloadVideoCopy(item, chat.loadVideo, isCurrent) : undefined;
        try {
          const uri = video ? video.uri : await loadImage(item, isCurrent);
          if (!isCurrent()) return;
          if (history && contact && item.status !== 'queued' && item.status !== 'failed' && !history.locate(contact.id, item)) {
            throw new Error('Media unavailable.');
          }
          if (video?.file) await copyCachedVideo(video.file.name);
          else if (uri) await copyMedia(uri, video ? { kind: 'video' } : image);
          else throw new Error('Media unavailable.');
        } finally {
          removeClip(video?.file);
        }
      },
    });
  }

  function removePreview() {
    if (!canRemovePreview) return;
    try {
      removeLinkPreview(item);
    } catch {
      showAlert('Couldn’t remove preview', 'Try again.');
    }
  }

  // The bubble is a single accessibility element. Expose each parsed link
  // separately, even when several in the same message share a domain.
  const actions = links.map(({ host }, index) => ({
    name: 'link' + index,
    label: links.length === 1 ? 'Open ' + host : `Open link ${index + 1}, ${host}`,
  }));
  codes.forEach((_, index) => actions.push({ name: 'code' + index,
    label: codes.length === 1 ? 'Copy code' : 'Copy code ' + (index + 1) }));
  const mediaActions: typeof actions = [];
  if (onJump) actions.push({ name: 'jump', label: jumpLabel ?? 'Go to original message' });
  if (mediaCopyLabel) mediaActions.push({ name: 'copyMedia', label: mediaCopyLabel });
  copyLinks.forEach((_, index) => mediaActions.push({ name: 'copyLink' + index,
    label: copyLinks.length === 1 ? 'Copy link' : `Copy link ${index + 1}, ${links[index].host}` }));
  if (copiedBody && canCopyText) mediaActions.push({ name: 'copy', label: speech ? 'Copy transcript' : 'Copy text' });
  if (forward) mediaActions.push({ name: 'forward', label: 'Forward' });
  if (select) mediaActions.push({ name: 'select', label: 'Select' });
  if (selectAlbum) mediaActions.push({ name: 'selectAlbum', label: `Select All ${selectAlbumCount} Items` });
  actions.push(...mediaActions);
  if (canRemovePreview) actions.push({ name: 'removePreview', label: 'Remove preview' });
  if (edit) actions.push({ name: 'edit', label: 'Edit message' });
  if (canDelete) actions.push({ name: 'delete', label: 'Delete message' });

  const summary = pills.map(pill => {
    const names = pill.people.map(p => p.id === account.id ? 'You' : p.name);
    return pill.emoji + ' ' + (names.length === pill.count ? names.join(', ') : pill.count);
  });
  if (enabled) {
    for (const pill of pills) {
      actions.push({ name: 'toggle-' + pill.emoji, label: (pill.mine ? 'Remove reaction ' : 'React with ') + pill.emoji });
    }
  }

  function setReaction(emoji: string | null) {
    if (!enabled) return;
    try {
      react(item, emoji, target);
    } catch {
      showAlert('Couldn’t save reaction', 'Try reacting again.');
    }
  }

  async function share() {
    setBusy(true);
    try {
      await Share.share({ message: copiedBody });
    } catch {
      showAlert('Couldn’t share message');
    } finally {
      setBusy(false);
    }
  }

  function choose({ nativeEvent: event }: NativeSyntheticEvent<Action>) {
    switch (event.action) {
      case 'react': return setReaction(event.emoji);
      case 'reply': reply?.(); break;
      case 'forward': forward?.(); break;
      case 'select': select?.(); break;
      case 'selectAlbum': selectAlbum?.(); break;
      case 'edit': edit?.(); break;
      case 'retry': if (canRetry && item.submissionId) retry(item.submissionId); break;
      case 'share': void share(); break;
      case 'copy': copy(copiedBody); break;
      case 'copyLink': copyLink(event.href); break;
      case 'copyMedia': copyOriginal(); break;
      case 'removePreview': removePreview(); break;
      case 'delete': requestDelete(); break;
      case 'details': setDialog('details'); break;
    }
  }

  function copyAccessibleLink(name: string) {
    const link = copyLinks[Number(name.slice('copyLink'.length))];
    if (link) copyLink(link.href);
  }

  const clock = !overlay && timestamp && <BubbleTime {...timestamp} outgoing={outgoing} />;
  // Keep the first-pop marker mounted without creating native views for
  // unreacted messages. Width is layout, never identity: remounting the
  // footer during a divider drag restarts each existing pill's entrance.
  function reactions(photo = item) {
    const active = photo === item;
    const shown = active ? pills : contact ? reactionPills(photo, account, contact) : [];
    // The animated tray measures at the maximum width. Reserve the localized
    // clock there, but anchor the visible time to the actual bubble edge.
    const paired = clock && shown.length > 0 && <BubbleTime paired time={timestamp.time} outgoing={outgoing} />;
    return <ReactionPills pills={shown} media={overlay} photoBadge={!!photo.image && !photo.image.kind} messageKey={photo.sender + ':' + photo.id}
      PillContainer={overlay || reduceMotion ? undefined : PillContainer}
      trailing={reduceMotion ? paired : paired && <View style={s.reserve}>{paired}</View>}
      wrapRow={overlay ? undefined : row => {
        if (reduceMotion) return row ? <View style={s.footer}>{row}</View> : clock;
        return <ReactionFooter width={reactionWidth} timestamp={clock}>{row}</ReactionFooter>;
      }}
      colors={color} reduceMotion={reduceMotion} onReact={!selecting && active && enabled ? setReaction : undefined} />;
  }

  function menu(bubble: ReactNode) {
    if (!Menu) return <View style={align}>{bubble}</View>;
    return (
      <Menu ref={bubbleRef} accessible={region !== 'result' && (!!target || (!item.image && !item.attachment && !point))}
        accessibilityLabel={[label, ...summary].join(', ')} style={region ? s.stretch : align} body={displayBody}
        mediaCopyLabel={mediaCopyLabel} copyOnly={copyOnly} canCopyText={canCopyText} copyLinks={copyLinks} accessibilityActions={actions}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName.startsWith('code')) {
            const code = codes[Number(actionName.slice(4))];
            if (code) copy(code);
            return;
          }
          if (actionName === 'removePreview') return removePreview();
          if (actionName === 'jump') return onJump?.();
          if (actionName === 'copyMedia') return copyOriginal();
          if (actionName.startsWith('copyLink')) return copyAccessibleLink(actionName);
          if (actionName === 'copy') return copy(copiedBody);
          if (actionName === 'forward') return forward?.();
          if (actionName === 'select') return select?.();
          if (actionName === 'selectAlbum') return selectAlbum?.();
          if (actionName === 'edit') return edit?.();
          if (actionName === 'delete') return requestDelete();
          const pill = pills.find(p => actionName === 'toggle-' + p.emoji);
          if (pill) return setReaction(pill.emoji);
          const link = links[actions.findIndex(action => action.name === actionName)];
          if (link) openLink(link);
        }}
        accountId={account.id} outgoing={outgoing}
        {...Platform.select({
          ios: { railLeft: vertical ? paddingLeft : 0, railRight: vertical ? paddingRight : 0 },
          android: { menuColors: {
            background: color.background, surface: color.surface, text: color.text,
            muted: color.muted, primary: color.primary, selection: color.selection, error: color.error,
          } },
        })}
        choices={enabled ? quickReactions : []} mine={selectedReactions?.mine ?? ''} mineAll={mineReactions(selectedReactions)}
        {...nativeSelection && { canSelect: !!select, selectAlbumCount }}
        {...iosSelection && { selectionScale: fontScale, selectionRuns: runs }}
        canReply={!!reply} canForward={!!forward} canEdit={!!edit} canDelete={canDelete} canRetry={canRetry} canRemovePreview={canRemovePreview} onAction={choose}>
        {!target && (item.image || item.attachment || point) ? (
          <MediaCopyActions.Provider value={{
            // Media buttons are individually focusable even when the sender header is omitted.
            accessibilityValue: !outgoing && contact?.group && (item.image || point)
              ? { text: 'From ' + sender + (author?.bot ? ', bot' : '') } : undefined,
            accessibilityActions: mediaActions,
            onAccessibilityAction: ({ nativeEvent: { actionName } }) => {
              if (actionName === 'copyMedia') copyOriginal();
              if (actionName.startsWith('copyLink')) copyAccessibleLink(actionName);
              if (actionName === 'copy') copy(copiedBody);
              if (actionName === 'forward') forward?.();
              if (actionName === 'select') select?.();
              if (actionName === 'selectAlbum') selectAlbum?.();
            },
          }}>{bubble}</MediaCopyActions.Provider>
        ) : bubble}
      </Menu>
    );
  }

  if (item.notificationPreview || album?.some(photo => photo.notificationPreview)) return <View
    accessible accessibilityLabel={item.image ? `Loading, ${label}` : label} pointerEvents="none" style={target ? s.stretch : align}>
    {children(() => null)}
  </View>;
  const quickReact = enabled && !outgoing && author?.bot && !selecting && !region &&
    parts.every(part => typeof part === 'string') && quickReactions.length
    ? () => setReaction(quickReactions[0]) : undefined;
  const message = region === 'photo' ? children(reactions, menu) : menu(children(reactions, undefined, quickReact));
  const body = Platform.OS === 'android' && item.image?.kind === 'gif'
    ? <DeletingClip.Provider value={dialog === 'delete'}>{message}</DeletingClip.Provider> : message;
  const content = overlay ? <MediaReactionOverlay.Provider value={pills.length ? (
    <ReactionPills pills={pills} media={overlay} photoBadge={!item.image?.kind} messageKey={item.sender + ':' + item.id}
      colors={color} reduceMotion />
  ) : null}>{body}</MediaReactionOverlay.Provider> : body;
  return (
    <>
      {region === 'result' ? content : target ? <View pointerEvents={selecting ? 'none' : 'auto'} accessibilityElementsHidden={selecting}
        importantForAccessibility={selecting ? 'no-hide-descendants' : 'auto'}>{content}</View>
        : <SwipeReply outgoing={outgoing} reply={reply} selecting={selecting}>{content}</SwipeReply>}
      {dialog === 'delete' && stored && deleteMessage && (
        <DeleteMessageDialog bubble={bubbleRef} item={item} contact={contact} close={() => setDialog(undefined)} deleteMessage={deleteMessage} />
      )}
      {dialog === 'details' && (
        <Sheet title="Message details" close={() => setDialog(undefined)}>
          <ScrollView {...noScrollIndicators} contentContainerStyle={s.details}>
            <Text style={s.name} accessibilityLabel={!outgoing && author?.bot ? sender + ', bot' : undefined}>{sender}</Text>
            {!!item.forwardedFrom && <Text style={s.note}>Forwarded from {item.forwardedFrom}</Text>}
            <View style={s.timestamp}>
              <Text style={s.note}>{new Date(item.createdAt).toLocaleString()}</Text>
              {item.status === 'queued' ? <SendingClock /> : !!delivery && <Text style={s.note}>· {delivery}</Text>}
            </View>
            {!!item.editedAt && <Text style={s.note}>{point?.expiresAt ? 'Updated' : 'Edited'} {new Date(item.editedAt).toLocaleString()}</Text>}
            <Text selectable style={s.text}>{displayBody || mediaLabel(item.image, item.attachment)}</Text>
            {summary.map(text => <Text key={text} style={s.reactor}>{text}</Text>)}
          </ScrollView>
        </Sheet>
      )}
    </>
  );
}

type Thumbnail = React.ComponentRef<typeof View>;

function QuotePhoto({ item, thumbnail }: { item: Message; thumbnail?: Ref<Thumbnail> }) {
  const { color, s } = useStyles();
  const { source, failed } = usePhotoSource(item);
  return <View ref={thumbnail} collapsable={false} style={s.quotePhoto} accessible={false}>
    {source ? <Image source={source} contentFit="cover" cachePolicy="memory" style={StyleSheet.absoluteFill}
      accessible={false} onError={failed} /> : <SymbolView name="photo.on.rectangle" size={18} tintColor={color.muted} />}
  </View>;
}

function Quote({ item, name, outgoing, thumbnail }: { item?: Message; name: string; outgoing?: boolean; thumbnail?: Ref<Thumbnail> }) {
  const { color, s } = useStyles();
  const tint = outgoing ? color.outgoingNote : color.primary;
  const photo = isReplyablePhoto(item) ? item : undefined;
  return (
    <View style={[s.quote, { borderLeftColor: tint }, photo && s.withPhoto]}>
      {photo && <QuotePhoto key={galleryKey(photo)} item={photo} thumbnail={thumbnail} />}
      <View style={s.quoteText}>
        {item && <Text numberOfLines={1} style={[s.author, { color: tint }]}>{name}</Text>}
        <Text numberOfLines={1} style={[s.note, outgoing && { color: color.onOutgoing }]}>
          {photo ? photoReplyLabel(photo) : item ? messagePreview(item) : 'Original message unavailable'}
        </Text>
      </View>
    </View>
  );
}

export function QuotedMessage({ ref, item, name, outgoing, jump, floating }: {
  ref?: Ref<() => void>;
  item?: Message; name: string; outgoing: boolean; jump?: () => void; floating?: boolean;
}) {
  const { base, color, s } = useStyles();
  const thumbnail = useRef<Thumbnail>(null);
  const viewer = useContext(PhotoPresentation);
  const photo = isReplyablePhoto(item) ? item : undefined;
  const style = floating ? [s.floating, { backgroundColor: outgoing ? color.outgoing : color.surface }] : s.excerpt;
  function open() {
    if (!photo || !viewer) return jump?.();
    viewer.present({ message: photo, thumbnail, corners: photoQuoteCorners, fromQuote: true });
  }
  // The native bubble can be one accessibility element, hiding the inner Pressable.
  useImperativeHandle(ref, () => open);
  if (!jump) return <View style={style}><Quote item={item} name={name} outgoing={outgoing} /></View>;
  return (
    <Pressable disabled={!item} testID={photo ? 'photo-quote' : undefined} accessibilityRole="button"
      accessibilityHint={photo ? 'Open original photo' : 'Go to original message'}
      onPress={open} style={({ pressed }) => [style, !photo && pressed && base.pressed]}>
      <Quote item={item} name={name} outgoing={outgoing} thumbnail={thumbnail} />
    </Pressable>
  );
}

export function ReplyBar({ ref, item, name, cancel, thumbnail, openPhoto }: {
  thumbnail: Ref<Thumbnail>;
  openPhoto?: () => void;
  ref: Ref<React.ComponentRef<typeof View>>; item: Message; name: string; cancel: () => void;
}) {
  const { color, s } = useStyles();
  const quote = <Quote item={item} name={name} thumbnail={thumbnail} />;
  return (
    <View ref={ref} collapsable={false} style={s.reply}>
      <ControlSurface radius={20} fallback={color.panel} />
      {openPhoto ? <Pressable testID="composer-photo-quote" accessibilityRole="button"
        accessibilityLabel={`Open ${photoReplyLabel(item)} from ${name}`} onPress={openPhoto}
        style={s.preview} hitSlop={4}>{quote}</Pressable>
        : <View style={s.preview}>{quote}</View>}
      <IconButton label="Cancel reply" name="xmark" onPress={cancel} />
    </View>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  stretch: { alignSelf: 'stretch' },
  start: { alignSelf: 'flex-start' },
  end: { alignSelf: 'flex-end' },
  reveal: { overflow: 'hidden', justifyContent: 'flex-end' },
  clock: { justifyContent: 'center' },
  initialClock: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  reserve: { opacity: 0, minHeight: reactionPillHeight, marginEnd: 2 },
  footer: { paddingHorizontal: 10, paddingBottom: footerInset },
  details: { padding: 20, gap: 6 },
  timestamp: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  name: base.title,
  note: base.note,
  text: { ...base.copy, color: color.text, fontSize: 17, lineHeight: 23, marginVertical: 12 },
  reactor: { ...base.copy, color: color.text, paddingVertical: 4 },
  excerpt: { marginTop: 10, marginHorizontal: 13, marginBottom: 1 },
  floating: { borderRadius: 13, minHeight: 44, justifyContent: 'center', paddingHorizontal: 10, paddingVertical: 7 },
  quote: { borderLeftWidth: 3, paddingLeft: 8 },
  quoteText: { gap: 1, flexShrink: 1 },
  withPhoto: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  quotePhoto: { width: 36, height: 36, borderRadius: photoQuoteCorners.top, overflow: 'hidden', backgroundColor: color.panel,
    alignItems: 'center', justifyContent: 'center' },
  author: { fontWeight: '700', fontSize: 13 },
  reply: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 14, paddingLeft: 8, paddingVertical: 4,
    paddingRight: 4, gap: 10 },
  preview: { flex: 1, paddingLeft: 6 },
}));
