import { useFocusEffect, useIsPreview, useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { SymbolView, type SFSymbol } from '../../screens/symbols';
import { memo, type ReactNode, type Ref, type RefObject, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AppState, FlatList, Keyboard, PixelRatio, Platform, PlatformColor, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { showAlert } from '../../showAlert';
import { GestureDetector, useTapGesture } from 'react-native-gesture-handler';
import { KeyboardGestureArea, useGenericKeyboardHandler } from 'react-native-keyboard-controller';
import Animated, {
  cancelAnimation, Easing, FadeIn, ReduceMotion, scrollTo, type SharedValue, useAnimatedReaction, useAnimatedRef, useAnimatedStyle,
  useDerivedValue, useScrollOffset, useReducedMotion, useSharedValue, withDelay, withSpring, withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { useScreen } from '../../screens/Screen';
import { useProfileVisit } from '../../screens/useProfileVisit';

import { composerPadding, DuoJump, JumpButton } from '../../screens/JumpToLatest';
import { MessageActions, QuotedMessage, ReplyBar } from '../../screens/MessageActions';
import { useSelectionMotion, type SelectionMotion, RowCheck, SelectionDock, SelectionGrid, SelectionHeader } from '../../screens/SelectionControls';
import { useMessageSelection, type MessageSelection } from '../../useMessageSelection';
import { shareSelection } from '../../shareSelection';
import { ForwardSheet } from '../../screens/ForwardSheet';
import { sendHaptic, useDeferredSendHaptic } from '../../screens/haptics';
import type { ClosingSpace } from '../../deletionMotion';
import { ClosingGap, MessageDust, useDeletionEffects } from '../../screens/MessageDust';
import { BubbleTime, DockSpace, emojiFrame, EmojiGlyph, fitsTimePlate, FlyingMessage, type Insertion, mediaCorners, PhotoHandoff, SendSpace, timePlateWidth, useMessageGutter, useMessageStyles, useSendMotion, useTranscriptMotion } from '../../screens/MessageMotion';
import { emojiReplyLayout, largeEmoji } from '../../largeEmoji';
import { useBrowserOpen } from '../../links/browser';
import { useShowTimestamps } from '../../showTimestamps';
import { receiptOpacity } from '../../screens/glassFlight';
import { ChatsFrame, useDetailRail } from '../../screens/ChatList';
import { resumeSearchKeyboard, SearchDock, SearchPanel, useSearchJump, useVoiceHit } from '../../screens/ChatSearch';
import { useConversationSearch } from '../../useConversationSearch';
import { matchRange } from '../../useChatSearch';
import { foldSearch } from '../../searchIndex';
import type { CallRecord } from '../../calling';
import { callTimeline } from '../../callTimeline';
import { CallEvents } from '../../screens/CallEvents';
import { CallCover } from '../../screens/CallMenu';
import { ConversationHeader, conversationHeaderInset, useChatHeaderMargins } from '../../screens/ConversationHeader';
import { BotApplication } from '../../screens/BotApplication';
import { BotCards, BotPage, BotTabs, useBotDestination, useBotExposure } from '../../screens/BotConversation';
import { BotKeyboard, useBotKeyboard } from '../../screens/BotKeyboard';
import { applicationMode, archiveCard, botTimeline } from '../../botPlacement';
import { useMobileBotKit } from '../../screens/BotTools';
import type { BotConversation } from '../../botUi';
import { headerTravel, nextHeaderLift } from '../../headerMotion';
import { useChat, useReactionReceipts, VoicePreviewsEnabled } from '../../chatContext';
import { groupAuthor, groupRun, showGroupAuthor } from '../../groups';
import { botDelivery, botSendError, botStatus, botVoiceNotice, canSendBotPhoto, canSendBotVoice } from '../../bots';
import { useGroupAppVisit } from '../../useGroupApp';
import { BotInfo, GroupAppNotice, GroupTab } from '../../screens/Bots';
import { GroupGeometry, GroupPortrait, PortraitLimit, portraitSize } from '../../screens/GroupPortrait';
import { DateCell, DateGeometry, DaySeparator, FloatingDate, useTranscriptDates } from '../../screens/TranscriptDates';
import { galleryKey, inConversation, isReplyablePhoto } from '../../mediaGallery';
import { albumCaption, albumKey, unreadRows, isAlbumPhoto, photoReplyLabel, type AlbumRow } from '../../albums';
import { PhotoStack, stackSize, stackWidth, useStackMotion, type Stack } from '../../screens/PhotoStack';
import { useArrivalDivider } from '../../useArrivalDivider';
import { useConversationHistory } from '../../useConversationHistory';
import { maxColumn, pageInset, railGutter, sendHitSlop, transcriptLayout } from '../../conversationLayout';
import { useComposerTyping } from '../../useComposerTyping';
import { useDraftWriter } from '../../useDraftWriter';
import { sentInput } from '../../sentInput';
import { PhotoPresentation, photoQuoteCorners, photoSize } from '../../MessagePhoto';
import { ClipVisibility, shortVideo, TranscriptMedia } from '../../screens/MessageClip';
import { MentionPicker, MentionProfile } from '../../screens/MentionPicker';
import { EmojiStrip } from '../../screens/EmojiStrip';
import { emojiMenu, insertEmoji } from '../../emojiCompletion';
import { emoticonEdit, emoticonSend, type EmoticonUndo } from '../../emoticons';
import { editMentions, gifCompletion, insertMention, maxMentions, mentionMember, mentionMenu, mentionParts, trimMentions,
  type MentionChoice, type MentionSelection } from '../../mentions';
import { InlineGifPanel } from '../../screens/InlineGifPanel';
import { gifQuery, useInlineGif, type GifItem } from '../../inlineGif';
import { TypingIndicator, typingBubbleHeight } from '../../TypingBubble';
import { useComposerPreview } from '../../links/useComposerPreview';
import { ComposerLinkPreview, ResolvingLink } from '../../screens/ComposerLinkPreview';
import { useTextPaste } from '../../screens/useImagePaste';
import { usePhotoDraft } from '../../screens/PhotoDraft';
import { discardDraftExports, prepareDraftSend, prepareOriginalFile } from '../../mobileMediaExport';
import { discardOriginal } from '../../mobileLargeFiles';
import { LiveLocationBanner, LocationCard, LocationSheet } from '../../screens/LocationSharing';
import { canShareLocation, locationLabel, messageLocation } from '../../location';
import { messagePreview } from '../../chatPreview';
import { PhotoStrip } from '../../screens/PhotoStrip';
import { CallAudio } from '../../screens/CallAudio';
import { useVoiceTranscriptChoice } from '../../voiceTranscriptSettings';
import { VoiceRecordIcon } from '../../VoiceRecordIcon';
import { RecordingBar } from '../../screens/VoiceMessage';
import { AttachmentRow, DraftAttachment } from '../../screens/AttachmentRow';
import { useAttachmentDraft } from '../../screens/useAttachmentDraft';
import { CodeClipboard, MessageText, useMessageContent } from '../../links/MessageText';
import { linkCaption, linkCard } from '../../links/linkCard';
import { contactTyping, mediaLabel, type ChatAttachment, type ChatImage, type ComposerDraft, type Mention, type Person, type Message, type MessageRef } from '../../model';
import { pendingUpload, UploadBadge } from '../../TransferProgress';
import { readReceiptTime, receiptFor } from '../../receipt';
import { receiptPrefix, receiptRow } from '../../receiptRow';
import { collectVisible, readWindow, unreadOffset } from '../../readWindow';
import { actionSize, themedStyles } from '../../screens/theme';
import { Avatar, ControlSurface, IconButton, timeLabel, noScrollIndicators, SendingClock, useLiquidGlass } from '../../screens/ui';

const visibility = { viewAreaCoveragePercentThreshold: 0 };

// Fabric prepares a scroll anchor with the previous props and applies it
// with the next ones. Switching anchoring off and on can reuse a row's old
// frame after several arrivals. At the live edge track the stationary header
// instead. While reading back, FlatList skips it and tracks an actual bubble.
const liveAnchor = { minIndexForVisible: 0 };
function renderIOSScroll(props: React.ComponentProps<typeof ScrollView>) {
  return <ScrollView {...props} maintainVisibleContentPosition={props.maintainVisibleContentPosition ?? liveAnchor} />;
}

const messageKey = ({ sender, id }: MessageRef) => sender + ':' + id;
type HostView = React.ComponentRef<typeof View>;
type RailSide = 'left' | 'right';
const jumpInset = pageInset + 8;
const android = Platform.OS === 'android';
// UIKit handles interactive dismissal in the scroll view. Android exposes
// interactive IME insets from API 30 onward.
const interactiveIME = Platform.OS === 'android' && Platform.Version >= 30;
const TranscriptSurface = interactiveIME ? KeyboardGestureArea : View;
// On iOS share 6pt of the editor's inner padding with the 44pt tap target.
// Android centers a circular action in its full 48dp slot.
const actionOverlap = android ? 0 : 6;
const capsuleSpace = actionSize - actionOverlap;
// Make use of the gap beside the Duo rail without putting controls under it.
const borrowed = pageInset - railGutter;
const photoButtonSpace = actionSize + 8;
const rowMargin = 2;
const receiptMinHeight = 15;
const receiptMargin = 2;
const authorGutter = portraitSize + 6;
// A fractional-pixel insertion can round different rows in opposite directions
// even as native scroll anchoring preserves the visible position.
const typingRowHeight = PixelRatio.roundToNearestPixel(typingBubbleHeight + 2 * rowMargin);
const systemPlaceholder = Platform.OS === 'ios' ? PlatformColor('placeholderText') : undefined;

type BubbleActions = {
  mode: SelectionMotion;
  selection?: MessageSelection;
  onSelect?: (item: Message) => void;
  onSelectAlbum?: (items: readonly Message[]) => void;
  onAuthor: (id: string) => void;
  onLocation: (ref: MessageRef) => void;
  onMention: (id: string) => void;
  onReply?: (item: Message) => void;
  onEdit?: (item: Message) => void;
  onForward?: (messages: readonly Message[]) => void;
};

// Paint inside the bubble, including the asymmetric tail. The row also
// contains the timestamp gutter and space for the Duo rail.
function ReplyHighlight({ outgoing, finish }: { outgoing: boolean; finish: () => void }) {
  const { s } = useStyles();
  const { s: message } = useMessageStyles();
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    opacity.set(1);
    // Keep the cue visible with Reduce Motion, skipping just the fade.
    opacity.set(withDelay(700, withTiming(0, {
      duration: reduced ? 0 : 300, easing: Easing.inOut(Easing.ease),
    }, done => {
      if (done) scheduleOnRN(finish);
    }), ReduceMotion.Never));
    return () => cancelAnimation(opacity);
  }, [finish, opacity, reduced]);
  const fade = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View testID="message-highlight" pointerEvents="none" accessible={false} importantForAccessibility="no"
    style={[outgoing ? message.mine : message.theirs, s.highlight, fade]} />;
}

function TranscriptAttachment({ item, outgoing, timestamps, searchTerm }: {
  searchTerm?: string;
  item: Message; outgoing: boolean; timestamps: ReturnType<typeof useTranscriptMotion>['pan'];
}) {
  const visible = useContext(ClipVisibility).has(albumKey(item));
  return <AttachmentRow timestamps={timestamps} searchTerm={searchTerm} message={item} outgoing={outgoing} visible={visible} loadAttachment={useChat().loadAttachment} />;
}

// Hide the pills together with their thumbnail during a gallery transition.
function MediaReactions({ item, children }: { item: Message; children: ReactNode }) {
  const viewer = useContext(PhotoPresentation);
  return viewer?.active === galleryKey(item) ? null : children;
}

// Crossing the jump-button threshold or changing which clips are playing
// shouldn't rebuild every mounted bubble (including its image and gestures).
type BubbleProps = BubbleActions & {
  botCard?: ReactNode;
  locationSender?: Person;
  locationPreview?: 'visible' | 'held';
  searchNeedle?: string;
  browsing?: boolean;
  gap?: ClosingSpace[];
  accountId: string; sequence?: Message[]; groupIndex: number;
  availableWidth: number; outgoingInset: number;
  item: AlbumRow; outgoing: boolean; date?: number; retry?: (id: string) => void; contact?: Person;
  rail?: RailSide;
  measure: (id: string, view: HostView | null) => void;
  original?: Message; jump: (item: MessageRef) => void; landing?: Ref<HostView>; onHighlightEnd?: () => void;
  unreadStart?: boolean; unreadLanding?: Ref<HostView>;
  motion: ReturnType<typeof useTranscriptMotion>; target?: Ref<HostView>; receipt?: Ref<HostView>;
  opening?: Insertion; previous?: Insertion;
};

const AlbumBubble = memo(function AlbumBubble({ photos, timestamps, destination, ...props }: BubbleProps & {
  photos: readonly Message[]; timestamps: Stack['timestamps']; destination?: string;
}) {
  const active = useContext(PhotoPresentation)?.active;
  // Track identity, not an ordinal. Deleting a sibling or acknowledging a
  // draft must not silently change which message a long press acts on.
  const target = photos.find(photo => active ? galleryKey(photo) === active : messageKey(photo) === destination);
  const requested = target && galleryKey(target);
  const [selection, setSelection] = useState(() => ({ requested, key: requested ?? galleryKey(photos[0]) }));
  if (selection.requested !== requested) setSelection({ requested, key: requested ?? selection.key });
  const index = Math.max(0, photos.findIndex(photo => galleryKey(photo) === selection.key));
  const select = (i: number) => { if (photos[i]) setSelection({ requested, key: galleryKey(photos[i]) }); };
  const motion = useStackMotion(index);
  return <Bubble {...props} stack={{ photos, index, select, timestamps, motion }} />;
});

// Limit the tap target to plain text. Photos, links, quoted messages and
// reaction pills retain their single-tap actions without a recognition delay.
function QuickReaction({ react, children }: { react: () => void; children: React.ReactElement }) {
  const tap = useTapGesture({
    numberOfTaps: 2, maxDistance: 10, maxDelay: 250,
    onActivate: () => {
      'worklet';
      scheduleOnRN(react);
    },
  });
  return <GestureDetector gesture={tap}>{children}</GestureDetector>;
}

const Bubble = memo(function Bubble({ item: row, botCard, searchNeedle, browsing, stack, gap, accountId, sequence, groupIndex, outgoing, rail, date, retry, motion, target, opening, measure, receipt, previous, contact, original, jump, landing, onHighlightEnd, unreadStart, unreadLanding, onAuthor, onLocation, locationSender, locationPreview, onMention, onReply, onEdit, onForward, selection, mode, onSelect, onSelectAlbum, availableWidth, outgoingInset }: BubbleProps & { stack?: Stack }) {
  const { base, color, s } = useStyles();
  const { s: message } = useMessageStyles();
  const item = stack?.photos[stack.index] ?? row;
  const pending = pendingUpload(row);
  const cover = stack?.photos[0] ?? item;
  const rowKey = albumKey(cover);
  const incoming = useCallback((view: HostView | null) => measure(rowKey, view), [rowKey, measure]);
  const run = contact && sequence && groupRun(contact, sequence, groupIndex, accountId);
  const groupCell = useContext(GroupGeometry);
  // A shared caption belongs to the message carrying it, even when that
  // photo isn't on top or it is the last remaining member of the album.
  const caption = albumCaption(item, stack?.photos);
  const point = messageLocation(item);
  const split = !!caption.body && isAlbumPhoto(item);
  // A paste can finish during the flight. Keep its measured contents until
  // touchdown, then let the actual row expand or collapse around the result.
  const display = opening?.flight?.preview && !item.linkPreviewRemoved && !item.editedAt
    ? opening.flight.message : caption;
  const content = useMessageContent(display);
  const [resolving] = useState(() => display.previewPending && { after: !!linkCaption(content)?.after });
  const emoji = largeEmoji(item);
  const card = linkCard(content);
  const match = searchNeedle && !card?.standalone ? matchRange(content.text, searchNeedle) : undefined;
  const textStyle = [message.type, outgoing && message.sentText];
  const failed = item.status === 'failed' ? item : stack?.photos.find(photo => photo.status === 'failed');
  const failure = retry && !(contact && botSendError(contact)) && failed?.submissionId;
  const time = timeLabel(item.createdAt);
  const delivery = outgoing && (!contact?.saved || item.status === 'queued' || item.status === 'failed')
    ? (contact && botDelivery(contact, item)) ?? receiptFor(item).label : '';
  const author = cover.replyTo && cover.replyTo.sender !== accountId && contact
    ? groupAuthor(contact, cover.replyTo.sender, original?.botAuthorName).name : 'You';
  // Borrow the timestamp gutter so entering selection doesn't rewrap text.
  const shift = outgoing ? motion.sent : !run && mode.incoming;
  // Keep the saved clock's tap target inside the moving bubble's bounds.
  const insets = contact?.saved ? { paddingLeft: outgoingInset }
    : outgoing ? { marginLeft: outgoingInset } : { marginRight: motion.gutter };
  const grid = selection && stack;
  const bubbleWidth = Math.max(1, availableWidth - 2 * pageInset -
    (outgoing ? outgoingInset : motion.gutter + (run ? authorGutter : 0)));
  const photoWidth = item.image && !rail ? Math.min(420, bubbleWidth) : bubbleWidth;
  const pair = emoji && cover.replyTo ? emojiReplyLayout(photoWidth, emojiFrame) : undefined;
  const onJump = original ? () => jump(original) : undefined;
  const openQuote = useRef<() => void>(null);
  const quotedPhoto = original && isReplyablePhoto(original) ? photoReplyLabel(original) : undefined;
  const attribution = item.forwardedFrom && `Forwarded from ${item.forwardedFrom}`;
  const showAuthor = showGroupAuthor(run, cover, { map: !!point, emoji: !!emoji });
  const joinTop = !!(showAuthor || cover.replyTo || attribution);
  const joinBottom = !!caption.body;
  const fillsBubble = joinTop || joinBottom;
  const media = cover.image && (stack ? stackSize(cover.image, stackWidth(photoWidth)) : photoSize(cover.image, photoWidth, fillsBubble));
  const corners = mediaCorners(outgoing, joinTop, joinBottom, item.image?.kind);
  const bare = media && !caption.body ? media : undefined;
  const mediaTime = motion.showTimestamps && bare && fitsTimePlate(bare);
  const noteTime = motion.showTimestamps && (!!emoji || (!!bare && !mediaTime));
  const saving = contact?.saved && item.status === 'queued' && !pending;
  const expired = contact?.bot && item.status === 'failed' && !item.submissionId;
  const statusLabel = receipt || expired ? delivery : '';
  const readTime = statusLabel && !contact?.bot ? readReceiptTime(item) : '';
  const showEdited = !!item.editedAt && !point?.expiresAt;
  const prefix = receiptPrefix(showEdited, statusLabel, readTime, noteTime ? time : undefined);
  const overlay = bare && { ...bare, width: bare.width - (mediaTime ? timePlateWidth : shortVideo(item, bare) ? 38 : 0) };
  const actions = { contact, outgoing, delivery, onSelect, onSelectAlbum, onForward, onReply, onEdit,
    timestamp: motion.showTimestamps && !bare && !emoji && !point ? { time, ref: opening?.footer } : undefined,
    album: stack?.photos, reactionWidth: media && stack ? media.width : photoWidth,
    parts: content.parts, codes: content.codes, links: content.links, previewHref: content.card?.link.href };
  const sender = run && run.author.name + (run.author.bot ? ', bot' : '');
  // VoiceOver and TalkBack group the whole bubble into one accessible element.
  const bodyLabel = card?.place ? (card.standalone ? card.label : content.text + ', ' + card.label) : content.text;
  const label = [sender, attribution, mediaLabel(item.image, item.attachment), point ? locationLabel(point) : bodyLabel, showEdited && 'Edited', time, readTime ? `${delivery} ${readTime}` : delivery,
    original && `In reply to ${author}, ${quotedPhoto ?? messagePreview(original)}`].filter(Boolean).join(', ');
  const divider = unreadStart && <View ref={unreadLanding} collapsable={false} style={s.unreadStart}>
    <View style={s.unreadLine} />
    <Text accessibilityRole="header" style={s.unreadLabel}>Unread messages</Text>
    <View style={s.unreadLine} />
  </View>;
  if (botCard && !selection && !browsing) return <BubbleFrame opening={opening} previous={previous}>
    {date !== undefined && <DaySeparator stamp={date} />}
    {divider}
    <View ref={incoming} collapsable={false}>
      <MessageActions {...actions} region="result" item={item} selecting={false} label={label}>
        {reactions => <View ref={landing} collapsable={false}>
          {botCard}{reactions()}
          {onHighlightEnd && <ReplyHighlight outgoing={false} finish={onHighlightEnd} />}
        </View>}
      </MessageActions>
    </View>
    {gap?.map(space => <ClosingGap key={space.key} height={space.height} />)}
  </BubbleFrame>;
  if (item.botNotice) {
    const member = contact?.group?.members.find(p => p.id === item.botNoticeId && !!p.bot);
    // Keep the date and notice in one child of the inverted list cell.
    return <View>
      {date !== undefined && <DaySeparator stamp={date} />}
      {divider}
      <Pressable ref={incoming} disabled={!!selection || browsing} accessibilityRole="button"
        accessibilityHint="Bot access details" style={({ pressed }) => [s.botNotice, pressed && base.pressed]}
        onPress={() => member ? onAuthor(member.id) : showAlert('Bot access',
          'This bot could see new mentions, replies and reactions to its posts. It’s no longer a member.')}>
        <Text style={s.hint}>{item.body}</Text>
      </Pressable>
      {!selection && !browsing && member && contact && <GroupAppNotice group={contact.id} id={member.id} row={item} />}
    </View>;
  }
  return (
    <BubbleFrame opening={opening} previous={previous}>
      {date !== undefined && <DaySeparator stamp={date} />}
      {divider}
      <View style={[s.row, !!run && s.groupRow]} onLayout={run ? groupCell?.onBubbleLayout : undefined}>
        {mode.marks && <RowCheck selection={selection} motion={mode} row={item} album={stack?.photos} label={label} />}
        {/* Only the saved bubble hugs its content. The selection target spans the transcript. */}
        <Animated.View pointerEvents={grid ? 'box-none' : selection ? 'none' : 'auto'} style={[contact?.saved && s.alignEnd, insets, shift]}
          accessibilityElementsHidden={!!selection && !grid} importantForAccessibility={selection && !grid ? 'no-hide-descendants' : 'auto'}>
          {saving && !target && !mode.marks && <View style={[s.saving, { left: outgoingInset - 44 }]}>
            <SendingClock receipt compact />
          </View>}
          <MessageActions {...actions} item={item} selecting={!!selection} label={label}
            onJump={quotedPhoto ? () => openQuote.current?.() : onJump} jumpLabel={quotedPhoto && `Open ${quotedPhoto}`}
            region={split || stack ? 'photo' : undefined} overlay={split ? media : overlay}>
            {(reactions, wrapPhoto, quickReact) => {
              const photo = stack && media ? <PhotoStack stack={stack} corners={corners} size={media} reactions={reactions} /> :
                item.image && <TranscriptMedia message={item} corners={corners} width={photoWidth} fillWidth={fillsBubble}
                  joinTop={joinTop} joinBottom={joinBottom} />;
              const text = !!caption.body && <View pointerEvents={grid ? 'none' : 'auto'}
                style={[message.bubble, (showAuthor || !!attribution) && !item.image && !item.attachment && !item.replyTo && s.groupBody]}>
                <MessageText content={content} onMention={onMention} colors={color} style={textStyle} moving={!!target} match={match}
                  wrapText={opening?.caption && (text => <View ref={opening.caption} collapsable={false}>{text}</View>)}
                  mapPin={content.card?.map && <SymbolView name="mappin.and.ellipse" size={14} tintColor={color.primaryHover} />}
                  outgoing={outgoing} flushArtwork={!joinTop && !item.image && !item.attachment && !stack} />
              </View>;
              const body = emoji ? <EmojiGlyph emoji={emoji} highlighted={!!match} /> :
                point ? <LocationCard point={point} sender={locationSender} preview={locationPreview} outgoing={outgoing} width={photoWidth} joinTop={joinTop}
                time={motion.showTimestamps ? time : undefined} onOpen={() => onLocation({ id: item.id, sender: item.sender })} />
                : resolving ? <ResolvingLink pending={!!display.previewPending} captionAfter={resolving.after}>{text}</ResolvingLink> : text;
              const contents = <>
                {cover.replyTo && <View ref={opening?.quote} collapsable={!opening?.quote} pointerEvents={grid ? 'none' : 'auto'}
                  style={pair ? { width: pair.width } : item.image && s.photoQuote}>
                  <QuotedMessage ref={openQuote} item={original} name={author} outgoing={outgoing} jump={onJump} floating={!!pair} />
                </View>}
                <View ref={target ?? (outgoing ? undefined : incoming)} collapsable={false} pointerEvents={grid ? 'box-none' : 'auto'}
                  style={pair ? { width: emojiFrame } : !!emoji && outgoing && s.alignEnd}>
                  {item.attachment && <TranscriptAttachment timestamps={motion.pan} item={item} outgoing={outgoing} searchTerm={searchNeedle} />}
                  {/* The grid sits above the native menu. Replacing the menu
                      with a plain view would remount and blank every image. */}
                  {stack && media && wrapPhoto ? <View style={media} pointerEvents={grid ? 'box-none' : 'auto'}>
                    <Animated.View pointerEvents={grid ? 'none' : 'auto'} accessibilityElementsHidden={!!grid}
                      importantForAccessibility={grid ? 'no-hide-descendants' : 'auto'} style={mode.restore}>
                      {wrapPhoto(<View collapsable={false}>{photo}</View>)}
                      {mediaTime && <MediaReactions item={item}><BubbleTime time={time} outgoing={outgoing} media /></MediaReactions>}
                    </Animated.View>
                    {mode.marks && <SelectionGrid photos={stack.photos} size={media} corners={corners} selection={selection} motion={mode} />}
                  </View> : wrapPhoto ? wrapPhoto(<View collapsable={false}>
                    {photo}
                    <MediaReactions item={item}>{reactions()}</MediaReactions>
                  </View>) : photo}
                  {!grid && pending && media && <MediaReactions item={item}>
                    <UploadBadge row={row} size={media} />
                  </MediaReactions>}
                  {split ? <MessageActions {...actions} item={caption} region="caption" label={bodyLabel} selecting={!!selection}
                    onSelect={onSelect && (() => onSelect(item))}>
                    {footer => stack ? <View collapsable={false}>
                      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 15, backgroundColor: color.background }} />
                      <Animated.View style={[outgoing ? message.mine : message.theirs, stack.motion.caption]}>
                        {body}
                        {footer()}
                      </Animated.View>
                    </View> : <View collapsable={false} style={[outgoing ? message.mine : message.theirs, s.albumCaption]}>
                      {body}
                      {footer()}
                    </View>}
                  </MessageActions> : body && quickReact && !point ? <QuickReaction react={quickReact}>{body}</QuickReaction> : body}
                </View>
              </>;
              const bubble = <View ref={landing} collapsable={false} pointerEvents={grid ? 'box-none' : 'auto'} style={[!emoji && (outgoing ? message.mine : message.theirs), !!item.image && !stack && s.media,
                media && { width: media.width }, !!media && !fillsBubble && s.bareMedia, !!target && s.hidden]}>
                {showAuthor && run && <Text style={[s.author, { color: color[run.colorKey] }, !!item.image && !cover.replyTo && !attribution && s.photoAuthor]}
                  numberOfLines={1} accessibilityLabel={sender}>{run.author.name}</Text>}
                {!!attribution && <Text style={[s.author, { color: outgoing ? color.outgoingNote : color.primary },
                  showAuthor && s.afterAuthor, !!item.image && s.photoAuthor]} numberOfLines={2}>{attribution}</Text>}
                {pair ? <View style={{
                  flexDirection: pair.side ? outgoing ? 'row' : 'row-reverse' : 'column',
                  alignSelf: outgoing ? 'flex-end' : 'flex-start',
                  alignItems: !pair.side && outgoing ? 'flex-end' : 'flex-start',
                  gap: pair.gap,
                }}>{contents}</View> : contents}
                {!split && (overlay ? !stack && <MediaReactions item={item}>
                  {reactions()}
                  {mediaTime && <BubbleTime time={time} outgoing={outgoing} media />}
                </MediaReactions> : reactions())}
                {searchNeedle !== undefined && !match && <View pointerEvents="none" style={[outgoing ? message.mine : message.theirs, s.mediaMatch]} />}
                {onHighlightEnd && <ReplyHighlight outgoing={outgoing} finish={onHighlightEnd} />}
              </View>;
              // Android's native menu can lay its direct child out at x=0
              // when the single cover becomes an album. Center inside that
              // child so the front card keeps its inset on every page.
              return stack ? <View collapsable={false} pointerEvents={grid ? 'box-none' : 'auto'} style={{ width: photoWidth, alignItems: 'center', paddingVertical: 3 }}>
                {bubble}
              </View> : bubble;
            }}
          </MessageActions>
        </Animated.View>
        {!motion.showTimestamps && <Animated.Text accessible={false} importantForAccessibility="no" pointerEvents="none"
          numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.45}
          style={[s.clock, { width: motion.gutter - 6 }, rail === 'right' && { right: -borrowed }, motion.clock]}>{time}</Animated.Text>}
      </View>
      {(receipt || expired || showEdited || noteTime) && !failure && <Animated.View ref={showEdited || noteTime ? undefined : receipt} style={shift}>
        <ReceiptLine opening={opening}
          style={[s.receipt, !outgoing && s.incomingNote, !!run && s.groupRow]}>
          {!contact?.saved && (pending || item.status === 'queued') ? <>
            {noteTime && <Text style={s.receiptText}>{time}</Text>}
            {!pending && <SendingClock receipt />}
          </> : <Text style={s.receiptText}>{prefix}{readTime ? <>
            <Text style={s.readLabel}>{statusLabel}</Text>
            <Text style={s.readTime}> {readTime}</Text>
          </> : statusLabel}</Text>}
        </ReceiptLine>
      </Animated.View>}
      {failure && retry && failed && (
        <Animated.View style={motion.sent}>
          <Pressable accessibilityRole="button" accessibilityLabel="Retry sending message"
            style={s.retry} onPress={() => retry(failure)}>
            <SymbolView name="arrow.clockwise" tintColor={color.error} size={15} />
            <Text style={[base.copy, { color: color.error }]}>{noteTime && time + ' · '}{receiptFor(failed).label} · Retry</Text>
          </Pressable>
        </Animated.View>
      )}
      {gap?.map(space => <ClosingGap key={space.key} height={space.height} />)}
      {run && groupCell && <Animated.View pointerEvents={mode.marks || browsing ? 'none' : 'box-none'} style={[StyleSheet.absoluteFill, mode.restore]}>
        <GroupPortrait cell={groupCell} run={run} open={mode.marks || browsing ? undefined : onAuthor} />
      </Animated.View>}
    </BubbleFrame>
  );
});

function ReceiptLine({ opening, style, children }: {
  opening?: Insertion; style: React.ComponentProps<typeof View>['style']; children: ReactNode;
}) {
  const elapsed = opening?.flight?.from.glass && opening.layout.elapsed;
  const fade = useAnimatedStyle(() => ({ opacity: elapsed ? receiptOpacity(elapsed.value) : 1 }));
  return <Animated.View entering={!elapsed && opening?.target ? FadeIn.delay(165).duration(155) : undefined}
    style={[style, elapsed && fade]}>{children}</Animated.View>;
}

function BubbleFrame({ opening, previous, children }: Pick<BubbleProps, 'opening' | 'previous'> & { children: ReactNode }) {
  const { s } = useStyles();
  return (
    <View style={opening && s.clipRow}>
      <View ref={opening?.row} collapsable={!opening} pointerEvents={opening ? 'none' : 'auto'} style={opening && s.measuring}>
        {children}
      </View>
      {(opening || !!previous?.layout.receipt) && <SendSpace key={opening?.key ?? previous?.key}
        layout={opening?.layout} previous={previous?.layout} />}
    </View>
  );
}

// The list fills the screen behind the controls. FlatList's visibility callback
// alone would mark a bubble read even when it's entirely behind the composer.
function useReadWindow(thread: AlbumRow[], header: RefObject<HostView | null>, bottom: number,
  peer: string, pendingReadIds: ReturnType<typeof useConversationHistory>['pendingReadIds'], onRead?: (ids: string[]) => void) {
  const viewport = useRef<HostView>(null);
  const bubbles = useRef(new Map<string, HostView>());
  const candidates = useRef<string[]>([]);
  const reads = useRef<ReturnType<typeof readWindow> | undefined>(undefined);
  const members = useRef(new Map<string, string[]>());
  useLayoutEffect(() => {
    if (!onRead) return;
    members.current = unreadRows(thread, peer, pendingReadIds);
    if (members.current.size) reads.current?.schedule();
  }, [thread, peer, pendingReadIds, onRead]);
  useLayoutEffect(() => {
    if (!onRead) return;
    const tracker = readWindow((exposed, settled) => {
      if (AppState.currentState !== 'active' || !members.current.size ||
          (!settled && candidates.current.every(id => !members.current.get(id)?.some(member => !exposed.has(member))))) return;
      const bounds = viewport.current?.getBoundingClientRect();
      if (!bounds) return;
      const top = Math.max(bounds.top, header.current?.getBoundingClientRect().bottom ?? bounds.top);
      const end = bounds.bottom - bottom;
      collectVisible(exposed, settled ? bubbles.current.keys() : candidates.current, members.current, bubbles.current, top, end);
    }, ids => {
      onRead(ids);
      const seen = new Set(ids);
      for (const [key, tokens] of members.current) {
        const remaining = tokens.filter(id => !seen.has(id));
        if (remaining.length) members.current.set(key, remaining);
        else members.current.delete(key);
      }
    });
    reads.current = tracker;
    if (members.current.size) tracker.schedule();
    return () => {
      reads.current = undefined;
      tracker.dispose();
    };
  }, [header, bottom, onRead]);
  const check = useCallback(() => { if (members.current.size) reads.current?.schedule(); }, []);
  const scroll = useCallback(() => { if (members.current.size) reads.current?.scroll(); }, []);
  const skipJump = useCallback(() => reads.current?.jump(), []);
  const measure = useCallback((id: string, view: HostView | null) => {
    if (view) {
      bubbles.current.set(id, view);
      if (members.current.has(id)) check();
    }
    else bubbles.current.delete(id);
  }, [check]);
  function visible(ids: string[]) {
    candidates.current = ids;
    check();
  }
  return { viewport, check, scroll, skipJump, measure, visible };
}

// A new message replaces the spacer in the same layout pass. Updating its
// height after that commit would reserve room for both for one frame.
function TypingSpace({ active, immediate }: { active: boolean; immediate: boolean }) {
  const height = active ? typingRowHeight : 0;
  const space = useSharedValue(height);
  useLayoutEffect(() => {
    space.set(immediate ? height : withTiming(height, { duration: 275, easing: Easing.inOut(Easing.quad) }));
  }, [height, immediate, space]);
  const style = useAnimatedStyle(() => ({ height: space.value }));
  return <Animated.View style={style} />;
}

type JumpAction = { onPress: () => void; hasNewer: boolean };

// Crossing the button threshold should never reconcile the message list or
// its composer. Only the control needs to know when to appear.
function LatestControl({ offset, bottom, railRight, enabled, hasNewer, onPress, unread }: JumpAction & {
  offset: SharedValue<number>; bottom: number; railRight?: number; enabled: boolean; unread?: number;
}) {
  const { s } = useStyles();
  const [away, setAway] = useState(false);
  useAnimatedReaction(
    () => offset.value > 80,
    (next, previous) => { if (next !== previous) scheduleOnRN(setAway, next); },
  );
  const show = enabled && (hasNewer || away);
  const reduceMotion = useReducedMotion();
  const jumpStyle = useAnimatedStyle(() => ({
    opacity: withTiming(show ? 1 : 0, { duration: reduceMotion ? 0 : 155 }),
    transform: [{ scale: withTiming(show ? 1 : 0.85, { duration: reduceMotion ? 0 : 175 }) }],
  }));
  if (railRight !== undefined) return show
    ? <DuoJump onPress={onPress} unread={unread} fallback={{ bottom: bottom + 12, right: railRight }} />
    : null;
  return <Animated.View pointerEvents={show ? 'box-none' : 'none'} accessibilityElementsHidden={!show}
    importantForAccessibility={show ? 'auto' : 'no-hide-descendants'}
    style={[s.latest, { bottom: bottom + 12 }, jumpStyle]}>
    <JumpButton unread={unread} onPress={onPress} />
  </Animated.View>;
}

// Draft edits shouldn't rerender the message history.
const MessageHistory = memo(function MessageHistory({
  calls, split, bot, separateHeader,
  searching, matchKey, needle, typingMembers, onLocation, mapOpen, pendingReadIds, initialUnread, firstUnread, arrivingUnread, focused, syncing,
  ref, offset, headerMotion, rows: messages, active, animateDeletes, unread, account, contact, typing, insertions, receipt, retry, onRead, header, bottom, cancel, onAuthor, onMention, onReply, onEdit, onForward, selection, mode, onSelect, onSelectAlbum, rail, outgoingInset, showTimestamps,
  before: preceding, after: following, hasOlder, hasNewer, loadOlder, loadNewer, latest, resolve, jumpTo, setReadingBack, setRailJump,
}: BubbleActions & ReturnType<typeof useConversationHistory> & {
  calls?: CallRecord[];
  bot?: BotConversation;
  separateHeader: boolean;
  mapOpen: boolean;
  split: boolean;
  active: boolean;
  animateDeletes: boolean;
  focused: boolean;
  syncing: boolean;
  initialUnread?: MessageRef;
  arrivingUnread?: MessageRef;
  firstUnread?: (peer: string) => MessageRef | undefined;
  searching: boolean;
  matchKey?: string;
  needle?: string;
  showTimestamps: boolean;
  headerMotion: ReturnType<typeof useTranscriptList>['headerMotion'];
  setRailJump: (action?: JumpAction) => void;
  outgoingInset: number;
  rail?: RailSide;
  ref: ReturnType<typeof useTranscriptList>['list'];
  offset: SharedValue<number>;
  cancel: () => void;
  account: Person;
  contact?: Person;
  typing: boolean;
  typingMembers?: string[];
  insertions: Insertion[];
  receipt: Ref<HostView>;
  retry: (id: string) => void;
  bottom: number;
  header: RefObject<HostView | null>;
  unread?: number;
  onRead?: (ids: string[]) => void;
}) {
  const { base, color, s } = useStyles();
  const { vertical, chatBar, paddingTop } = useScreen();
  const accountId = account.id;
  const { pan, gutter, sent, clock } = useTranscriptMotion(showTimestamps || !!selection);
  const motion = useMemo(() => ({ pan, gutter, sent, clock, showTimestamps }), [pan, gutter, sent, clock, showTimestamps]);
  const thread = useMemo(() => messages.slice().reverse(), [messages]);
  const grouped = !!contact?.group;
  const dates = useTranscriptDates(thread, preceding?.createdAt, offset, headerMotion.progress, vertical, !!selection || searching, insertions, separateHeader);
  const portraitLimit = useDerivedValue(() => grouped ? offset.value + bottom + 8 : 0);
  // Include the adjacent rows across page boundaries so scrolling between
  // windows cannot turn the middle of an author's run into a new header.
  const sequence = useMemo(() => {
    if (!contact?.group) return;
    const rows = messages.slice();
    if (preceding) rows.unshift(preceding);
    if (following) rows.push(following);
    return rows;
  }, [contact?.group, messages, preceding, following]);
  const { peer, ticket, notificationVisit } = useLocalSearchParams<{ peer: string; ticket?: string; notificationVisit?: string }>();
  const events = useMemo(() => callTimeline(peer, calls, messages, { hasOlder, hasNewer }),
    [peer, calls, messages, hasOlder, hasNewer]);
  const callRows = (records?: CallRecord[]) => records?.length
    ? <CallEvents records={records} split={split} person={selection || searching ? undefined : contact} /> : null;
  const { target: hit, consume } = useSearchJump();
  const explicit = hit?.peer === peer && (!hit.ticket || hit.ticket === ticket);
  // Freeze the divider for this visit. Advancing it with every receipt
  // would move the next row while the reader is scrolling.
  const [frozenBoundary, setBoundary] = useState(() => initialUnread && messageKey(initialUnread));
  const [highlighted, highlight] = useState<{ key: string; instant: boolean; unread?: boolean } | undefined>(
    () => frozenBoundary ? { key: frozenBoundary, instant: true, unread: true } : undefined);
  const [landed, setLanded] = useState<typeof highlighted>();
  // null waits for a return to this chat. A new notification token also
  // opens a visit, even if the same route is already mounted.
  const [resumedVisit, setResumedVisit] = useState<string | null | undefined>(
    !initialUnread && (notificationVisit || syncing || unread || arrivingUnread) ? null : notificationVisit);
  const awaitingUnread = resumedVisit !== notificationVisit;
  const positioning = explicit || (!!highlighted && landed !== highlighted) || (awaitingUnread && !!arrivingUnread);
  const { viewport, check, scroll, skipJump, measure, visible } = useReadWindow(thread, header, bottom, peer, pendingReadIds,
    positioning ? undefined : onRead);
  const cards = useMemo(() => botTimeline(bot?.messages, messages, !!hasOlder, !!hasNewer),
    [bot?.messages, messages, hasOlder, hasNewer]);
  const exposure = useBotExposure(bot, active && !!onRead && !positioning, viewport, header, bottom);
  const botRows = (views?: BotConversation['messages']) => views?.length
    ? <BotCards views={views} scope={account.id + '/' + peer} bot={bot} disabled={!active || !!selection || searching}
        register={exposure.register} /> : null;
  const [visibleMedia, setVisibleMedia] = useState(() => new Set<string>());
  // Only anchor when browsing older messages. At the inverted list's origin
  // native offset correction would replay the insertion after the flight.
  // Start protecting the visible messages on the first drag, independently
  // of the larger distance needed to show the return button.
  const [pastOrigin, setPastOrigin] = useState(false);
  const readingBack = hasNewer || pastOrigin;
  const allowJump = !selection && !searching;
  const reduceMotion = useReducedMotion();
  const [availableWidth, setAvailableWidth] = useState(0);
  const { column, paddingHorizontal } = transcriptLayout(availableWidth, !!rail);
  // Measure before paint. A warm photo can decode on the very first mount,
  // so a guessed width would size both its bitmap and caption incorrectly.
  useLayoutEffect(() => {
    const width = viewport.current?.clientWidth;
    if (width) setAvailableWidth(width);
  }, [viewport]);
  // Saved Messages never has a delivery receipt. A temporary pending
  // clock must not contribute to the measured landing or row height.
  const latestOutgoing = contact?.saved ? undefined : receiptRow(messages, accountId, hasNewer);
  const deletion = useDeletionEffects(thread, animateDeletes && !reduceMotion, hasNewer, dates.starts, dates.context.registry.heights,
    latestOutgoing && albumKey(latestOutgoing), receiptMinHeight + 2 * receiptMargin);
  // Retire the old receipt's space at its own position. Any intervening
  // replies still need to travel the full distance of the insertion.
  const sending = insertions.some(item => item.flight);
  const receipts = useMemo(() => {
    const map = new Map<number, Insertion>();
    for (const item of insertions) {
      if (!item.layout.receipt) continue;
      const current = thread.findIndex(m => albumKey(m) === item.key);
      const previous = thread.findIndex((m, index) => index > current && m.sender === accountId);
      if (previous !== -1) map.set(previous, item);
    }
    return map;
  }, [accountId, insertions, thread]);
  const indices = useMemo(() => {
    const map = new Map<string, number>();
    thread.forEach((row, index) => {
      if (row.album) row.album.forEach(member => map.set(messageKey(member), index));
      else map.set(messageKey(row), index);
    });
    return map;
  }, [thread]);
  // Replacing one page with a disjoint page of equal length leaves FlatList's
  // previous first-cell key cached. Only reset it for that discontinuous jump.
  const [listOrigin, setListOrigin] = useState(0);
  const landing = useRef<HostView>(null);
  const dividerView = useRef<HostView>(null);
  const scrollY = useRef(0);
  const interrupted = explicit || searching || !!selection || sending || readingBack;
  // Draw the marker with the incoming row, including a sealed preview. A
  // display-only preview has no archive position and cannot authorize a read.
  const arrival = useArrivalDivider(!interrupted && !highlighted && (!focused || awaitingUnread),
    peer, messages, unread, firstUnread, arrivingUnread);
  const clear = !focused && !interrupted && !syncing && !unread && !highlighted && !arrivingUnread;
  const boundary = arrival ? messageKey(arrival) : clear ? undefined : frozenBoundary;
  if (boundary !== frozenBoundary) setBoundary(boundary);
  if (interrupted || highlighted) {
    if (awaitingUnread) setResumedVisit(notificationVisit);
  } else if (!focused && resumedVisit !== null) setResumedVisit(null);
  const visitDeadline = useRef(0);
  useLayoutEffect(() => {
    visitDeadline.current = notificationVisit ? Date.now() + 5000 : 0;
  }, [notificationVisit]);
  // The final newer page can put us at the live edge without a scroll event.
  useEffect(() => {
    if (!highlighted) setReadingBack(readingBack);
  }, [highlighted, readingBack, setReadingBack]);
  const destination = highlighted ? indices.get(highlighted.key) : undefined;
  if (highlighted && ((!active && !highlighted.unread) || destination === undefined)) highlight(undefined);
  const finishHighlight = useCallback(() => {
    highlight(current => current === highlighted ? undefined : current);
  }, [highlighted]);
  const jump = useRef<{ timer?: ReturnType<typeof setTimeout> }>({});
  const goToOriginal = useCallback((item: MessageRef, instant = false, unread = false) => {
    setResumedVisit(notificationVisit);
    if (!jumpTo(item)) return false;
    if (instant) headerMotion.reset();
    skipJump();
    const key = messageKey(item);
    if (!indices.has(key)) setListOrigin(n => n + 1);
    if (unread) setBoundary(key);
    highlight({ key, instant, unread });
    return true;
  }, [indices, jumpTo, skipJump, headerMotion, notificationVisit]);
  // A push can open a cold chat before the archive contains the message.
  // Give sync one chance to supply the boundary. Never chase new arrivals,
  // replace a search/reply jump or pull someone out of older history.
  useLayoutEffect(() => {
    if (!awaitingUnread) visitDeadline.current = 0;
  }, [awaitingUnread]);
  useLayoutEffect(() => {
    if (!awaitingUnread || interrupted || highlighted || !onRead || !availableWidth) return;
    const first = firstUnread?.(peer);
    if (!first) {
      if (syncing || unread || arrival || arrivingUnread) return;
      // A notification can precede sync. An already read alert must not
      // take over the next ordinary arrival in a focused chat.
      const settle = () => {
        setResumedVisit(notificationVisit);
        setBoundary(undefined);
      };
      const grace = visitDeadline.current - Date.now();
      if (boundary || grace <= 0) return settle();
      const timer = setTimeout(settle, grace);
      return () => clearTimeout(timer);
    }
    // At the live edge a short batch is already positioned. Preserve the
    // header, scroll offset and read tracking when the divider fits.
    if (boundary === messageKey(first)) {
      const marker = dividerView.current?.getBoundingClientRect();
      const bounds = viewport.current?.getBoundingClientRect();
      if (marker?.height && bounds?.height && marker.top >= (header.current?.getBoundingClientRect().bottom ?? bounds.top)
          && marker.bottom < bounds.bottom - bottom) {
        setResumedVisit(notificationVisit);
        return;
      }
    }
    skipJump();
    const frame = requestAnimationFrame(() => goToOriginal(first, true, true));
    return () => cancelAnimationFrame(frame);
  }, [awaitingUnread, interrupted, highlighted, onRead, availableWidth, unread, firstUnread, peer, goToOriginal, skipJump,
    syncing, notificationVisit, boundary, viewport, header, bottom, messages, arrival, arrivingUnread]);
  useLayoutEffect(() => {
    if (!active || !availableWidth || !hit || hit.peer !== peer || (hit.ticket && hit.ticket !== ticket)) return;
    if (hit.scoped && matchKey !== messageKey(hit.ref)) {
      consume(hit);
      return;
    }
    // Wait for the inverted list to commit its first cells. Suppress reads
    // from the tail before the selected page replaces it.
    skipJump();
    const frame = requestAnimationFrame(() => {
      consume(hit);
      if ((!contact || !goToOriginal(hit.ref, true)) && !hit.scoped) showAlert('Message unavailable', 'This message is no longer in the chat.');
    });
    return () => cancelAnimationFrame(frame);
  }, [active, availableWidth, hit, peer, ticket, consume, contact, goToOriginal, skipJump, matchKey]);
  const animateJump = !reduceMotion && !highlighted?.instant;
  // In an inverted list position 1 aligns the leading edge at the top.
  const viewPosition = highlighted?.unread ? 1 : 0.5;
  // Unread alignment follows the header. A changing composer height
  // must not restart the jump and its measurement deadline each frame.
  const landingInset = highlighted?.unread ? 0 : bottom;
  const resetToLatest = useCallback(() => {
    setResumedVisit(notificationVisit);
    skipJump();
    highlight(undefined);
    if (hasNewer) {
      scrollY.current = 0;
      setPastOrigin(false);
      latest();
    }
    ref.current?.scrollToOffset({ offset: 0, animated: !hasNewer && !reduceMotion });
  }, [skipJump, hasNewer, latest, ref, reduceMotion, notificationVisit]);
  // The rail is outside the clipped transcript and above the composer.
  useLayoutEffect(() => {
    setRailJump(rail && active && allowJump ? { onPress: resetToLatest, hasNewer } : undefined);
  }, [rail, active, allowJump, resetToLatest, hasNewer, setRailJump]);
  useLayoutEffect(() => {
    if (destination === undefined || !highlighted || landed === highlighted || !availableWidth || !active) return;
    const pending = jump.current;
    pending.timer = undefined;
    // Never blank a mounted transcript while waiting for scroll events.
    // A background arrival often fits at the live edge already. Position
    // from the real divider before paint and only estimate offscreen rows.
    const marker = highlighted.unread ? landing.current?.getBoundingClientRect() : undefined;
    const viewportBox = marker && viewport.current?.getBoundingClientRect();
    if (marker?.height && viewportBox?.height) {
      const offset = unreadOffset(scrollY.current, marker.top, header.current?.getBoundingClientRect().bottom ?? viewportBox.top);
      if (Math.abs(offset - scrollY.current) > 2) ref.current?.scrollToOffset({ offset, animated: false });
    } else {
      ref.current?.scrollToIndex({ index: destination, viewPosition, animated: animateJump });
    }

    // A virtualized cell can mount offscreen, before a retry has measured
    // the new page. A short in-view jump might never emit momentum-end.
    // Start the wash once the actual bubble has settled inside the viewport.
    let frame: number;
    let previous: number | undefined;
    let still = 0;
    let adjustments = 0;
    const start = Date.now();
    function checkLanding() {
      if (Date.now() - start > 2500) return finishHighlight();
      const bounds = viewport.current?.getBoundingClientRect();
      const box = landing.current?.getBoundingClientRect();
      if (!pending.timer && bounds?.height && box?.height) {
        const visible = box.bottom > bounds.top && box.top < bounds.bottom - landingInset;
        const y = box.top - bounds.top;
        still = previous !== undefined && Math.abs(previous - y) < 0.5 ? still + 1 : 0;
        previous = y;
        if (still >= 2 && (highlighted?.instant || visible)) {
          // Variable-height rows and keyboard dismissal can move a cell
          // after its estimated scroll. Correct the measured center once
          // the real bubble is present. At either edge the list clamps.
          const offset = highlighted?.unread
            ? unreadOffset(scrollY.current, box.top, header.current?.getBoundingClientRect().bottom ?? bounds.top)
            : Math.max(0, scrollY.current + (bounds.height - box.height) / 2 - y);
          if (Math.abs(offset - scrollY.current) > 2 && adjustments++ < 2) {
            ref.current?.scrollToOffset({ offset, animated: false });
            previous = undefined;
          } else {
            if (highlighted?.unread) return finishHighlight();
            if (visible) return setLanded(highlighted);
          }
        }
      } else {
        previous = undefined;
      }
      frame = requestAnimationFrame(checkLanding);
    }
    frame = requestAnimationFrame(checkLanding);
    return () => { cancelAnimationFrame(frame); clearTimeout(pending.timer); };
  }, [destination, highlighted, landed, ref, animateJump, viewport, landingInset, finishHighlight, header, viewPosition, availableWidth, active]);
  return (
    <GestureDetector gesture={pan}>
      <View style={s.viewport} ref={viewport} onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        dates.height.set(height);
        if (width > 0) setAvailableWidth(width);
        check();
      }} collapsable={false}>
        <MessageDust.Provider value={deletion.prepare}>
        <ClipVisibility.Provider value={visibleMedia}>
        <PortraitLimit.Provider value={grouped ? portraitLimit : null}>
        <DateGeometry.Provider value={dates.context}>
        {availableWidth > 0 && <FlatList key={listOrigin}
          CellRendererComponent={DateCell}
          {...Platform.OS === 'ios' && { decelerationRate: 0.996, maxToRenderPerBatch: 16, updateCellsBatchingPeriod: 24,
            // On Duo a profile tap can also trigger the status-bar shortcut.
            // A scroll to the inverted list's origin would erase our position.
            scrollsToTop: !vertical && !chatBar, renderScrollComponent: renderIOSScroll }}
          onTouchStart={() => setResumedVisit(notificationVisit)}
          scrollEventThrottle={16} onScrollBeginDrag={event => {
            setResumedVisit(notificationVisit);
            dates.begin(); headerMotion.start.set(event.nativeEvent.contentOffset.y); cancel(); highlight(undefined);
          }}
          onScrollEndDrag={() => { dates.end(); headerMotion.start.set(null); }}
          onMomentumScrollBegin={event => { dates.begin(); headerMotion.start.set(event.nativeEvent.contentOffset.y); }}
          onMomentumScrollEnd={() => { dates.end(); headerMotion.start.set(null); }}
          style={base.screen} alwaysBounceVertical automaticallyAdjustKeyboardInsets={false}
          onContentSizeChange={check}
          viewabilityConfig={visibility}
          onViewableItemsChanged={({ viewableItems }) => {
            visible(viewableItems.filter(({ item }) => item.sender !== accountId).map(({ key }) => key));
            // FlatList keeps its viewability tokens when a queued row is
            // acknowledged. Use the row key, never the changing archive ID.
            const media = viewableItems.filter(({ item }) =>
              item.image?.kind || item.attachment || messageLocation(item)).map(({ key }) => key);
            setVisibleMedia(prev => prev.size === media.length && media.every(key => prev.has(key)) ? prev : new Set(media));
            // Native edge callbacks wait for the last cell to mount, which
            // can be too late during a fling. Keep a buffer on both sides
            // of the visible rows without letting the two triggers overlap.
            const first = viewableItems[0]?.index;
            const last = viewableItems.at(-1)?.index;
            if (Platform.OS !== 'ios' || !active || !readingBack || highlighted || sending || first == null || last == null) return;
            const older = thread.length - last - 1;
            const buffer = Math.floor((first + older) / 3);
            if (hasNewer && first <= buffer) loadNewer();
            else if (hasOlder && older <= buffer) loadOlder();
          }}
          ref={ref} inverted data={thread} keyboardDismissMode="interactive" keyboardShouldPersistTaps="always"
          onScrollToIndexFailed={({ index, averageItemLength }) => {
            // A cold list can need several batches before the target mounts.
            // Retry until checkLanding's deadline, then let cleanup cancel the timer.
            ref.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
            jump.current.timer = setTimeout(() => {
              jump.current.timer = undefined;
              // Once measurable, even an offscreen search hit can be centered
              // directly. A new estimate would race that measured correction.
              if (highlighted?.instant && landing.current?.getBoundingClientRect().height) return;
              ref.current?.scrollToIndex({ index, viewPosition, animated: animateJump });
            }, 120);
          }}
          onScroll={event => {
            const y = event.nativeEvent.contentOffset.y;
            if ((scrollY.current > 1) !== (y > 1)) setPastOrigin(y > 1);
            scrollY.current = y;
            exposure.check();
            scroll();
          }}
          onEndReachedThreshold={1.5}
          onEndReached={hasOlder && !highlighted ? loadOlder : undefined}
          onStartReachedThreshold={1.5}
          onStartReached={hasNewer && !highlighted ? loadNewer : undefined}
          {...noScrollIndicators}
          maintainVisibleContentPosition={readingBack && !sending && (!highlighted || landed === highlighted) ? { minIndexForVisible: 0 } : undefined}
          keyExtractor={albumKey}
          contentContainerStyle={[separateHeader ? { paddingBottom: 12 } : s.history, { paddingHorizontal },
            (!thread.length || !!selection || searching || !!boundary) && s.headerClearance]}
          ListHeaderComponentStyle={{ paddingBottom: (sending ? 0 : bottom) + 6 }}
          ListHeaderComponent={
            // Put the composer clearance inside the inverted header so that
            // its origin stays at zero as the composer changes height.
            <>
              {botRows(cards.tail)}
              {callRows(events.tail)}
              <View pointerEvents="none" onLayout={check}>
                <TypingSpace key={thread[0]?.submissionId ?? thread[0]?.id}
                  active={typing} immediate={readingBack || reduceMotion} />
                {typing && contact && <View style={s.typing} testID="typing-indicator">
                  <TypingIndicator peer={contact} accountId={accountId} ids={typingMembers}
                    avatar={(person, size) => <Avatar person={person} size={size} />} background={color.background}
                    color={color.surface} dotColor={color.text} reduceMotion={reduceMotion} />
                </View>}
              </View>
              {sending && <DockSpace insertions={insertions} />}
            </>
          }
          renderItem={({ item, index }) => {
            const outgoing = item.sender === accountId;
            const opening = insertions.find(i => i.key === albumKey(item));
            const original = item.replyTo && resolve(item.replyTo);
            const location = messageLocation(item);
            const card = contact?.bot && !outgoing && !item.notificationPreview ? archiveCard(cards.archived, item) : undefined;
            const props: BubbleProps = {
              botCard: card && botRows([card]),
              locationSender: location?.expiresAt ? (outgoing ? account : contact) : undefined,
              locationPreview: location && visibleMedia.has(albumKey(item))
                ? active ? 'visible' : mapOpen ? 'held' : undefined
                : undefined,
              motion, target: opening?.target, receipt: item === latestOutgoing ? receipt : undefined,
              opening, previous: receipts.get(index),
              gap: deletion.gaps?.get(albumKey(item)),
              accountId, sequence, groupIndex: sequence ? thread.length - 1 - index + (preceding ? 1 : 0) : 0,
              // Native text wraps with its parent. Only rows that calculate
              // media, reply or reaction geometry need each live divider position.
              availableWidth: item.image || item.album || item.reactions || item.replyTo || location ? column : 0,
              outgoingInset, rail,
              measure, item, outgoing, browsing: searching, retry: contact?.deleted || selection || searching ? undefined : retry,
              selection, mode, onSelect, onSelectAlbum,
              searchNeedle: matchKey && indices.get(matchKey) === index ? needle : undefined,
              contact, onAuthor, onLocation, onMention, onReply, onEdit, onForward, original, jump: goToOriginal,
              unreadStart: !!boundary && indices.get(boundary) === index,
              unreadLanding: highlighted?.unread && index === destination ? landing : dividerView,
              landing: !highlighted?.unread && index === destination ? landing : undefined,
              onHighlightEnd: index === destination && landed === highlighted ? finishHighlight : undefined,
              date: dates.starts[index] ? item.createdAt : undefined,
            };
            const bubble = item.album ? <AlbumBubble {...props} photos={item.album} timestamps={pan}
              destination={props.searchNeedle !== undefined ? matchKey : index === destination ? highlighted?.key : undefined} /> : <Bubble {...props} />;
            // Inverted FlatList cells lay out their children in reverse column order.
            return <>{bubble}{botRows(cards.before.get(item))}{callRows(events.before.get(item))}</>;
          }}
          ListEmptyComponent={events.tail.length || cards.tail.length ? undefined :
            <View style={[base.center, s.empty]}>
              {contact && <Avatar person={contact} size={72} />}
              <Text style={s.greeting} numberOfLines={2}>{contact?.saved || contact?.group || contact?.bot
                ? contact.name : contact && !contact.deleted ? 'Say hello to ' + contact.name : 'Contact unavailable'}</Text>
              {contact?.saved && <Text style={s.hint}>Send yourself notes, links and files to find on any of your devices.</Text>}
              {contact?.bot ? <>
                <Text style={s.hint}>{botStatus(contact)}</Text>
                <BotInfo person={contact} intro />
                {!botSendError(contact) && <Text style={s.hint}>Try “What can you help me with?”</Text>}
              </> : <Text style={s.hint}>Node operators can read and store this conversation.</Text>}
            </View>
          }
        />}
        </DateGeometry.Provider>
        </PortraitLimit.Provider>
        </ClipVisibility.Provider>
        </MessageDust.Provider>
        {deletion.overlay}
        {/* Soften the join to the status area, never the floating controls.
            On Duo the status rail sits beside the list, leaving no join. */}
        {!vertical && !separateHeader && <View pointerEvents="none" style={{
          position: 'absolute', top: 0, left: 0, right: 0,
          height: chatBar ? paddingTop + 32 : 32,
          backgroundImage: `linear-gradient(to bottom, ${color.background}, ${color.background}A3 25%, ${color.background}40 55%, ${color.background}0C 80%, ${color.background}00)`,
        }} />}
        <View pointerEvents="none" style={{
          position: 'absolute', bottom: 0, left: 0, right: 0, height: bottom,
          backgroundImage: `linear-gradient(to top, ${color.background}, ${color.background}F5 70%, ${color.background}00)`,
        }} />
        <FloatingDate dates={dates} />
        {!rail && <LatestControl enabled={allowJump} offset={offset} bottom={bottom}
          hasNewer={hasNewer} unread={unread} onPress={resetToLatest} />}
      </View>
    </GestureDetector>
  );
});

export default function Conversation() {
  const { peer } = useLocalSearchParams<{ peer: string }>();
  const chat = useChat();
  const person = chat.contacts.find(contact => contact.id === peer);
  const bot = chat.botUI?.forPeer(peer);
  const application = person && !person.deleted && (person.bot || person.group) && applicationMode(chat, bot);
  return (
    <ChatsFrame selected={peer}>
      {(split, vertical) => application
        ? <BotApplication key={peer} contact={person} bot={bot} split={split} vertical={vertical} />
        : <Thread key={peer} peer={peer} split={split} vertical={vertical} />}
    </ChatsFrame>
  );
}

// Resizing the inverted list already moves the bubbles with the composer.
// Hold the scroll offset so the pan can't apply the same drag a second time.
function useTranscriptList(active: boolean, keyboard: SharedValue<number>) {
  const list = useAnimatedRef<FlatList<AlbumRow>>();
  const offset = useScrollOffset(list);
  const drag = useSharedValue<{ anchor: number; open: number; height: number } | null>(null);
  const dismissed = useSharedValue(false);
  const start = useSharedValue<number | null>(null);
  const lift = useSharedValue(0);
  const reduced = useReducedMotion();
  // Android can report a zero inset at the end of a cancelled IME gesture,
  // then resync to the still-open keyboard a frame later. Preserve only a
  // fully reversed gesture across that handoff. Normal IME moves win immediately.
  const returnedIME = useSharedValue(0);
  const keyboardInset = useDerivedValue(() => keyboard.value || -returnedIME.value);
  useGenericKeyboardHandler({
    onInteractive(e) {
      'worklet';
      if (android) returnedIME.value = e.progress >= 1 ? e.height : 0;
      dismissed.value = false;
      if (!active || e.progress >= 1) {
        // The same finger can resume scrolling, then grab the keyboard again.
        drag.value = null;
      } else if (drag.value) {
        drag.value = { ...drag.value, height: e.height };
      } else if (e.progress > 0) {
        // Recover the distance already travelled on the first interactive frame.
        drag.value = { anchor: Math.max(0, offset.value), open: e.height / e.progress, height: e.height };
      }
    },
    onMove(e) {
      'worklet';
      if (android) returnedIME.value = e.duration === -1 && e.progress >= 1 ? e.height : 0;
      // Follow a release or cancellation, never an ordinary show or hide.
      if (drag.value) drag.value = { ...drag.value, height: e.height };
    },
    onEnd(e) {
      'worklet';
      // The controller uses duration -1 for interactive animations. Bound
      // the hold in case the platform never sends its corrective inset.
      const transient = android && returnedIME.value > 0 && e.duration === -1 && e.height === 0;
      if (android) returnedIME.value = transient
        ? withDelay(48, withTiming(0, { duration: 0 }), ReduceMotion.Never) : 0;
      dismissed.value = !transient && e.height === 0;
      drag.value = null;
    },
  }, [active]);
  useAnimatedReaction(
    () => drag.value === null ? 0 : drag.value.anchor - offset.value,
    delta => {
      if (Math.abs(delta) > 0.5) scrollTo(list, 0, offset.value + delta, false);
    },
  );
  useAnimatedReaction(
    () => ({
      y: drag.value?.anchor ?? offset.value, scrollStart: start.value,
      keyboard: drag.value ?? (dismissed.value ? 'dismissed' as const : null),
    }),
    (frame, previous) => { lift.value = nextHeaderLift(lift.value, frame, previous); },
  );
  const progress = useDerivedValue(() => {
    const fraction = lift.value / headerTravel;
    return reduced ? Math.round(fraction) : fraction;
  });
  const headerMotion = useMemo(() => ({
    start, progress,
    reset() { start.set(null); lift.set(0); },
  }), [start, progress, lift]);
  return { list, offset, headerMotion, keyboardInset };
}

// The composer sits outside the transcript's scroll view, so it needs its
// own native gesture surface for a drag that starts inside the input.
function ComposerGesture({ children, scrollDraft, releasing }: { children: ReactNode; scrollDraft: boolean; releasing: boolean }) {
  if (Platform.OS === 'ios') return <IOSComposerGesture scrollDraft={scrollDraft} releasing={releasing}>{children}</IOSComposerGesture>;
  if (Platform.OS === 'android') return <AndroidComposerGesture scrollDraft={scrollDraft}>{children}</AndroidComposerGesture>;
  return children;
}

function AndroidComposerGesture({ children, scrollDraft }: { children: ReactNode; scrollDraft: boolean }) {
  const { s } = useStyles();
  const start = useRef<{ x: number; y: number } | null>(null);
  if (interactiveIME) return (
    <KeyboardGestureArea style={s.composerGesture} interpolator="ios" enableSwipeToDismiss={!scrollDraft}>
      {children}
    </KeyboardGestureArea>
  );
  // Observe the swipe without taking text selection away from Android's editor.
  return (
    <View style={s.composerGesture}
      onTouchStart={({ nativeEvent: e }) => {
        start.current = e.touches.length === 1 ? { x: e.pageX, y: e.pageY } : null;
      }}
      onTouchCancel={() => { start.current = null; }}
      onTouchEnd={({ nativeEvent: e }) => {
        const from = start.current;
        start.current = null;
        if (!from || scrollDraft) return;
        const dy = e.pageY - from.y;
        if (dy > 44 && dy > Math.abs(e.pageX - from.x)) Keyboard.dismiss();
      }}>
      {children}
    </View>
  );
}

function IOSComposerGesture({ children, scrollDraft, releasing }: { children: ReactNode; scrollDraft: boolean; releasing: boolean }) {
  const { s } = useStyles();
  const scroll = useAnimatedRef<ScrollView>();
  const offset = useScrollOffset(scroll);
  // The interactive attachment button lifts past this scroll view during a drag.
  const glass = useLiquidGlass();
  // A quick swipe beside the caret can go to the editor instead of the
  // scroll view. Leave interactive pans, selection and long drafts to UIKit.
  const swipe = useRef<{ x: number; y: number; time: number } | null>(null);
  const cancelSwipe = () => { swipe.current = null; };
  // UIKit only recognizes this pan with vertical bounce enabled. Keep the
  // content pinned so the keyboard inset alone drives the composer's motion.
  useAnimatedReaction(
    () => offset.value,
    y => { if (y !== 0) scrollTo(scroll, 0, 0, false); },
  );
  return (
    <ScrollView {...noScrollIndicators} ref={scroll} style={[s.composerGesture, (glass || releasing) && { overflow: 'visible' }]}
      keyboardDismissMode="interactive" keyboardShouldPersistTaps="always"
      onScrollBeginDrag={cancelSwipe} onTouchCancel={cancelSwipe}
      onTouchStart={({ nativeEvent: e }) => {
        swipe.current = !scrollDraft && e.touches.length === 1
          ? { x: e.pageX, y: e.pageY, time: e.timestamp } : null;
      }}
      onTouchEnd={({ nativeEvent: e }) => {
        const from = swipe.current;
        cancelSwipe();
        if (!from || e.timestamp - from.time > 650) return;
        const dy = e.pageY - from.y;
        if (dy > 44 && dy > Math.abs(e.pageX - from.x)) Keyboard.dismiss();
      }}
      alwaysBounceVertical scrollEventThrottle={16} scrollsToTop={false}
      contentInsetAdjustmentBehavior="never" automaticallyAdjustKeyboardInsets={false}>
      {children}
    </ScrollView>
  );
}

function ComposerAction({ leading, ...props }: Omit<React.ComponentProps<typeof IconButton>, 'name'> & {
  leading: boolean; name: SFSymbol | 'waveform';
}) {
  const { base, color, s } = useStyles();
  const { testID, label, disabled = false, onPress, name, filled } = props;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} hitSlop={props.hitSlop}
      accessibilityState={{ disabled }} onPress={onPress}
      android_ripple={{ foreground: true, radius: 16 }}
      style={({ pressed }) => [base.action, !android && (leading ? s.actionLeft : s.actionRight), !android && pressed && base.pressed]}>
      {name === 'waveform' ? (
        <View pointerEvents="none" style={{ alignSelf: leading ? 'flex-start' : 'flex-end', marginHorizontal: 12, opacity: disabled ? 0.5 : 1 }}>
          <VoiceRecordIcon color={systemPlaceholder ?? color.text + '66'} />
        </View>
      ) : (
        <View pointerEvents="none" style={[s.capsule, { backgroundColor: disabled ? color.line : filled ? color.primary : color.selection }]}>
          <SymbolView name={name} weight="bold" size={android ? 20 : 19} tintColor={disabled ? color.muted : filled ? color.onPrimary : color.primary} />
        </View>
      )}
    </Pressable>
  );
}

function Thread({ peer, split, vertical }: { peer: string; split: boolean; vertical: boolean }) {
  const { base, color, s } = useStyles();
  const glass = useLiquidGlass();
  const chat = useChat();
  const { viewing: viewingPhoto, registerReply, present } = useContext(PhotoPresentation) ?? {};
  const dismissCall = useContext(CallCover);
  const callAudio = useContext(CallAudio);
  const covered = viewingPhoto || !!dismissCall;
  const { account, contacts, connection, send, sendPhotos, canSendImages, editMessage, retry, setBusy, setTyping, markRead } = chat;
  const search = useSearchJump();
  const [initialUnread] = useState(() => search.target?.peer === peer || peer === account.id
    ? undefined : chat.history?.firstUnread(peer));
  const history = useConversationHistory(chat, peer, search.target?.peer === peer ? search.target.ref : initialUnread);
  const [pickingLocation, setPickingLocation] = useState(false);
  const [mapRef, setMapRef] = useState<MessageRef>();
  // Resolve the message again after every sync so the open map follows edits and deletion.
  const mapped = mapRef && history.resolve(mapRef);
  const point = mapped && messageLocation(mapped);
  if (mapRef && !point) setMapRef(undefined);
  const contact = contacts.find(person => person.id === peer);
  const [profileId, setProfileId] = useState<string>();
  const member = contact && profileId ? mentionMember(profileId, contact, account) : undefined;
  const [searching, setSearching] = useState(false);
  const closeSearch = useCallback(() => { Keyboard.dismiss(); setSearching(false); }, []);
  // A same-chat selection in the split sidebar supersedes local results.
  if (searching && (!contact || contact.deleted || (search.target?.peer === peer && !search.target.scoped))) setSearching(false);
  const session = useConversationSearch(chat, searching ? peer : undefined, ({ message }) => {
    if (message) search.requestScoped(peer, message);
  });
  const voiceHit = useVoiceHit();
  const current = searching ? session.current?.message : voiceHit?.peer === peer ? voiceHit.message : undefined;
  const query = searching ? session.query : voiceHit?.query;
  const selection = useMessageSelection(chat, contact ?? { id: peer, name: '', deleted: true });
  const [sharing, setSharing] = useState(false);
  const shareToken = useRef<object | undefined>(undefined);
  const cancelShare = useCallback(() => {
    shareToken.current = undefined;
    setSharing(false);
  }, []);
  // A long file export must never present from a previous chat or include
  // a message that was removed while a chunk was being prepared.
  useFocusEffect(useCallback(() => cancelShare, [cancelShare]));
  useLayoutEffect(() => cancelShare, [selection.messages, cancelShare]);
  const picks = !selection.active ? undefined : sharing ? { ...selection, busy: true } : selection;
  const mode = useSelectionMotion(picks);
  async function exportSelected() {
    if (shareToken.current || !selection.messages.length || selection.busy) return;
    const token = {};
    shareToken.current = token;
    setSharing(true);
    const active = () => shareToken.current === token;
    try {
      await shareSelection(chat, selection.messages, active);
    } catch (error) {
      if (active()) showAlert('Couldn’t share messages', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      if (active()) cancelShare();
    }
  }
  const available = !!contact && !contact.deleted && connection !== 'revoked';
  const unavailable = contact && botSendError(contact);
  const writable = available && !unavailable;
  const peerTyping = writable && contactTyping(contact, chat);
  const header = useRef<HostView>(null);
  const stage = useRef<React.ComponentRef<typeof View>>(null);
  const field = useRef<React.ComponentRef<typeof View>>(null);
  const linkFrame = useRef<HostView>(null);
  const thumbnail = useRef<HostView>(null);
  const replyBar = useRef<HostView>(null);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  // Thread is keyed by peer. Only explicit edits go to the writer, never
  // hydration or a read of an unchanged draft from another device.
  const writer = useDraftWriter(peer, chat.saveComposerDraft);
  const savedDraft = chat.composerDrafts?.[peer];
  const [baseline, setBaseline] = useState(savedDraft);
  const [composer, setComposer] = useState<ComposerDraft>(savedDraft ?? { body: '' });
  const { body: draftText, mentions: draftMentions, reply: target } = composer;
  const { resolve } = history;
  const archive = chat.history;
  const reply = useMemo(() => {
    if (!target) return;
    const visible = resolve(target);
    if (visible || !archive) return visible;
    // Restoring an old reply shouldn't scroll the transcript to its target.
    const anchor = archive.locate(peer, target);
    if (anchor) return archive.messageWindow(peer, { anchor, before: 0, after: 1 }).messages
      .find(item => item.sender === target.sender && item.id === target.id);
  }, [archive, peer, resolve, target]);
  // Don't invalidate every visible bubble's reply action on each keystroke.
  const currentComposer = useRef(composer);
  useLayoutEffect(() => { currentComposer.current = composer; }, [composer]);
  const setReply = useCallback((item?: Message) => {
    const next = { ...currentComposer.current, reply: item && { sender: item.sender, id: item.id } };
    setComposer(next);
    writer.edit(next);
  }, [writer]);
  // The source cell can recycle while the picker is open.
  const [forwarding, setForwarding] = useState<readonly Message[]>();
  const [confirmation, setConfirmation] = useState<string>();
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(undefined), 2000);
    return () => clearTimeout(timer);
  }, [confirmation]);
  const onForward = useCallback((messages: readonly Message[]) => {
    Keyboard.dismiss();
    setConfirmation(undefined);
    setForwarding(messages);
  }, []);
  // Copy, reactions and dismissals leave the highlighted result in place.
  // Reply and Edit need the composer that search replaced. Wait for its ref.
  const pendingComposer = useRef(false);
  const focusComposer = useCallback(() => {
    if (!searching) return input.current?.focus();
    pendingComposer.current = true;
    setSearching(false);
  }, [searching]);
  useLayoutEffect(() => {
    if (searching || !pendingComposer.current) return;
    pendingComposer.current = false;
    input.current?.focus();
    resumeSearchKeyboard(input.current);
  }, [searching]);
  const onReply = useCallback((item: Message) => {
    setReply(item);
    focusComposer();
  }, [setReply, focusComposer]);
  const receipt = useRef<HostView>(null);
  const { insertions, latestSend, launch, finish, cancel } = useSendMotion(history.rows, account.id);
  const flight = latestSend?.flight;
  const dock = useRef<HostView>(null);
  const reduceMotion = useReducedMotion();
  const { left, right } = useDetailRail(split);
  const rail = left ? 'left' : right ? 'right' : undefined;
  const [railJump, setRailJump] = useState<JumpAction>();
  const gutter = useMessageGutter();
  const showTimestamps = useShowTimestamps();
  const protectedArea = { marginLeft: left, marginRight: right };
  const draftScroll = useRef(0);
  const { s: message } = useMessageStyles();
  const [idleHeight, setIdleHeight] = useState<number>();
  const [scrollDraft, setScrollDraft] = useState(false);
  // An edit borrows the input, keeping the draft, its photos and reply intact.
  const [editing, setEditing] = useState<{ message: Message; body: string; mentions?: Mention[]; saving?: boolean; error?: string }>();
  const editTarget = editing?.message;
  const locate = chat.history?.locate;
  // Paging can hide a target without deleting it. Only consult the archive
  // when the window changes, never on each keystroke.
  const storedEdit = useMemo(() => editTarget && (resolve(editTarget) ?? locate?.(peer, editTarget)),
    [editTarget, locate, peer, resolve]);
  if (editing && !storedEdit) setEditing(undefined);
  const text = editing?.body ?? draftText;
  const mentions = editing ? editing.mentions : draftMentions;
  // On iOS Fabric measures replacements using the previous native text.
  // Size the row with the same text and styles until the next native edit.
  // Invalidate even if Cancel will restore the exact string we typed.
  const [nativeText, setNativeText] = useState(Platform.OS === 'ios' ? text : undefined);
  if (nativeText !== undefined && nativeText !== text) setNativeText(undefined);
  const measureReplacement = Platform.OS === 'ios' && !!text && text !== nativeText;
  const selectionBeforeEdit = useRef<MentionSelection | undefined>(undefined);
  const submitted = useRef<ReturnType<typeof sentInput> | undefined>(undefined);
  useLayoutEffect(() => { submitted.current = undefined; }, [composer]);
  const emoticon = useRef<{ undo?: EmoticonUndo; rawCaret?: number } | undefined>(undefined);
  const [caret, setCaret] = useState<number>();
  const dismissSuggestions = useCallback(() => setCaret(undefined), []);
  function updateSelection(selection: MentionSelection) {
    const replacement = emoticon.current;
    if (replacement) {
      // The keyboard can report the original ASCII caret after onChange
      // already replaced it. Ignore only that one pending selection.
      const raw = replacement.rawCaret;
      replacement.rawCaret = undefined;
      if (selection.start === raw && selection.end === raw) return;
      const undo = replacement.undo;
      if (!undo || selection.start !== selection.end || selection.start !== undo.start + undo.emoji.length) {
        emoticon.current = undefined;
      }
    }
    selectionBeforeEdit.current = selection;
    setCaret(selection.start === selection.end ? selection.start : undefined);
  }
  const [inputFocused, setInputFocused] = useState(false);
  const insertAt = useRef<number | undefined>(undefined);
  const firstFocus = useRef(true);
  useLayoutEffect(() => {
    if (insertAt.current === undefined) {
      // A send, restored draft or edit target change ends the undo window.
      emoticon.current = undefined;
      return;
    }
    // Set the caret just once after the attributed string has committed.
    // Keeping it controlled would race native autocorrect and IME changes.
    input.current?.setSelection(insertAt.current, insertAt.current);
    insertAt.current = undefined;
  }, [text, editTarget]);
  // A hardware keyboard can still edit a focused input under an overlay.
  // Keep mention layout intact unless a keystroke needs to be rolled back.
  const [lockText, setLockText] = useState(false);
  if (lockText && !covered) setLockText(false);
  const attributed = !lockText && contact && mentions?.length ? <Text>{mentionParts(text, mentions, contact, account).map(part =>
    part.person ? <Text key={part.start} style={{ fontWeight: '700' }}>{part.text}</Text> : part.text)}</Text> : undefined;
  const { bottom } = useScreen();
  const [dockHeight, setDockHeight] = useState(actionSize + 2 * composerPadding + bottom);
  const allowMedia = writable && !contact.bot;
  const allowVoice = writable && (!contact.bot || canSendBotVoice(contact));
  const allowPhotos = writable && (!contact.bot || canSendBotPhoto(contact)) && !!canSendImages && !!sendPhotos;
  const [sendError, setError] = useState('');
  const file = useAttachmentDraft(allowVoice, !!chat.canSendLargeFiles, setError, contact?.bot?.accessRevision);
  const transcriptChoice = useVoiceTranscriptChoice(chat, contact, allowMedia && !editing ? file.ready : undefined);
  const botRecording = !!contact?.bot && file.active;
  const gifMode = allowMedia && !searching && !picks && !editing && !file.active && gifQuery(text) !== null;
  const latestRow = history.rows.at(-1);
  const profile = useProfileVisit(input, peerTyping, latestRow && albumKey(latestRow));
  // An Android confirmation dialog temporarily takes window focus. Keep
  // the deletion overlay mounted while the chat remains in the foreground,
  // without marking anything read through the dialog or notification shade.
  const [foreground, setForeground] = useState(false);
  const [focused, setFocused] = useState(false);
  const botPeer = available && !!(contact.bot || contact.group);
  const bot = botPeer ? chat.botUI?.forPeer(peer) : undefined;
  const { destination, chatOnly, choose, positions } = useBotDestination(bot, search.target?.peer === peer);
  const page = !searching && !picks ? destination : undefined;
  const tabs = !searching && !picks && !!bot && !!(bot.tabs.length || bot.approvals.length || page);
  const resting = useSharedValue(0);
  const botFocus = chat.botUI?.focus;
  // Android dialogs take window focus. Keep the app session alive behind
  // its own menu, while keyboard requests still require the focused chat.
  const tab = page?.surface === 'tab' ? page : undefined;
  const preview = useIsPreview();
  const botActive = botPeer && !covered && !preview && (tab ? foreground : focused);
  useEffect(() => botActive ? botFocus?.(peer) : undefined, [botActive, botFocus, peer]);
  const kit = useMobileBotKit(bot, tab, {
    scope: account.id + '/' + peer, active: botActive && !!tab, online: connection === 'online',
    covered: !focused || !!(member || forwarding || point || pickingLocation || session.list),
  });
  const margins = useChatHeaderMargins();
  const interactive = focused && !page && !searching && !picks && !member && !viewingPhoto && !forwarding && !point && !pickingLocation;
  useGroupAppVisit(chat, peer, botActive && !preview && !searching && !picks && !editing && !file.active && !member, choose, !!page);
  const recording = file.pending?.kind === 'voice';
  const { stop: reviewRecording, discard: cancelRecording } = file;
  const started = file.pending?.started;
  useLayoutEffect(() => {
    // An in-chat map, member sheet or app tab can cover the recorder without
    // blurring this route. Never leave a hidden microphone running.
    if (recording && focused && !interactive) {
      if (started) void reviewRecording();
      else cancelRecording();
    }
  }, [recording, focused, interactive, started, reviewRecording, cancelRecording]);
  const { list, offset, headerMotion, keyboardInset } = useTranscriptList(interactive, profile.keyboard);
  const { beforeProfile } = profile;
  const router = useRouter();
  const openAuthor = useCallback((id: string) => {
    beforeProfile();
    router.push({ pathname: '/chat-info', params: { peer: id, groupId: peer } });
  }, [peer, beforeProfile, router]);
  const botPanel = useBotKeyboard(bot, interactive && writable && !covered && !editing && !gifMode && !file.active,
    !text && !reply, input, keyboardInset, bottom);
  const draft = usePhotoDraft(input, allowPhotos && !page && !searching && !picks && !editing && !gifMode && !file.active, bottom, botPanel.inset,
    allowMedia && chat.sendAttachment ? kind => {
      if (kind === 'gif') {
        if (!text && chat.canSendVideos && !editing) applyCompletion(gifCompletion());
      } else if (kind === 'location') setPickingLocation(true);
      else void file.attach(kind);
    } : undefined, contact?.bot?.accessRevision, !text && !!chat.canSendVideos);
  const { photos, slots } = draft;
  const hasMedia = slots.length > 0 || file.active;
  if (baseline !== savedDraft) {
    setBaseline(savedDraft);
    // Never replace a caption on a pending local attachment, or clobber
    // keystrokes while the coalesced local write is outstanding.
    if (!writer.pending() && !hasMedia && !gifMode) setComposer(savedDraft ?? { body: '' });
  }
  const stalePhoto = slots.some(slot => slot.botPhotoRevision !== contact?.bot?.accessRevision);
  const canSendOriginal = allowMedia && !!chat.canSendLargeFiles && !!chat.sendAttachment && slots.length === 1;
  const canSendMotionPhotos = !!chat.canSendMotionPhotos && !!chat.canSendExtendedMedia && !contact?.bot;
  const [exporting, setExporting] = useState(false);
  const exportTask = useRef<AbortController | null>(null);
  const pendingMedia = draft.pending || exporting;
  // Editing the draft, losing access or leaving the chat invalidates any
  // unfinished export. It must never send a stale caption or a subset.
  useLayoutEffect(() => () => {
    exportTask.current?.abort();
  }, [composer, slots, allowPhotos, stalePhoto, canSendOriginal, canSendMotionPhotos, chat.canSendExtendedMedia, chat.canSendHdrVideo, chat.canSendLargeVideo, draft.previewing, account.id, peer]);
  // A group caption can mention or reply to a bot. Reconfirm the audience
  // if the grant changes before this draft reaches the durable queue.
  useLayoutEffect(() => {
    if (!exportTask.current) return;
    exportTask.current.abort();
    setError('Bot access changed. Review who can receive your message before sending again.');
  }, [contact?.bot?.accessRevision, contact?.group?.botAccessRevision]);
  // Keep exporting through transient OS interruptions like Control Center.
  useFocusEffect(useCallback(() => () => exportTask.current?.abort(), []));
  // Only the backdrop follows the departing draft. The input and dock
  // must immediately measure at their idle size for the transcript.
  const extraHeight = glass && flight?.from.glass && !text && !editing && !file.active && !slots.length
    ? Math.max(0, flight.from.height - (idleHeight ?? message.input.minHeight)) : 0;
  const surfaceProgress = extraHeight ? latestSend?.layout.progress : undefined;
  const surfaceInset = useAnimatedStyle(() => ({
    height: surfaceProgress ? extraHeight * surfaceProgress.value : 0,
  }));
  const activeTray = draft.active;
  const showShortcut = !hasMedia && !activeTray && !flight;
  const showPanel = botPanel.visible && !hasMedia && !activeTray;
  if (botPanel.visible && !showPanel) botPanel.finish();
  const addStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: withSpring(activeTray ? '45deg' : '0deg', { duration: 400, dampingRatio: 0.68 }) }],
  }));
  // Size outgoing bubbles for the sendable draft, even after the empty
  // input expands into the action space during the flight.
  const leading = rail === 'left';
  const controls = capsuleSpace + (allowPhotos ? photoButtonSpace : 0);
  // Even without a plus button, a full timestamp swipe must leave the
  // bubble inside the safe column. Match any extra space in the editor.
  const availableInset = controls - (rail ? borrowed : 0);
  const outgoingInset = Math.max(availableInset, gutter - borrowed);
  const extra = outgoingInset - availableInset;
  const composerInsets = {
    paddingLeft: pageInset + left + (leading ? -borrowed : extra),
    paddingRight: pageInset + right + (right ? -borrowed : leading ? extra : 0),
  };
  const botTarget = editing ? undefined : contact?.group?.members.find(p => p.bot &&
    (p.id === reply?.sender || mentions?.some(m => m.id === p.id)));
  const previewEnabled = interactive && allowMedia && !covered && !editing && !hasMedia && !gifMode;
  const linkPreview = useComposerPreview(chat, peer, text, previewEnabled);
  useTextPaste(input, previewEnabled, linkPreview.paste);
  const error = editing?.error ?? sendError;
  // Leaving the conversation cancels a pending choice. Switching apps
  // while a selected GIF downloads is still part of the same send.
  const [inChat, setInChat] = useState(false);
  const canStartReply = writable && !editing && !file.pending && !exporting;
  const allowViewerReply = canStartReply && chat.canReply && focused && inChat && !picks && !searching && !gifMode;
  const replyThumbnail = useRef<HostView>(null);
  const focusAfterQuote = useRef<string | null>(null);
  const quotedKey = reply && isReplyablePhoto(reply) ? galleryKey(reply) : undefined;
  const openQuotedPhoto = reply && quotedKey && present ? () => {
    present({ message: reply, thumbnail: replyThumbnail, corners: photoQuoteCorners, fromQuote: true });
  } : undefined;
  useLayoutEffect(() => {
    if (allowViewerReply) return registerReply?.({ peer, quotedKey, thumbnail: replyThumbnail, reply(item) {
      focusAfterQuote.current = galleryKey(item);
      setReply(item);
    } });
  }, [allowViewerReply, registerReply, peer, quotedKey, setReply]);
  // Only an explicit Reply can request focus, after the viewer has closed.
  useLayoutEffect(() => {
    if (viewingPhoto || !focusAfterQuote.current) return;
    if (allowViewerReply && quotedKey === focusAfterQuote.current && !input.current?.isFocused()) input.current?.focus();
    focusAfterQuote.current = null;
  }, [viewingPhoto, allowViewerReply, quotedKey]);
  const gif = useInlineGif(text, gifMode && !!chat.canSendVideos && !slots.length && inChat && !viewingPhoto, peer, focused);
  const suggest = interactive && inputFocused && writable && !editing?.saving && !draft.active &&
    !draft.previewing && !file.pending && !gifMode;
  const menu = suggest && contact && allowMedia && caret !== undefined && (mentions?.length ?? 0) < maxMentions
    ? mentionMenu(text, caret, contact, account, !!chat.canSendVideos && !slots.length && !file.active && !editing)
    : null;
  const emojis = useMemo(() => suggest && caret !== undefined
    ? emojiMenu(text, { start: caret, end: caret }, chat.quickReactions)
    : undefined, [suggest, caret, text, chat.quickReactions]);
  const { change: typingChanged, stop: stopTyping } = useComposerTyping(contact,
    focused && !page && writable && !contact.bot && !picks && !editing && !searching && !viewingPhoto && !draft.previewing && !forwarding && !pickingLocation && !point, setTyping);
  useLayoutEffect(() => {
    // A different paired client can change the preferred tab during typing.
    // Do not leave a hidden composer accepting keystrokes behind that page.
    if (page?.id && input.current?.isFocused()) input.current.blur();
  }, [page?.id]);
  const openSearch = useCallback(() => {
    if (file.pending || pendingMedia) {
      showAlert('Finish preparing your attachment before searching.');
      return;
    }
    stopTyping();
    chatOnly();
    setSearching(true);
  }, [file.pending, pendingMedia, stopTyping, chatOnly]);
  const { profilePeer, setProfilePeer } = search;
  // Only the returning chat can consume a profile request. A covered screen
  // must not change first responder while the profile still owns the stack.
  useFocusEffect(useCallback(() => {
    if (profilePeer !== peer) return;
    setProfilePeer(undefined);
    if (contact && !contact.deleted && !selection.active) openSearch();
  }, [profilePeer, peer, setProfilePeer, contact, selection.active, openSearch]));
  const canSelect = writable && !picks && !editing?.saving && !file.pending && !pendingMedia && !draft.previewing &&
    !forwarding && !flight && !gif.active;
  const resumeDraft = useRef(false);
  const pauseDraft = useCallback(() => {
    resumeDraft.current = !!input.current?.isFocused() && Keyboard.isVisible();
    Keyboard.dismiss();
    stopTyping();
  }, [stopTyping]);
  const cancelSelection = () => {
    selection.cancel();
    if (resumeDraft.current) input.current?.focus();
    resumeDraft.current = false;
  };
  const selectMessage = useCallback((item: Message) => {
    // A list action can target a different result than the one behind it.
    if (session.list) search.request(peer, item);
    setSearching(false);
    pauseDraft();
    selection.start(item);
  }, [selection, pauseDraft, session.list, search, peer]);
  const selectAlbum = useCallback((items: readonly Message[]) => {
    setSearching(false);
    pauseDraft();
    selection.startAlbum(items);
  }, [selection, pauseDraft]);

  useFocusEffect(useCallback(() => {
    setInChat(true);
    setForeground(AppState.currentState === 'active');
    setFocused(AppState.currentState === 'active');
    const sub = AppState.addEventListener('change', state => {
      setForeground(state === 'active');
      setFocused(state === 'active');
      if (state !== 'active') stopTyping();
    });
    // Android keeps AppState active while the notification shade covers
    // the transcript. Resume exposure checks when the window regains focus.
    const blur = android && AppState.addEventListener('blur', () => setFocused(false));
    const focus = android && AppState.addEventListener('focus', () => setFocused(AppState.currentState === 'active'));
    return () => {
      sub.remove();
      if (blur) blur.remove();
      if (focus) focus.remove();
      writer.flush(); stopTyping(); setInChat(false); setFocused(false); setForeground(false);
    };
  }, [stopTyping, writer]));
  const showingTranscript = !page && !viewingPhoto && !session.list && !forwarding && !point && !pickingLocation;
  const browsing = useBrowserOpen();
  const reading = available && !browsing && !page && !(botPeer && (!chat.botUI || bot?.loading)) &&
    !contact?.saved && !searching && focused && !picks && !member && !menu && !emojis && !covered && !draft.active &&
    !draft.previewing && !gif.active && !forwarding && !pickingLocation && !point;
  useReactionReceipts(peer, reading);
  const onRead = useCallback((ids: string[]) => markRead?.(peer, ids), [markRead, peer]);

  const onEdit = useCallback((message: Message) => {
    stopTyping();
    setError('');
    setEditing({ message, body: message.body, mentions: message.mentions });
    focusComposer();
  }, [stopTyping, focusComposer]);

  function cancelEdit() {
    setEditing(undefined);
    setError('');
  }

  const editCaption = !!(editing?.message.image || editing?.message.attachment);
  const edited = editing && trimMentions(text, mentions);
  const savedRanges = editTarget?.mentions ?? [];
  const changed = edited && (edited.text !== editTarget?.body || edited.mentions.length !== savedRanges.length ||
    edited.mentions.some(({ id, start, length }, index) => id !== savedRanges[index].id ||
      start !== savedRanges[index].start || length !== savedRanges[index].length));
  const canSave = !!editing && !!editMessage && !editing.saving && changed &&
    (!!text.trim() || editCaption);
  async function saveEdit() {
    if (!canSave || !editing || !editMessage) return;
    const pending = { ...editing, saving: true, error: undefined };
    setEditing(pending);
    try {
      await editMessage(editing.message, emoticonSend(text, emoticon.current?.undo), mentions);
      setEditing(current => current === pending ? undefined : current);
    } catch (reason) {
      // A delete may have dismissed this edit while the save was in flight.
      const error = reason instanceof Error ? reason.message : 'Could not save this edit.';
      setEditing(current => current === pending ? { ...editing, error } : current);
    }
  }

  function edit(value: string, ranges = editMentions(text, value, mentions, selectionBeforeEdit.current)) {
    setError('');
    if (editing) {
      if (!editing.saving) setEditing({ ...editing, body: value, mentions: ranges, error: undefined });
      return;
    }
    const next = { body: value, mentions: ranges, reply: submitted.current ? undefined : reply && target };
    setComposer(next);
    // GIF queries belong to the open picker, never to another device.
    writer.edit(allowMedia && !file.active && gifQuery(value) !== null ? { body: '', reply: next.reply } : next);
    typingChanged(value);
  }

  function changeText(value: string, selection?: MentionSelection) {
    if (submitted.current && !editing) {
      const next = submitted.current.change(value, selection);
      if (next !== undefined) {
        edit(next, []);
        updateSelection(next === value && selection ? selection : { start: next.length, end: next.length });
      }
      return;
    }
    if (Platform.OS === 'ios') setNativeText(value);
    const previous = selectionBeforeEdit.current;
    const undo = emoticon.current?.undo;
    emoticon.current = undefined;
    // Never transform a range replacement or text restored from the draft.
    if (!gifMode && !editing?.saving && previous?.start === previous?.end && selection?.start === selection?.end) {
      const replacement = emoticonEdit(text, value, undo, selection?.start);
      if (replacement) {
        const { caret: end } = replacement;
        const raw = selection?.start ?? (previous && previous.end + value.length - text.length);
        emoticon.current = { undo: replacement.undo, rawCaret: raw === end ? undefined : raw };
        insertAt.current = end;
        edit(replacement.text);
        selectionBeforeEdit.current = { start: end, end };
        setCaret(end);
        return;
      }
    }
    // Apply the edit against the old selection, then filter at the new
    // caret in this same commit, before the separate selection event.
    edit(value);
    if (selection) updateSelection(selection);
    else {
      const suffix = previous ? text.slice(previous.end) : '';
      if (value.endsWith(suffix)) setCaret(value.length - suffix.length);
    }
  }

  function applyCompletion(next: { text: string; caret: number; mentions: Mention[] }) {
    if (next.text === text) return;
    emoticon.current = undefined;
    insertAt.current = next.caret;
    setCaret(undefined);
    selectionBeforeEdit.current = { start: next.caret, end: next.caret };
    edit(next.text, next.mentions);
    input.current?.focus();
  }

  function chooseMention(choice: MentionChoice) {
    if (menu) applyCompletion(insertMention(text, mentions, menu, choice));
  }

  function chooseEmoji(emoji: string) {
    if (!emojis) return;
    const next = insertEmoji(text, emojis, emoji);
    applyCompletion({ ...next, mentions: editMentions(text, next.text, mentions, emojis) });
  }

  const hasDraft = writable && (draftText.length > 0 || hasMedia);
  // A split view can keep the keyboard, picker or search visible after send.
  // Avoid automatic restarts there, but only warn about actual work on tap.
  const hasWork = hasMedia || !!reply || !!(editing?.saving || changed) ||
    (writable && !gifMode && !!draftText.trim());
  const busy = hasWork || hasDraft || !!editing || draft.active || !!forwarding || searching || selection.active;
  useLayoutEffect(() => {
    if (!busy) return;
    const scope = hasWork ? undefined : 'automatic';
    setBusy(true, scope);
    return () => setBusy(false, scope);
  }, [busy, hasWork, setBusy]);

  usePreventRemove(selection.active || (searching && !split) || gifMode || (writable && (hasMedia || !!editing)), ({ repeat }) => {
    if (exportTask.current) {
      exportTask.current.abort();
      return;
    }
    if (selection.active) {
      if (shareToken.current) cancelShare();
      else if (!selection.busy && !forwarding) cancelSelection();
      return;
    }
    if (searching && !split) {
      if (session.list) session.setList(false);
      else closeSearch();
      return;
    }
    if (gifMode) return edit('');
    if (editing) {
      if (!editing.saving) cancelEdit();
      return;
    }
    showAlert('Discard attachments?', 'Your text will be saved as a draft.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => { file.discard(); draft.clear(); repeat(); } },
    ]);
  });

  const prepareHaptic = useDeferredSendHaptic();
  function afterSend(tap = sendHaptic) {
    if (Platform.OS === 'ios' && text && !hasMedia && !gifMode) {
      submitted.current = sentInput(text, selectionBeforeEdit.current);
      selectionBeforeEdit.current = undefined;
    }
    tap();
    file.queued();
    setComposer({ body: '' });
    writer.commit({ body: '' });
    draft.clear();
    setError('');
    history.latest();
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  const flightIndex = photos.every(photo => !photo.image.kind) ? 0 : photos.length - 1;
  const replyTo = reply && { sender: reply.sender, id: reply.id };
  const replyName = reply && contact && reply.sender !== account.id ? groupAuthor(contact, reply.sender, reply.botAuthorName).name : 'You';
  function chooseGif(item: GifItem) {
    const tap = prepareHaptic();
    const finish = chat.prepareSend?.();
    void gif.choose(item, file => {
      send(peer, '', replyTo, file);
      afterSend(tap);
      draftScroll.current = 0;
    }).finally(finish);
  }

  const canSend = writable && !gifMode && !file.pending &&
    (file.ready ? (file.ready.kind === 'voice' ? allowVoice : allowMedia) && !!chat.sendAttachment : photos.length ? allowPhotos && !stalePhoto : text.trim().length > 0);
  async function submit() {
    if (submitted.current || exportTask.current || !canSend || !draft.canSubmit()) return;
    // Capture pending typed shortcuts before any asynchronous media export.
    const body = emoticonSend(text, emoticon.current?.undo);
    stopTyping();
    let task: AbortController | undefined;
    let finishPreparation: (() => void) | undefined;
    let prepared: ChatImage[] | undefined;
    let original: ChatAttachment | undefined;
    try {
      if (photos.some(photo => photo.source)) {
        task = new AbortController();
        exportTask.current = task;
        setExporting(true);
        setError('');
        // Request the OS send window while the tap is still foregrounded.
        // On success the outbox keeps it through upload.
        finishPreparation = chat.prepareSend?.();
        const { signal } = task;
        if (draft.original) {
          const source = photos[0]?.source;
          if (!canSendOriginal || !source) throw new Error('Choose one original file in a chat that supports files.');
          original = await prepareOriginalFile(source, signal);
        } else {
          prepared = await prepareDraftSend(photos, {
            canSendExtendedMedia: chat.canSendExtendedMedia, canSendMotionPhotos, bot: !!contact?.bot, signal,
            canSendHdrVideo: chat.canSendHdrVideo, canSendLargeVideo: chat.canSendLargeVideo,
          });
        }
        if (signal.aborted || !draft.canSubmit()) return;
      }
      // Capture the narrower text area before afterSend removes the action.
      const from = field.current?.getBoundingClientRect();
      const card = linkFrame.current?.getBoundingClientRect();
      const thumb = thumbnail.current?.getBoundingClientRect();
      const bar = replyBar.current?.getBoundingClientRect();
      const bounds = stage.current?.getBoundingClientRect();
      const receiptHeight = receipt.current?.getBoundingClientRect().height ?? 0;
      const initialDock = dock.current?.getBoundingClientRect().height ?? dockHeight;
      const attachment = original ?? file.ready;
      const batch = attachment && chat.sendAttachment
        ? [chat.sendAttachment(peer, body, replyTo, attachment, mentions)]
        : photos.length && sendPhotos
        ? sendPhotos(peer, body, replyTo, prepared ?? photos.map(photo => photo.image), mentions)
        : [send(peer, body, replyTo, undefined, mentions, linkPreview.submission(body))];
      linkPreview.clear();
      // The durable queue now owns any exported files, even if animation fails.
      original = undefined;
      prepared = undefined;
      const saved = batch[flightIndex];
      afterSend();
      if (from && bounds && !reduceMotion && !draft.original) {
        launch({
          message: saved,
          firstKey: albumKey(batch[0]),
          preview: (saved.linkPreview || saved.previewPending) && card?.width ? {
            x: card.left - bounds.left, y: card.top - bounds.top, width: card.width, height: card.height,
          } : undefined,
          quote: reply && bar && saved.replyTo ? {
            content: <QuotedMessage item={reply} name={replyName} outgoing floating={!!largeEmoji(saved)} />,
            frame: { x: bar.left - bounds.left, y: bar.top - bounds.top, width: bar.width },
          } : undefined,
          time: showTimestamps ? timeLabel(saved.createdAt) : undefined,
          attachmentHeight: file.ready && thumb ? thumb.height : undefined,
          typingHeight: peerTyping ? typingRowHeight : 0,
          photo: thumb && photos.length ? {
            album: batch.length > 1 && flightIndex === 0,
            uri: photos[flightIndex].uri,
            x: Math.max(from.left + 6, Math.min(thumb.left, from.right - thumb.width - 6)) - bounds.left,
            y: thumb.top - bounds.top, size: thumb.width,
          } : undefined,
          from: {
            x: from.left - bounds.left, y: from.top - bounds.top + 2,
            width: from.width, height: from.height,
            // Only the fill includes the inset button. Never change the text's wrap width.
            glass: glass && !saved.image && !saved.attachment ? { leading, space: capsuleSpace } : undefined,
            scroll: scrollDraft && Platform.OS === 'ios' ? draftScroll.current : undefined,
          },
        }, initialDock, receiptHeight);
      }
      draftScroll.current = 0;
    } catch (reason) {
      if (!task?.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not save this message.');
    } finally {
      if (prepared) discardDraftExports(prepared);
      if (original) discardOriginal(original);
      finishPreparation?.();
      if (task && exportTask.current === task) {
        exportTask.current = null;
        setExporting(false);
      }
    }
  }

  // The same conversation owns both the transcript and its list of matches.
  // Derive availability once so a list action cannot bypass a pending edit or export.
  const messageActions = {
    onReply: canStartReply ? onReply : undefined,
    onSelect: canSelect ? selectMessage : undefined,
    onForward: chat.forward && !file.pending && !exporting ? onForward : undefined,
    onEdit: !editing && !file.pending && !pendingMedia && writable && !contact.bot && editMessage ? onEdit : undefined,
  };

  // Give mic actions distinct responders. If the two-minute timer or an
  // interruption finishes capture beneath a finger, release must never Send.
  const hitSlop = sendHitSlop(rail, composerPadding, !!linkPreview.card);
  const action = editing ? <ComposerAction key="save" leading={leading} hitSlop={hitSlop} testID="save-edit" label="Save edit" name="checkmark" filled disabled={!canSave} onPress={saveEdit} />
    : file.pending?.kind === 'voice' ? <ComposerAction key="finish" leading={leading} testID="voice-finish" label="Stop recording" name="stop.fill" filled
      disabled={!file.pending.started || file.pending.stopping || file.pending.changing} onPress={file.stop} />
    : gifMode ? <ComposerAction leading={leading} testID="cancel-gif" label="Cancel GIF search" name="xmark" onPress={() => edit('')} />
    : exporting ? <ComposerAction leading={leading} testID="cancel-media-export" label="Cancel media preparation" name="xmark"
      onPress={() => exportTask.current?.abort()} />
    : canSend || draft.pending ? <ComposerAction key="send" leading={leading} hitSlop={hitSlop} disabled={draft.pending} testID="send" label="Send" name="arrow.up" filled onPress={submit} />
    : allowVoice && chat.sendAttachment && !callAudio && !text && showShortcut && !covered && !searching && !picks
      ? <ComposerAction key="record" leading={leading} testID="voice-record" label="Record voice message" name="waveform"
        disabled={!interactive} onPress={() => void file.attach('voice')} />
      : null;

  // Let the preview use the space above Send, including its hit target.
  // Keep the input's wrapping width and flight origin exactly as before.
  const expandEditor = !!linkPreview.card && !!action;
  return (
    <View testID="chat-detail" style={base.screen}>
      {tabs && bot && <View style={[protectedArea, { paddingTop: margins.marginTop + actionSize + 6 }]}>
        <ConversationHeader ref={header} peer={peer} contact={contact} beforeProfile={beforeProfile} search={openSearch}
          split={split} vertical={vertical} progress={resting} />
        <BotTabs bot={bot} selected={tab} choose={choose} kit={kit} scope={account.id + '/' + peer}
          chatUnread={!!chat.unreadByPeer?.[peer] || bot.messages.some(view => view.unread)} />
      </View>}
      <View style={s.viewport}>
      <View style={[s.viewport, !!page && s.hidden]} ref={stage} collapsable={false} onLayout={cancel}
        pointerEvents={page ? 'none' : 'auto'} accessibilityElementsHidden={!!page}
        importantForAccessibility={page ? 'no-hide-descendants' : 'auto'}>
        {/* While typing, a normal-flow dock tracks resizing before onLayout.
            During a send, let the inverted header alone release that space
            so clearing the draft can't shift history on the first commit. */}
        <CodeClipboard colors={color} bottom={dockHeight + 12} left={left} right={right}>
        <TranscriptSurface {...interactiveIME && { interpolator: 'ios' as const, enableSwipeToDismiss: interactive && !draft.active }}
          onTouchStart={emojis ? dismissSuggestions : undefined}
          style={[base.screen, protectedArea, !flight && { marginBottom: -dockHeight }]}
          pointerEvents={session.list ? 'none' : 'auto'} accessibilityElementsHidden={session.list}
          importantForAccessibility={session.list ? 'no-hide-descendants' : 'auto'}>
          <VoicePreviewsEnabled value={focused && showingTranscript && !covered && !member}>
          <CallAudio.Provider value={callAudio || recording}>
          <GroupTab.Provider value={choose}>
          <MessageHistory {...history} bot={bot} separateHeader={tabs} calls={connection === 'revoked' ? undefined : chat.calls?.history}
            split={split} headerMotion={headerMotion} active={focused && showingTranscript}
            animateDeletes={foreground && !dismissCall && showingTranscript}
            focused={focused} initialUnread={initialUnread} firstUnread={chat.history?.firstUnread} arrivingUnread={chat.arrivingUnread?.[peer]}
            syncing={!!chat.catchingUp || !!chat.checkingConnection || connection === 'connecting' ||
              !!chat.history?.previews?.some(m => inConversation(m, peer, account.id))}
            onLocation={setMapRef} mapOpen={focused && !!point && !session.list}
            searching={searching} matchKey={current && messageKey(current)} needle={current && query ? foldSearch(query.trim()) : undefined}
            insertions={insertions} cancel={cancel} ref={list} offset={offset} rail={rail}
            setRailJump={setRailJump} outgoingInset={outgoingInset} receipt={receipt} showTimestamps={showTimestamps}
            typing={!history.hasNewer && (flight ? flight.typingHeight > 0 : profile.typing)}
            typingMembers={chat.typingMembers?.[peer]}
            account={account} contact={contact} retry={retry}
            header={header} bottom={dockHeight} unread={chat.unreadByPeer?.[peer]} onRead={reading && markRead ? onRead : undefined}
            onAuthor={openAuthor} onMention={setProfileId} {...messageActions}
            selection={picks} mode={mode} onSelectAlbum={canSelect ? selectAlbum : undefined} />
          </GroupTab.Provider>
          </CallAudio.Provider>
          </VoicePreviewsEnabled>
        </TranscriptSurface>
        {confirmation && <View pointerEvents="none" style={[s.confirmation, { bottom: dockHeight + 12, left, right }]}>
          <View style={s.receiptPill}>
            {Platform.OS === 'ios' && <ControlSurface radius={18} fallback={color.panel} />}
            <Text accessibilityRole="alert" accessibilityLiveRegion="polite" numberOfLines={2} style={s.confirmed}>{confirmation}</Text>
          </View>
        </View>}
        {/* Keep opacity on stable hosts. Swapping the animated styles on a
            single host can show the new title at the previous opacity for a frame. */}
        <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { left, right }, searching && { bottom: dockHeight }, mode.restore]}>
          {searching ? <SearchPanel scoped session={session} close={closeSearch} messageActions={messageActions} />
          : !picks && !tabs && <ConversationHeader ref={header} peer={peer} contact={contact} beforeProfile={beforeProfile} search={openSearch}
            split={split} vertical={vertical} progress={headerMotion.progress} />}
        </Animated.View>
        </CodeClipboard>
        <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { left, right }, mode.fade]}>
          {picks && <SelectionHeader ref={header} selection={picks} vertical={vertical} cancel={sharing ? cancelShare : cancelSelection} sharing={sharing} />}
        </Animated.View>
        {menu && <MentionPicker choices={menu.choices} choose={chooseMention} dismiss={dismissSuggestions}
          left={left + pageInset} right={right + pageInset} bottom={dockHeight + 4} />}
        {emojis && <View pointerEvents="box-none" style={[s.suggestions, !rail && s.column]}>
          <EmojiStrip query={emojis.query} choices={emojis.choices} choose={chooseEmoji} dismiss={dismissSuggestions}
            left={left + pageInset} right={right + pageInset} bottom={dockHeight + 4} />
        </View>}
        {gif.active && <InlineGifPanel gif={gif} left={left + pageInset} right={right + pageInset} bottom={dockHeight + 4}
          choose={chooseGif} cancel={() => edit('')} />}
        {/* Keep the draft mounted and measured. A multi-line draft or a reply
            must not resize the inverted list when the toolbar takes over. */}
        <Animated.View ref={dock} pointerEvents={picks ? 'none' : 'box-none'} accessibilityElementsHidden={!!picks}
          importantForAccessibility={picks ? 'no-hide-descendants' : 'auto'} style={[s.dock, mode.restore, searching && s.searchDock, flight && s.sendingDock, { paddingBottom: bottom }]}
          onLayout={event => setDockHeight(event.nativeEvent.layout.height)}>
          <View style={protectedArea}><LiveLocationBanner contacts={contacts} peer={peer} /></View>
          {searching ? <View style={protectedArea}><SearchDock session={session} /></View>
          : writable ? (
            <>
              <View style={rail ? protectedArea : s.column}>
                {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
                {botRecording && <Text style={s.notice}>{botVoiceNotice(contact)}</Text>}
                {stalePhoto ? <Text style={s.notice}>Bot access changed. Remove the photo and attach it again.</Text>
                : contact.bot && (draft.active || slots.length > 0) && <Text style={s.notice}>
                  {allowPhotos ? `Photos go to ${contact.name}.` : 'Remove the photo to send a text message.'}
                </Text>}
                {botTarget?.bot && <Text style={s.notice}>{botTarget.bot.status === 'paused' ? botTarget.name + ' is paused.'
                  : botTarget.bot.status === 'new' ? botTarget.name + ' hasn’t connected yet.'
                  : botTarget.name + ' receives this text. ' + botTarget.bot.operator + ' may process it outside Pepper.'}</Text>}
                {gifMode && (!chat.canSendVideos || photos.length > 0) && <Text style={s.notice}>
                  {photos.length ? 'Remove attachments to send a GIF.' : 'Update your node to send GIFs.'}
                </Text>}
                {editing && connection === 'offline' && <Text style={s.notice}>Reconnect to save changes.</Text>}
                {!editing && reply && <ReplyBar ref={replyBar} item={reply} name={replyName} thumbnail={replyThumbnail}
                  openPhoto={openQuotedPhoto} cancel={() => setReply(undefined)} />}
              </View>
              <ComposerGesture scrollDraft={scrollDraft} releasing={extraHeight > 0}>
                <View style={[s.compose, !rail && s.column, leading && s.leading, composerInsets]}>
                  <View style={[s.editor, leading && s.leading,
                    expandEditor && (leading ? { marginLeft: -capsuleSpace } : { marginRight: -capsuleSpace })]}>
                    {editing ? <IconButton compact testID="cancel-edit" label="Cancel edit" name="xmark" disabled={editing.saving} onPress={cancelEdit} />
                      : file.active ? <IconButton compact label={file.pending?.kind === 'voice' ? 'Cancel recording' : 'Remove attachment'}
                        testID="cancel-attachment" name={file.pending?.kind === 'voice' || file.ready?.kind === 'voice' ? 'trash' : 'xmark'}
                        onPress={() => { file.discard(); setError(''); }} />
                      : allowPhotos && <IconButton compact testID="attach-photo" label={allowMedia && (chat.canSendVideos || chat.sendAttachment)
                        ? activeTray ? 'Close attachments' : 'Add attachment'
                        : activeTray ? 'Close photos' : 'Add photo'}
                      name="plus" disabled={gifMode || (!activeTray && (exporting || draft.original || (!!contact.bot && slots.length > 0)))}
                      iconStyle={addStyle} onPress={() => { if (showPanel) botPanel.finish(); draft.toggle(); }} />}
                    <View style={s.field}>
                      <View pointerEvents="none" style={[s.fieldSurface, { top: -extraHeight }, action && !expandEditor && (leading ? { left: -capsuleSpace } : { right: -capsuleSpace })]}>
                        {/* The launch height must be correct on the React commit,
                            before the first UI-thread frame. */}
                        {surfaceProgress && <Animated.View style={surfaceInset} />}
                        <View style={{ flex: 1 }}>
                          <ControlSurface radius={20} fallback={color.surface} />
                        </View>
                      </View>
                      {linkPreview.href && <ComposerLinkPreview ref={linkFrame} key={linkPreview.href}
                        card={linkPreview.card} dismiss={linkPreview.dismiss} color={color}
                        compact={!!reply || scrollDraft || activeTray} reduceMotion={reduceMotion} />}
                      {editing && <View style={s.editHeader}>
                        <SymbolView name="pencil" size={15} tintColor={color.primary} />
                        <Text style={s.editLabel}>{editing.saving ? 'Saving…' : editCaption ? 'Edit caption' : 'Edit message'}</Text>
                      </View>}
                      {transcriptChoice && <Pressable accessibilityRole="button" testID="voice-transcript-choice"
                        style={({ pressed }) => [s.transcriptChoice, pressed && base.pressed]} onPress={transcriptChoice.open}>
                        <Text style={{ color: color.primary, fontSize: 14, fontWeight: '600', textAlign: 'center' }}>{transcriptChoice.label}</Text>
                      </Pressable>}
                      {!editing && file.ready && <View ref={thumbnail} collapsable={false}>
                        <DraftAttachment attachment={file.ready} />
                      </View>}
                      {file.pending && (file.pending.started
                        ? <RecordingBar started={file.pending.started} pausedAt={file.pending.pausedAt}
                          busy={!!(file.pending.stopping || file.pending.changing)} toggle={file.toggle} />
                        : <Text style={[base.copy, s.preparing]}>{file.pending.kind === 'voice' ? 'Starting…' : 'Opening file…'}</Text>)}
                      {!editing && !file.active && <PhotoStrip key={draft.reset} photos={photos} slots={slots}
                        canSendOriginal={canSendOriginal} exporting={exporting}
                        canSendMotionPhotos={canSendMotionPhotos}
                        toggleMotion={pick => { draft.toggleMotion(pick); setError(''); }}
                        changeQuality={(ids, choice) => { draft.changeQuality(ids, choice); setError(''); }}
                        flightIndex={flightIndex} thumbnail={thumbnail} remove={draft.remove} setPreviewing={draft.setPreviewing} />}
                      <View style={[s.inputRow, expandEditor && (leading ? { marginLeft: capsuleSpace } : { marginRight: capsuleSpace }),
                        (!!file.pending || botRecording) && !text && { display: 'none' }]} ref={field} collapsable={false} onLayout={event => {
                        const height = event.nativeEvent.layout.height;
                        if (height && !text && !idleHeight) setIdleHeight(height);
                        // Only a full-height draft needs its own vertical pan.
                        setScrollDraft(height >= message.input.maxHeight);
                      }}>
                        {gif.active && text.length === 5 && <Text pointerEvents="none" accessible={false} numberOfLines={1}
                          style={[message.type, s.gifHint, { color: systemPlaceholder ?? color.text + '66' }]}>
                          <Text style={{ color: 'transparent' }}>{text}</Text> Search GIFs
                        </Text>}
                        {measureReplacement && <Text accessible={false} accessibilityElementsHidden pointerEvents="none"
                          style={[message.type, message.input, s.hidden]}>{attributed ?? text}</Text>}
                        <TextInput ref={input} testID="composer" accessibilityLabel={editing ? 'Edit message' : gifMode ? 'Search GIFs' : 'Message'}
                          multiline submitBehavior={gifMode ? 'submit' : 'newline'}
                          onKeyPress={Platform.OS === 'ios' || dismissCall || (!viewingPhoto && (gifMode || menu || emojis)) ? ({ nativeEvent: { key } }) => {
                            submitted.current?.press(key);
                            if (key !== 'Escape') return;
                            if (dismissCall) dismissCall();
                            else if (!viewingPhoto && (gifMode || menu || emojis)) {
                              if (gifMode) edit('');
                              else setCaret(undefined);
                            }
                          } : undefined}
                          onFocus={() => {
                            // UIKit establishes its insertion point on first focus, after mount.
                            if (firstFocus.current && !editing && text && Platform.OS === 'ios') {
                              input.current?.setSelection(text.length, text.length);
                            }
                            firstFocus.current = false;
                            setInputFocused(true);
                            if (showPanel) botPanel.typing();
                            draft.focus();
                          }}
                          onSelectionChange={covered ? undefined : ({ nativeEvent }) => {
                            // During send, changeText already mapped this native range into the new draft.
                            if (!submitted.current) updateSelection(nativeEvent.selection);
                          }}
                          scrollEnabled={Platform.OS !== 'ios' || scrollDraft}
                          onScroll={Platform.OS === 'ios' ? event => { draftScroll.current = event.nativeEvent.contentOffset.y; } : undefined}
                          value={attributed ? undefined : text}
                          onChange={covered ? () => setLockText(true) : ({ nativeEvent }) => changeText(nativeEvent.text, nativeEvent.selection)}
                          onBlur={() => {
                            // Send can receive focus before its press handler runs.
                            if (!emoticon.current?.undo?.pending) emoticon.current = undefined;
                            writer.flush();
                            setInputFocused(false);
                            stopTyping();
                          }}
                          // caretHidden leaves UIKit with a zero caret rect until the next edit.
                          selectionColor={!text && flight?.from.glass ? 'transparent' : undefined}
                          textBreakStrategy="simple" style={[message.type, message.input,
                            measureReplacement && StyleSheet.absoluteFill, !text && { maxHeight: idleHeight }]}
                          placeholder={editCaption || (!editing && (file.ready || slots.length > 0)) ? 'Caption' : 'Message'}
                          placeholderTextColor={flight ? 'transparent' : systemPlaceholder ?? color.text + '66'}>{attributed}</TextInput>
                        {showShortcut && botPanel.shortcut}
                      </View>
                    </View>
                  </View>
                  {action}
                </View>
              </ComposerGesture>
            </>
          ) : <View style={protectedArea}><Text style={s.notice}>{unavailable || (contact?.deleted
            ? 'This account was deleted. You can still read your messages.'
            : 'You can no longer send messages in this chat.')}</Text></View>}
        </Animated.View>
        {picks && <Animated.View style={[s.sendingDock, protectedArea, { bottom }, mode.fade]}>
          <SelectionDock selection={picks} contact={contact} forward={() => onForward(picks.messages)}
            share={exportSelected} sharing={sharing} />
        </Animated.View>}
        {rail && railJump && <LatestControl {...railJump} enabled offset={offset} unread={chat.unreadByPeer?.[peer]}
          bottom={dockHeight} railRight={right + jumpInset} />}
        {android && !reduceMotion && (photos.length === 1 && !photos[0].image.kind && !draft.original
          ? <PhotoHandoff uri={photos[0].uri} />
          : flight?.photo && !flight.photo.album && !flight.message.image?.kind
            ? <PhotoHandoff uri={flight.photo.uri} sending={latestSend} /> : null)}
        {insertions.map((item, index) => <FlyingMessage key={item.key} item={item}
          newer={insertions.slice(index + 1).map(next => next.layout)} stage={stage} dock={dock} finish={finish} />)}
      </View>
      {bot && page && <View style={[StyleSheet.absoluteFill, protectedArea]}>
        <BotPage key={page.id} view={page} bot={bot} scope={account.id + '/' + peer} kit={tab ? kit : undefined}
          active={focused && !browsing && !covered && !preview} close={chatOnly} group={!!contact?.group} positions={positions} />
      </View>}
      </View>
      {/* App pages own keyboard avoidance. Keeping the hidden composer tray in
          the flex layout would reserve the keyboard height a second time. */}
      {!page && <Animated.View pointerEvents={draft.active || botPanel.active ? 'auto' : 'none'} style={[s.tray, draft.inset]}>
        {showPanel && bot ? <View style={protectedArea}>
          <BotKeyboard panel={botPanel} bot={bot} scope={account.id + '/' + peer} />
        </View> : draft.tray}
      </Animated.View>}
      {member && <MentionProfile person={member} groupId={contact?.group ? peer : undefined}
        close={() => setProfileId(undefined)} beforeProfile={beforeProfile} />}
      {contact && ((pickingLocation && writable && canShareLocation(contact)) || (point && mapped)) &&
        <LocationSheet person={contact} liveAllowed={writable && !!editMessage && connection === 'online' && !chat.checkingConnection}
          viewing={point && mapped ? { point, sender: mapped.sender === account.id ? account : groupAuthor(contact, mapped.sender) } : undefined}
          close={() => { setPickingLocation(false); setMapRef(undefined); }} sent={() => {
            setMapRef(undefined);
            setPickingLocation(false);
            sendHaptic();
            history.latest();
            list.current?.scrollToOffset({ offset: 0, animated: false });
          }} />}
      {forwarding && <ForwardSheet messages={forwarding} close={(result, forwarded) => {
        setForwarding(undefined);
        if (selection.active && forwarded) selection.cancel();
        setConfirmation(result);
      }} />}
    </View>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  confirmation: { position: 'absolute', zIndex: 10, alignItems: 'center', paddingHorizontal: 14 },
  receiptPill: { maxWidth: '100%', paddingHorizontal: 15, paddingVertical: 8, borderRadius: 18,
    backgroundColor: Platform.OS === 'ios' ? undefined : color.text },
  confirmed: { ...base.note, color: Platform.OS === 'ios' ? color.text : color.background, textAlign: 'center', fontWeight: '500' },
  // Let the oldest date clear the whole edge even with the title expanded.
  history: { paddingBottom: conversationHeaderInset },
  column: { alignSelf: 'center', width: '100%', maxWidth: maxColumn },
  suggestions: { position: 'absolute', top: 0, bottom: 0, width: '100%', zIndex: 1 },
  unreadStart: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
  unreadLine: { flex: 1, backgroundColor: color.primary, opacity: 0.4, height: StyleSheet.hairlineWidth },
  unreadLabel: { color: color.primary, fontWeight: '600', fontSize: 13 },
  latest: { position: 'absolute', right: jumpInset },
  row: { marginVertical: rowMargin, justifyContent: 'center' },
  alignEnd: { alignSelf: 'flex-end' },
  saving: { position: 'absolute', bottom: -4 },
  groupRow: { paddingLeft: authorGutter },
  author: { marginHorizontal: 13, marginTop: 7, fontWeight: '700', fontSize: 13 },
  photoAuthor: { marginBottom: 7 },
  afterAuthor: { marginTop: 2 },
  groupBody: { paddingTop: 2 },
  typing: { position: 'absolute', start: 0, bottom: rowMargin },
  highlight: { ...StyleSheet.absoluteFill, backgroundColor: color.primary + '3D' },
  mediaMatch: { ...StyleSheet.absoluteFill, backgroundColor: 'transparent', borderColor: color.primary, borderWidth: 2 },
  hidden: { opacity: 0 },
  clock: { position: 'absolute', right: 0, fontSize: 12, fontVariant: ['tabular-nums'], color: color.muted, textAlign: 'right' },
  receipt: { alignSelf: 'flex-end', marginRight: 5, marginVertical: receiptMargin, minHeight: receiptMinHeight, justifyContent: 'center' },
  receiptText: { fontSize: 12, fontWeight: '500', color: color.muted },
  readLabel: { fontWeight: '600' },
  readTime: { fontWeight: '400', fontVariant: ['tabular-nums'] },
  incomingNote: { alignSelf: 'flex-start', marginLeft: 5 },
  retry: { flexDirection: 'row', alignSelf: 'flex-end', gap: 6, alignItems: 'center', minHeight: 44 },
  headerClearance: { flexGrow: 1 },
  empty: { flex: 1, paddingHorizontal: 25, gap: 10 },
  greeting: { ...base.title, marginTop: 7, fontSize: 22, textAlign: 'center', letterSpacing: -0.4 },
  hint: { ...base.copy, textAlign: 'center', maxWidth: 280 },
  botNotice: { alignSelf: 'center', padding: 12 },
  clipRow: { overflow: 'hidden' },
  measuring: { position: 'absolute', left: 0, right: 0, top: 0 },
  sendingDock: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  dock: { zIndex: 2, flexShrink: 0 },
  // The inverted list extends under this dock, including the safe area.
  // Keep the count legible and the results page opaque down to the edge.
  searchDock: { backgroundColor: color.background },
  error: { ...base.copy, color: color.error, textAlign: 'center', padding: 8,
    marginHorizontal: 14, backgroundColor: color.panel, borderRadius: 16 },
  notice: { ...base.note, color: color.warning, textAlign: 'center', padding: 10,
    marginHorizontal: 14, marginVertical: 4, backgroundColor: color.panel, borderRadius: 16 },
  composerGesture: { zIndex: 2, flexGrow: 0, flexShrink: 0 },
  media: { overflow: 'hidden' },
  albumCaption: { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  bareMedia: { backgroundColor: 'transparent' },
  photoQuote: { paddingBottom: 7 },
  tray: { overflow: 'hidden' },
  actionLeft: { alignItems: 'flex-end', marginRight: -actionOverlap },
  actionRight: { alignItems: 'flex-start', marginLeft: -actionOverlap },
  capsule: { ...base.center, width: android ? 32 : capsuleSpace, height: android ? 32 : 28, borderRadius: android ? 16 : 14 },
  compose: { zIndex: 2, flexDirection: 'row', alignItems: 'flex-end', paddingVertical: composerPadding },
  editor: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  editHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, paddingTop: 9, gap: 5 },
  editLabel: { fontSize: 13, fontWeight: '600', color: color.primary },
  inputRow: { flexDirection: 'row' },
  preparing: { paddingHorizontal: 13, paddingVertical: 9 },
  gifHint: { position: 'absolute', top: 9, left: 13, right: 13 },
  leading: { flexDirection: 'row-reverse' },
  transcriptChoice: { minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center', paddingHorizontal: 12 },
  field: { flex: 1, marginVertical: (actionSize - 39) / 2 },
  fieldSurface: { ...StyleSheet.absoluteFill,
    ...(android && { borderRadius: 20, boxShadow: `0 2px 10px ${color.onlineRing}24` }) },
}));
