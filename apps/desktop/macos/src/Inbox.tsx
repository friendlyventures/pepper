import { appRoute } from '../../shared/botSurfaces';
import type { SearchActions } from '../../shared/searchActions';
import { pendingRequests, requestRowHeight, requestRowKey, withRequests, type RequestRow } from '../../shared/incoming';
import { botSearchHit } from '../../shared/botContacts';
import { CallChooser, PresentCall } from './CallChooser';
import { type CallPrompt, CallAudio, CallTranscript, useCalls, useCallShell } from '../../shared/useCalls';
import { callStripHeight } from '../../shared/callDisplay';
import { CallHistory, HistoryList, VoiceCall } from './Calls';
import { stopVoicePreview } from './AttachmentRow';
import { stopPlayback } from './attachmentIO';
import { usePepperNews, type NewsPost } from '../../../mobile/usePepperNews';
import { newsLabel, newsRowKey, newsTitle, withNews, type NewsRow } from '../../shared/news';
import { NewsAvatar } from '../../../mobile/NewsAvatar';
import { News } from './News';
import { useSidebarStatus } from '../../shared/sidebarStatus';
import { ConnectionHint } from './ConnectionHint';
import { DismissQuickAdd } from '../../../mobile/screens/QuickAdd';
import { BotDialogHost } from './BotMenu';
import { BotBack } from '../../shared/native/Bots';
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { searchCopy } from '../../shared/messageCopy';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Clipboard, DeviceEventEmitter, FlatList, NativeModules, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { NodeUpdateControls } from '../../../mobile/screens/NodeUpdateControls';
import { AnimationVisible } from '../../../mobile/animationVisibility';
import { desktopNodeUpdate } from '../../shared/nodeUpdate';
import { SignInEntry, SignInMessage } from '../../../mobile/SignInMessage';
import { noticeRadius } from '../../../mobile/SystemNotice';
import { useSignInMessage } from '../../../mobile/useSignInMessage';
import { inConversation } from '../../../mobile/mediaGallery';
import { mentionMember } from '../../../mobile/mentions';
import { MentionCard, MentionProfile } from './Mentions';
import { discardDraft } from './attachmentIO';
import { reportUpdateWork } from './updateGuard';
import { discardDesktopMedia } from '../../shared/desktopMedia';
import { DraftQuality, type QualityChoice, type QualityRequest } from './DraftQuality';
import { inboxContentAt, groupMemberProfile, isGroupId } from '../../../mobile/groups';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { useChat } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import type { Message, Person } from '../../../mobile/model';
import { OnlineDot } from '../../../mobile/OnlineDot';
import { isLightPalette } from '../../../mobile/appearance';
import { pinShadow } from '../../../mobile/pinShadow';
import { pinTint } from '../../shared/avatar';
import { SendingClock } from '../../../mobile/SendingClock';
import { PinnedPreview } from '../../../mobile/PinnedPreview';
import type { ReceiptInfo } from '../../../mobile/receipt';
import { useChatTimestamp } from '../../../mobile/useChatTimestamp';
import { sharedKinds, type SharedKind } from '../../../mobile/sharedMedia';
import { TypingPreview } from '../../../mobile/TypingPreview';
import { searchFilters, searchLabel, useChatSearch, type SearchFilter, type SearchResult } from '../../../mobile/useChatSearch';
import { foldSearch } from '../../../mobile/searchIndex';
import { useConversationSearch } from '../../../mobile/useConversationSearch';
import { ChatProfile, ProfilePreview, SharedMediaPage } from './ChatProfile';
import { useClipSession } from './Clips';
import { Conversation, PortraitProfile, type ConversationHandle, type Draft, type ReadingPosition } from './Conversation';
import { ForwardSheet } from './ForwardSheet';
import { Glass, GlassButton } from './Glass';
import { GroupDetails, GroupPicker } from './GroupPanels';
import { emptyNotice } from '../../shared/transcript';
import { inboxChats, inboxRow } from '../../shared/inbox';
import { chatListKey, createChatListCursor } from '../../shared/chatListKeys';
import { type MenuDestination, useMenuVisit } from '../../shared/useMenuVisit';
import { accountNavigation, type AccountPanel, chatSearchBar, inboxFilters, inboxSearchBar, filterLayout, inboxLayout, inboxWidthChanged, pinGrid,
  railWidth, rowHeight, searchRowHeight, sidebarWidth, splitSidebar, windowMode } from '../../shared/inboxLayout';
import { ComposeSheet, PanelHeader } from './PanelHeader';
import { isSettingsSection, settingsTitles } from '../../../mobile/settingsSections';
import { Contacts, InvitationSettings, Profile, Settings, type ProfileHandle } from './Panels';
import { InvitationCreated, useInvitationToast } from '../../shared/InvitationActions';
import { PaneStack } from './PaneStack';
import { PinGrid, type PinMove } from './PinGrid';
import { pinKeyTarget } from '../../shared/pinOrder';
import { QuickSwitcher } from './QuickSwitcher';
import { OpenLocation, useLocationViewer, useLocationWindow } from '../../shared/useLocationViewer';
import { LocationViewer } from './Location';
import { visitChat } from '../../shared/quickSwitcher';
import { useQuickFade } from '../../shared/useQuickFade';
import { Avatar, Button, Field, focusMacControl, Glyph, MacPressable, Mark, MenuAnchor, Note, OverlayScroller, s, TitleBarHeight, useColors } from './ui';
import { MenuButton, SidebarMenu } from './SidebarMenu';

type MemberPanel = { member: string; parent: 'details' | null; kind?: SharedKind };
const isMember = (panel: Panel): panel is MemberPanel => panel !== null && typeof panel === 'object';
type Panel = 'requests' | 'news' | MemberPanel | 'contacts' | AccountPanel | 'details' | 'addMembers' | SharedKind | null;
function isCategory(panel: Panel): panel is SharedKind {
  return sharedKinds.some(kind => kind === panel);
}
const headingHeight = 24;

function inboxRowFrame(index: number, gridHeight: number, requests: boolean, heading = -1) {
  const requestIndex = requests ? (gridHeight ? 1 : 0) : -1;
  return {
    index,
    length: !index && gridHeight ? gridHeight : index === requestIndex ? requestRowHeight :
      rowHeight + (index === heading ? headingHeight : 0),
    offset: index * rowHeight + (index && gridHeight ? gridHeight - rowHeight : 0) +
      (requestIndex >= 0 && index > requestIndex ? requestRowHeight - rowHeight : 0) +
      (heading >= 0 && index > heading ? headingHeight : 0),
  };
}

type InboxRow = RequestRow | NewsRow | SearchResult | { key: string; tiles: Person[] };
// RN macOS treats unspecified modifiers as wildcards. Keep modified arrows
// available to AppKit for text selection and previous/next chat shortcuts.
const plainKeys = (keys: string[]) => keys.map(key => ({
  key, metaKey: false, altKey: false, ctrlKey: false, shiftKey: false,
}));
const resultKeys = plainKeys(['ArrowDown', 'ArrowUp']);
const listKeys = [...resultKeys, ...plainKeys(['j', 'k', 'Enter'])];
const pinKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map(key => ({
  key, metaKey: true, altKey: false, ctrlKey: false, shiftKey: true,
}));

function Receipt({ status, doubleCheck, active, reduced }: ReceiptInfo & { active: boolean; reduced: boolean }) {
  const c = useColors();
  if (status === 'failed') return <Glyph name="exclamationmark.circle.fill" size={13} color={c.error} />;
  if (status === 'queued') return <SendingClock size={12} color={c.muted} reduced={reduced} />;
  const name = status === 'read' ? 'checkmark.circle.fill' : 'checkmark.circle';
  return <View style={{ flexDirection: 'row' }}>
    <Glyph name={name} size={14} color={c.muted} />
    {doubleCheck &&
      <View style={{ marginLeft: -6, borderRadius: 7, backgroundColor: active ? c.selection : c.panel }}>
        <Glyph name={name} size={14} color={c.muted} />
      </View>}
  </View>;
}

function Badge({ count, rail, quiet }: { count: number; rail?: boolean; quiet?: boolean }) {
  const c = useColors();
  if (!count) return null;
  return <View style={[s.center, { backgroundColor: quiet ? c.muted : c.primary, paddingHorizontal: 5, minWidth: 18,
    height: 18, borderRadius: 9 }, rail && { position: 'absolute', bottom: 2, right: 3 }]}>
    <Text style={[s.tiny, { color: quiet ? c.background : c.onPrimary, fontWeight: '600' }]}>{count > 99 ? '99+' : count}</Text>
  </View>;
}

function RequestsRow({ item, rail, active, select, onFocus }: {
  item: RequestRow; rail: boolean; active: boolean; select: () => void; onFocus?: () => void;
}) {
  const c = useColors();
  return <MacPressable focusable onFocus={onFocus} accessibilityRole="button" accessibilityState={{ selected: active }}
    accessibilityLabel={item.label} onPress={select} highlight={active ? undefined : c.surface}
    style={[s.row, { backgroundColor: active ? c.selection : 'transparent', height: requestRowHeight,
      gap: 10, borderRadius: 10, paddingHorizontal: 6, cursor: 'pointer' }, rail && s.center]}>
    <View style={[s.center, { width: 44 }]}><Glyph name="person.2.badge.plus" size={21} color={c.primary} /></View>
    {!rail && <Text style={[s.name, s.fill, { color: c.text }]} numberOfLines={1}>Requests</Text>}
    <Badge count={item.requestCount} rail={rail} />
    {!rail && <Glyph name="chevron.right" size={13} color={c.muted} />}
  </MacPressable>;
}

function ChannelRow({ post, unread, rail, active, select, onFocus }: {
  post: NewsPost; unread: number; rail: boolean; active: boolean; select: () => void; onFocus?: () => void;
}) {
  const c = useColors();
  const timestamp = useChatTimestamp();
  return <MacPressable focusable onFocus={onFocus} accessibilityRole="button" accessibilityState={{ selected: active }}
    accessibilityLabel={newsLabel(post, unread)} onPress={select} highlight={active ? undefined : c.surface}
    style={[s.row, { backgroundColor: active ? c.selection : 'transparent', height: rowHeight,
      gap: 10, borderRadius: 10, paddingHorizontal: 6, cursor: 'pointer' }, rail && s.center]}>
    <NewsAvatar size={44} />
    {rail ? <Badge count={unread} rail /> : <View style={[s.fill, { gap: 5 }]}>
      <View style={[s.row, { gap: 4 }]}>
        <View style={[s.fill, s.row, { gap: 4 }]}>
          <Text style={[s.name, { flexShrink: 1, color: c.text }]} numberOfLines={1}>{newsTitle}</Text>
          <Glyph name="checkmark.seal.fill" color={c.primary} size={15} />
        </View>
        <Text style={[s.note, { color: c.muted }]}>{timestamp(post.publishedAt)}</Text>
      </View>
      <View style={[s.row, { height: 18 }]}>
        <Text style={[s.fill, { fontSize: 13, color: c.muted }]} numberOfLines={1}>{post.title} · {post.body}</Text>
        <Badge count={unread} />
      </View>
    </View>}
  </MacPressable>;
}

function ChatRow({ person, last, active, rail, select, tile, reduced, gridShift = 0, reorder, searching, onFocus }: {
  person: Person; last?: Message; active: boolean; rail: boolean; select: () => void;
  tile?: ReturnType<typeof pinGrid>; gridShift?: number; reduced: boolean; reorder?: PinMove; searching?: boolean; onFocus?: () => void;
}) {
  const c = useColors();
  const chat = useChat();
  const { setPinned, mutedUntil, setMutedUntil } = chat;
  const timestamp = useChatTimestamp();
  const contentAt = inboxContentAt(chat, person.id, last);
  const time = contentAt ? timestamp(contentAt) : undefined;
  const { present, isPinned, pinnedRow, unread, writing, pin, outgoing, draft, preview, label, caption } =
    inboxRow(chat, person, last, rail, !!tile, time, searching);
  const menuId = 'chat-menu:' + React.useId();
  const mute = useMemo(() => chatMuteMenu({ mutedUntil, setMutedUntil }, person), [mutedUntil, setMutedUntil, person]);
  const muteChoices = useMemo(() => mute?.choices.map(choice => choice.label), [mute]);
  const menuOptions = { menuId, peer: person.id, gridShift, ...(setPinned && { pinned: isPinned }),
    muteChoices, muteStatus: mute?.status };
  const action = isPinned ? 'Unpin chat' : 'Pin chat';
  function apply(choice?: string) {
    if (choice === 'pin' || choice === 'unpin') setPinned?.(person.id, choice === 'pin');
    else mute?.choices.find(item => item.label === choice)?.run();
  }
  const pinnedTile = !!tile || (rail && isPinned);
  const shadow = tile && pinShadow(tile.size, isLightPalette(c), pinTint(person, c));
  const unreadDot = pinnedTile && unread > 0 &&
    <View style={[{ width: 11, height: 11, borderRadius: 5.5, backgroundColor: mute?.muted ? c.muted : c.primary },
      rail && { position: 'absolute', bottom: 5, right: 5 }]} />;
  const menuEnabled = (!!setPinned || !!mute) && !person.deleted;
  const mutedBell = mute?.muted && <Glyph name="bell.slash.fill" size={12} color={c.muted} />;
  return <MacPressable accessibilityRole="button" accessibilityState={{ selected: active }} focusable onFocus={onFocus}
    {...(menuEnabled && {
      testID: menuId,
      accessibilityHint: reorder && 'Use Command-Shift and an arrow key to move this pin.',
      accessibilityActions: [...(setPinned ? [{ name: action }] : []),
        ...(muteChoices ?? []).map(name => ({ name })),
        ...(reorder && reorder.index > 0 ? [{ name: 'Move pin earlier' }] : []),
        ...(reorder && reorder.index < reorder.count - 1 ? [{ name: 'Move pin later' }] : [])],
      onAccessibilityAction: ({ nativeEvent: { actionName } }) => {
        if (actionName === action) setPinned?.(person.id, !isPinned);
        else if (actionName === 'Move pin earlier') reorder?.move(reorder.index - 1);
        else if (actionName === 'Move pin later') reorder?.move(reorder.index + 1);
        else apply(actionName);
      },
      keyDownEvents: [{ key: 'F10', shiftKey: true }, ...(reorder ? pinKeys : [])],
      onKeyDown: ({ nativeEvent }) => {
        if (nativeEvent.shiftKey && nativeEvent.key === 'F10') void NativeModules.MessageMenu.show(menuOptions).then(apply);
        else if (reorder && nativeEvent.shiftKey && nativeEvent.metaKey) {
          reorder.move(pinKeyTarget(reorder.index, nativeEvent.key, reorder.columns, reorder.count));
        }
      },
    })}
    accessibilityLabel={[label, person.bot && 'Bot', mute?.muted && mute.status].filter(Boolean).join(', ')} onPress={select} highlight={active ? undefined : c.surface}
    style={[s.row, { backgroundColor: active ? c.selection : pinnedRow ? c.text + '09' : 'transparent',
      height: rowHeight, gap: 10, borderRadius: 10, paddingHorizontal: 6, cursor: 'pointer' }, rail && s.center,
      tile && { width: tile.stride, height: tile.height, flexDirection: 'column', gap: 5, justifyContent: 'center' }]}>
    {menuEnabled && <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }}
      menuOptions={menuOptions} onMessageAction={({ nativeEvent }) => apply(nativeEvent.action)} />}
    <View>
      {tile && shadow && <>
        <View pointerEvents="none" style={{ position: 'absolute', inset: shadow.inset,
          borderRadius: tile.size / 2 - shadow.inset, backgroundColor: c.panel, shadowColor: shadow.color,
          shadowOffset: { width: 0, height: shadow.offset }, shadowOpacity: shadow.opacity, shadowRadius: shadow.radius }} />
        <View pointerEvents="none" style={{ ...StyleSheet.absoluteFillObject, borderRadius: tile.size / 2, backgroundColor: c.panel }} />
      </>}
      <Avatar person={person} size={tile?.size ?? 44} />
      <OnlineDot size={tile?.size ?? 44} online={present} rail={rail} reduceMotion={reduced}
        colors={c} background={active ? c.selection : c.panel} />
      {pin && <PinnedPreview preview={pin} size={tile?.size ?? 44} stride={tile?.stride} frame={c.panel} reduced={reduced} />}
    </View>
    {tile ? <View style={[s.row, { gap: 4, maxWidth: '100%', height: 18 }]}>
      {unreadDot}
      <Text numberOfLines={1} style={[s.note, { color: active ? c.text : c.muted, fontWeight: unread > 0 ? '600' : '400', flexShrink: 1 }]}>
        {caption}
      </Text>
      {mutedBell}
    </View> : rail ? <>
      {isPinned && <View style={[{ position: 'absolute', top: 3 }, pin ? { start: 2 } : { end: 2 }]}>
        <Glyph name="pin.fill" size={11} color={c.primary} />
      </View>}
      {mutedBell && <View pointerEvents="none" style={[s.center, { position: 'absolute', bottom: 3, start: 3,
        width: 17, height: 17, borderRadius: 9, backgroundColor: active ? c.selection : c.panel }]}>{mutedBell}</View>}
      {isPinned ? unreadDot : <Badge count={unread} rail quiet={mute?.muted} />}
    </> : <View style={[s.fill, { gap: 5 }]}>
      <View style={[s.row, { gap: 4 }]}>
        {person.group && <Glyph name="person.2.fill" size={14} color={c.muted} />}
        <Text style={[s.name, { color: c.text, flexShrink: 1 }]} numberOfLines={1}>{person.name}</Text>
        {mutedBell}
        <View style={s.fill} />
        {time && <Text style={[s.note, { color: c.muted }]}>{time}</Text>}
      </View>
      <View style={[s.row, { height: 18 }]}>
        {writing ? <TypingPreview color={c.primary} fontSize={13} reduced={reduced} /> :
          <Text style={[s.fill, { fontSize: 13, color: c.muted }]} numberOfLines={1}>
            {draft && <Text style={{ color: c.primary, fontWeight: '600' }}>Draft: </Text>}{preview}
          </Text>}
        {unread ? <Badge count={unread} quiet={mute?.muted} /> : outgoing && <Receipt {...outgoing} active={active} reduced={reduced} />}
        {pinnedRow && !unread && <Glyph name="pin.fill" size={12} color={c.muted} />}
      </View>
    </View>}
  </MacPressable>;
}

function SearchRow({ hit, active, select, actions }: { actions?: SearchActions; hit: SearchResult; active: boolean; select?: () => void }) {
  const c = useColors();
  const timestamp = useChatTimestamp();
  const { person, title, message, snippet, match } = hit;
  const bot = botSearchHit(person, message);
  const date = message && timestamp(message.createdAt);
  const menuId = 'chat-menu:search:' + React.useId();
  const options = message && actions?.options(message);
  // Global hits have no conversation actions. Copy the underlying message
  // only while the result is current, never the shortened search snippet.
  const target = select && message ? searchCopy(message) : undefined;
  const enabled = !!target || (options && Object.values(options).some(Boolean));
  const menuOptions = { ...options, caption: !!(message?.image || message?.attachment), menuId,
    copy: !!target?.copyText, copyLink: !!target?.copyLink, searchResult: true };
  function apply(action?: string) {
    if (target?.copyText && action === 'copy') Clipboard.setString(target.copyText);
    if (target?.copyLink && action === 'copyLink') Clipboard.setString(target.copyLink);
    if (message) actions?.choose(message, action);
  }
  return <MacPressable accessibilityRole="button" accessibilityState={{ selected: active }}
    {...(enabled && {
      testID: menuId, focusable: true, keyDownEvents: [{ key: 'F10', shiftKey: true }],
      onKeyDown: ({ nativeEvent }) => {
        if (nativeEvent.shiftKey && nativeEvent.key === 'F10') void NativeModules.MessageMenu.show(menuOptions).then(apply);
      },
    })}
    accessibilityLabel={[title, bot && 'Bot', date, snippet].filter(Boolean).join(', ')}
    onPress={select} highlight={active ? undefined : c.surface}
    style={[s.row, { height: rowHeight, borderRadius: 10, paddingHorizontal: 6, gap: 10,
      cursor: 'pointer', backgroundColor: active ? c.selection : 'transparent' }]}>
    {enabled && <MenuAnchor style={{ position: 'absolute', width: 0, height: 0 }}
      menuOptions={menuOptions} onMessageAction={({ nativeEvent }) => apply(nativeEvent.action)} />}
    <Avatar person={person} size={40} />
    <View style={[s.fill, { gap: 2 }]}>
      <View style={[s.row, { gap: 4 }]}>
        {person.group && <Glyph name="person.2.fill" size={13} color={c.muted} />}
        <Text style={[s.fill, s.name, { color: c.text }]} numberOfLines={1}>{title}</Text>
        {date && <Text style={[s.note, { color: c.muted }]}>{date}</Text>}
      </View>
      <Text style={{ fontSize: 13, lineHeight: 16, color: c.muted }} numberOfLines={message ? 2 : 1}>
        {match ? <>{snippet.slice(0, match[0])}<Text style={{ color: c.primary, fontWeight: '600' }}>
          {snippet.slice(...match)}</Text>{snippet.slice(match[1])}</> : snippet}
      </Text>
    </View>
  </MacPressable>;
}

async function releasePlayback() {
  stopVoicePreview();
  await stopPlayback();
}

// Reserve a full viewport after the search row, even in an empty inbox.
// Offset the header into the extra padding so long lists have no trailing gap.
function InboxList({ headerHeight, ...props }: React.ComponentPropsWithRef<typeof FlatList<InboxRow>> & {
  headerHeight: number;
}) {
  const [positioned, setPositioned] = useState(!headerHeight);
  return <FlatList {...props} style={{ opacity: positioned ? 1 : 0 }}
    onLayout={e => {
      props.onLayout?.(e);
      // AppKit applies the scroll command after the mount transaction.
      if (!positioned) requestAnimationFrame(() => setPositioned(true));
    }}
    ListHeaderComponentStyle={headerHeight ? { marginTop: -headerHeight } : undefined}
    contentContainerStyle={[{ paddingHorizontal: 6 }, !!headerHeight && {
      boxSizing: 'content-box', minHeight: '100%', paddingTop: headerHeight,
    }]} />;
}

// The idle control scrolls with the pins. Once invoked, keep one AppKit
// editor in the title row while results, filters and selection change.
function InboxSearchHeader({ active, reduced, heading, field, close }: {
  active: boolean; reduced: boolean; heading: React.ReactNode; field: React.ReactNode;
  close: () => void;
}) {
  const c = useColors();
  const { height, heading: travel, gap, duration } = inboxSearchBar;
  const [progress] = useState(() => new Animated.Value(active ? 1 : 0));
  useLayoutEffect(() => {
    const toValue = active ? 1 : 0;
    if (reduced) return progress.setValue(toValue);
    const animation = Animated.timing(progress, { toValue, duration, easing: Easing.out(Easing.cubic),
      useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [active, reduced, progress, duration]);
  const slide = (start: number, end: number) =>
    progress.interpolate({ inputRange: [0, 1], outputRange: [start, end] });
  return <View style={{ paddingTop: gap, height: active ? height + 2 * gap : travel + gap, overflow: 'hidden' }}>
    <Animated.View pointerEvents={active ? 'none' : 'auto'} accessibilityElementsHidden={active}
      style={{ height: slide(travel, 0), justifyContent: 'center', opacity: slide(1, 0), overflow: 'hidden' }}>
      <View style={[s.row, { height: travel, paddingBottom: gap, paddingHorizontal: 12 }]}>{heading}</View>
    </Animated.View>
    {active && <View style={[s.row, { paddingHorizontal: 12, paddingBottom: gap, gap: 0 }]}>
      {field}
      <Animated.View style={{ width: slide(0, height + gap), opacity: progress, overflow: 'hidden' }}>
        <GlassButton label="Close search" onPress={close} radius={height / 2}
          enableFocusRing={false} style={{ marginLeft: gap, width: height, height }}>
          <Glyph name="xmark" color={c.primary} size={15} />
        </GlassButton>
      </Animated.View>
    </View>}
  </View>;
}

export function Inbox({ focused, invitation, dismiss }: {
  focused: boolean; invitation: Invitation | null; dismiss: () => void;
}) {
  const c = useColors();
  const titleBar = useContext(TitleBarHeight);
  const animationVisible = useContext(AnimationVisible);
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let live = true;
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduced(value); }, () => {});
    return () => { live = false; sub.remove(); };
  }, []);
  const chat = useChat();
  const news = usePepperNews();
  const status = useSidebarStatus(chat);
  const signIn = useSignInMessage(chat.adminSignIn, focused);
  const signInEntry = {
    show: signIn.show, dismiss: signIn.dismiss, color: c,
    surface: <Glass pointerEvents="none" radius={noticeRadius} style={StyleSheet.absoluteFill} />,
    closeIcon: <Glyph name="xmark" color={c.muted} size={14} />,
  };
  useLayoutEffect(() => {
    if (!signIn.message && !chat.nodeUpdates?.visible) return;
    const prior = TextInput.State.currentlyFocusedInput();
    prior?.blur();
    return () => prior?.focus();
  }, [signIn.message, chat.nodeUpdates?.visible]);
  const { account, connection, contacts, messages, groups, endSession, notifications } = chat;
  useClipSession(account.id);
  const demo = connection === 'demo';
  const [windowWidth, setWindowWidth] = useState<number>();
  const measuredWidth = useRef<number>(undefined);
  const mode = windowWidth == null ? 'wide' : windowMode(windowWidth);
  const [hidden, setHidden] = useState(false);
  const [menu, setMenu] = useState<{ returning?: MenuDestination; restoreFocus: () => void; afterClose?: () => void } | null>(null);
  const { openHistory } = useCalls();
  const [callPrompt, present] = useState<CallPrompt>();
  const drawer = useMenuVisit(account.id);
  const [selected, setSelected] = useState<string | null>(() => demo ? contacts[0]?.id : null);
  const [destination, setDestination] = useState<import('../../shared/botSurfaces').BotDestination>();
  const [notificationVisit, setNotificationVisit] = useState<{ peer: string; at: number }>();
  const [compose, setCompose] = useState<'message' | 'group' | 'nestedGroup'>();
  const [closingGroup, setClosingGroup] = useState(false);
  const composing = !!compose || !!invitation;
  const dismissQuickAdd = useRef<(() => void) | undefined>(undefined);
  const dismissBotDialog = useRef<(() => void) | undefined>(undefined);
  const dismissCompose = useRef<(() => void) | null>(null);
  const panelBack = useRef<(() => void) | null>(null);
  const restoreCompose = useRef<(() => void) | undefined>(undefined);
  const [panel, setPanel] = useState<Panel>(null);
  useLayoutEffect(() => {
    if (panel === 'news' && !news.subscribed) setPanel(null);
  }, [panel, news.subscribed]);
  const [globalQuery, setQuery] = useState('');
  const [globalFilter, setFilter] = useState<SearchFilter>('all');
  const [preview, setPreview] = useState<boolean | string>(false);
  const showMention = useCallback((id: string) => {
    TextInput.State.currentlyFocusedInput()?.blur();
    setPreview(id);
  }, []);
  const [resultActions, setResultActions] = useState<SearchActions>();
  const [scope, setScope] = useState<string>();
  const [jump, setJump] = useState<{ peer: string; message: Message; media?: boolean }>();
  const [stale, setStale] = useState(false);
  const [searching, setSearching] = useState(false);
  const [expandedFilters, setExpandedFilters] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  // Back and Tab set the starting point for the next arrow. They should
  // never recenter the list or arm Return by themselves.
  const [highlight, setHighlight] = useState<string | null>(null);
  const listFocus = useRef<View>(null);
  // AppKit keeps the composer as first responder when scrolling or
  // clicking in the sidebar. Route Find to the pane being used.
  const chatsFocus = useRef(false);
  const [keyboardRow, setKeyboardRow] = useState<string>();
  const [revealChat, setRevealChat] = useState<string>();
  const railTop = useRef(0);
  const listTop = useRef(searchRowHeight);
  const [restoreRail, setRestoreRail] = useState(false);
  const [cursor] = useState(() => createChatListCursor(() => setKeyboardRow(undefined)));
  function focusRow(id: string) {
    // Native Tab focus has its own styling and Return action.
    cursor.clear();
    setHighlight(id);
  }
  const search = useRef<TextInput>(null);
  const list = useRef<FlatList<InboxRow>>(null);
  const conversation = useRef<ConversationHandle>(null);
  const [switching, setSwitching] = useState(false);
  const fade = useQuickFade(switching, reduced);
  const [switchID, setSwitchID] = useState(0);
  const visits = useRef<string[]>([]);
  const positions = useRef(new Map<string, ReadingPosition>());
  const switchInput = useRef<TextInput>(null);
  const switchSession = useRef<{ prior: ReturnType<typeof TextInput.State.currentlyFocusedInput> } | null>(null);
  const [forwarding, setForwarding] = useState<readonly Message[]>();
  const [quality, setQuality] = useState<QualityRequest>();
  const dismissQuality = useRef<() => void>(null);
  const screenKey = useRef<(key: string) => boolean>(null);
  function closeQuality(choice?: QualityChoice) {
    setQuality(undefined);
    if (quality) conversation.current?.finishQuality(quality, choice);
  }
  const dismissForward = useRef<() => void>(null);
  const [confirmation, setConfirmation] = useState('');
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => setConfirmation(''), 1800);
    return () => clearTimeout(timer);
  }, [confirmation]);
  const openForward = useCallback((items: readonly Message[]) => {
    setConfirmation('');
    setForwarding(items);
  }, []);
  const botBack = useRef<(() => void) | null>(null);
  const profile = useRef<ProfileHandle>(null);
  const settingsBack = useRef<() => boolean>(null);
  const drafts = useRef(new Map<string, Draft>());
  useEffect(() => {
    const previous = drafts.current.size;
    for (const [id, draft] of drafts.current) {
      if (isGroupId(id) && !contacts.some(p => p.id === id)) {
        discardDesktopMedia(draft.images);
        discardDraft(draft.attachment);
        drafts.current.delete(id);
      }
    }
    if (previous !== drafts.current.size) reportUpdateWork(drafts.current);
  }, [contacts]);
  useEffect(() => {
    const pending = drafts.current;
    return () => {
      for (const draft of pending.values()) {
        discardDesktopMedia(draft.images);
        discardDraft(draft.attachment);
      }
      pending.clear();
      reportUpdateWork(pending, false);
    };
  }, []);
  useEffect(() => {
    NativeModules.MacWindow.setSettingsAvailable?.(true);
    return () => {
      NativeModules.MacWindow.setSettingsAvailable?.(false);
    };
  }, []);
  const current = contacts.find(p => p.id === selected);
  const maps = useLocationWindow(chat);
  const location = useLocationViewer(chat, panel || invitation ? undefined : current?.id, maps);
  useLayoutEffect(() => {
    if (selected) {
      visits.current = visitChat(visits.current, selected);
      if (panel !== 'requests') positions.current.delete(selected);
      for (const id of positions.current.keys()) if (!visits.current.includes(id)) positions.current.delete(id);
    }
    switchSession.current = null;
    setSwitching(false);
    setQuality(undefined);
  }, [selected, invitation, panel]);
  const mentioned = typeof preview === 'string' && current ? mentionMember(preview, current, account) : undefined;
  useLayoutEffect(() => {
    if (typeof preview === 'string' && !mentioned) setPreview(false);
  }, [preview, mentioned]);
  const incoming = pendingRequests(chat);
  const layout = inboxLayout(mode, hidden, !!(current || panel), searching && !scope);
  const { calls, display, historyPosition, expanded, covered, audio, dismiss: minimize } = useCallShell(layout === 'split', releasePlayback);
  useLayoutEffect(() => {
    if (layout !== 'rail') setRestoreRail(false);
  }, [layout]);
  const page = isMember(panel) ? (panel.kind ?? 'member') : panel;
  const inviteToast = useInvitationToast(composing ? 'compose' : page, focused);
  const accountNav = accountNavigation(page);
  const inProfile = (panel === 'details' || panel === 'addMembers' || isMember(panel) || isCategory(panel));
  // A portrait opens the member directly, without a group details pane underneath.
  const retainDetails = inProfile && (isMember(panel) ? panel.parent === 'details' : page !== 'details');
  const historyChild = !!calls && !!drawer.history;
  const chatDepth = drawer.parent || historyChild ? 3 : drawer.root === 'saved' ? 2 : 1;
  const pageDepth = (retainDetails || accountNav.parent ? 3 : 2) + (inProfile ? chatDepth - 1 : 0);
  const depth = inProfile && isMember(panel) && panel.kind ? pageDepth + 1 : pageDepth;
  // In a single window the drawer stays in place between the originating
  // list and the pushed pages, including throughout an interrupted pop.
  const historyInPane = layout !== 'split' && !!calls?.historyOpen;
  const fromMenu = !!drawer.root || drawer.history === 'menu';
  const aboveMenu = historyInPane || (!menu && fromMenu && drawer.root !== 'newGroup');
  const base = {
    aboveMenu, history: false, fromMenu: !!drawer.root, backLabel: drawer.backLabel,
    id: layout === 'list' ? 'list' : page ?? current?.id ?? 'empty',
    depth: layout === 'list' ? 0 : page ? depth : current ? chatDepth : 0,
    current, panel, layout,
  };
  const historyPane = { ...base, id: 'callHistory', depth: 2, history: true, aboveMenu: true,
    fromMenu: !!menu || drawer.history === 'menu' };
  const route = historyInPane ? historyPane : base;
  const retained: (typeof route)[] = [];
  if (historyInPane) retained.push(base);
  if (historyChild && !historyInPane && layout !== 'split') retained.push(historyPane);
  if (drawer.parent && panel !== drawer.parent) {
    retained.push({ ...base, id: drawer.parent, panel: drawer.parent, depth: 2 });
  }
  if ((inProfile || accountNav.retainChat) && current) {
    retained.push({ ...base, id: current.id, depth: chatDepth, panel: null });
    if (retainDetails) retained.push({ ...base, id: 'details', depth: chatDepth + 1, panel: 'details' });
    if (isMember(panel) && panel.kind) {
      retained.push({ ...base, id: 'member', depth: pageDepth, panel: { ...panel, kind: undefined } });
    }
  }
  if (accountNav.parent) retained.push({ ...base, id: accountNav.parent, depth: 2, panel: accountNav.parent });
  // A slow membership request must not take over a different chat after Escape.
  const visit = useMemo(() => Symbol(), [panel, selected, invitation]);
  const navigation = useRef(visit);
  useLayoutEffect(() => { navigation.current = visit; }, [visit]);
  const { latest, activityAt, favorites, sorted } = useMemo(() => inboxChats(contacts, messages, chat.pinned, account.id, chat.composerDrafts, chat.botUI),
    [contacts, messages, chat.pinned, account.id, chat.composerDrafts, chat.botUI]);
  const recent = useMemo(() => sorted.map(person => ({
    key: person.id, person, title: person.name, snippet: '',
  })), [sorted]);
  const globalSearch = useChatSearch(chat, globalQuery, globalFilter);
  const scoped = useConversationSearch(chat, scope, hit => {
    if (hit.person.id === scope && hit.message) {
      setStale(false);
      setDestination({ peer: scope });
      setJump({ peer: scope, message: hit.message });
    }
  });
  const { results, loading, refreshing, showProgress, more, loadMore } = scope ? scoped : globalSearch;
  const query = scope ? scoped.query : globalQuery;
  const filter = scope ? scoped.filter : globalFilter;
  const inline = !!scope && layout !== 'split';
  const match = scope ? scoped.current?.message :
    globalSearch.voiceHit?.person.id === selected ? globalSearch.voiceHit?.message : undefined;
  const searchMatch = useMemo(() => match && ({ message: match, term: foldSearch(query.trim()) }), [match, query]);
  const scopePerson = scope && contacts.find(p => p.id === scope);
  const prompt = !query.trim() && filter === 'messages';
  const hasSearch = !!scope || !!query.trim() || (filter !== 'all' && filter !== 'chats');
  const rows = hasSearch ? results : recent;
  const heading = results.findIndex(r => r.message);
  const highlighted = scope ? Math.max(0, scoped.index) : Math.max(0, rows.findIndex(row => row.key === highlight));

  function focusSearch() {
    setSearching(true);
    search.current?.focus();
    return true;
  }
  function changeSearch(text: string, next = filter) {
    setStale(false);
    if (scope) {
      if (next !== filter) scoped.filterBy(next);
      else scoped.type(text);
    } else {
      setQuery(text);
      setFilter(next);
    }
    setHighlight(null);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  const stopSearch = useCallback(() => {
    search.current?.blur();
    setSearchFocused(false);
    setExpandedFilters(false);
    setSearching(false);
    setStale(false);
    setScope(undefined);
    setFilter('all');
    setJump(undefined);
    setQuery('');
    setHighlight(null);
  }, []);
  const openPortrait = useCallback((member: string) => {
    TextInput.State.currentlyFocusedInput()?.blur();
    stopSearch();
    setPanel({ member, parent: null });
  }, [stopSearch]);
  function closeFind() {
    if (inline && scoped.list) {
      scoped.setList(false);
      search.current?.focus();
    } else {
      stopSearch();
      conversation.current?.focus();
    }
  }
  function cancelSearch() {
    // Only the idle list updates this offset. Keep its exact position
    // unless the search row was visible, in which case return to the pins.
    listTop.current = Math.max(searchRowHeight, listTop.current);
    setRevealChat(undefined);
    if (current && mode === 'compact' && !hidden) setRestoreRail(true);
    stopSearch();
    conversation.current?.focus();
  }
  function clearSearch() {
    if (query) changeSearch('');
    else if (scope) return closeFind();
    else if (filter !== 'all') changeSearch('', 'all');
    else if (expandedFilters) setExpandedFilters(false);
    else return cancelSearch();
    focusSearch();
  }
  function showMenu(returning?: MenuDestination) {
    if (!returning) rememberPosition();
    const editor = TextInput.State.currentlyFocusedInput();
    editor?.blur();
    setMenu({ returning, restoreFocus: () => editor?.focus() });
  }
  function closeMenu(target?: MenuDestination) {
    if (!menu || menu.afterClose) return;
    if (!target) {
      setMenu({ ...menu, afterClose: () => {
        setMenu(null);
        menu.restoreFocus();
      } });
      return;
    }
    if (target === 'calls' || target === 'newGroup') setMenu({ ...menu, returning: target });
    if (target === 'calls') return openHistory();
    if (target === 'newGroup') {
      drawer.enter(target, selected);
      setCompose('group');
      return;
    }
    if (target === 'saved') select(account.id);
    else open(target);
    drawer.enter(target, selected);
  }
  function rememberPosition() {
    if (!current || !conversation.current) return;
    const position = conversation.current.position();
    if (position) positions.current.set(current.id, position);
    else positions.current.delete(current.id);
  }
  function open(next: Panel) {
    setRestoreRail(false);
    if (next === 'requests') {
      if (conversation.current?.switchBlocked) return;
      rememberPosition();
    }
    if (panel === 'details' || next === 'settings' || isSettingsSection(next) || next === 'news' || next === 'requests') {
      TextInput.State.currentlyFocusedInput()?.blur();
    }
    setMenu(null);
    setPreview(false);
    stopSearch();
    dismiss();
    restoreCompose.current = undefined;
    setClosingGroup(false);
    setCompose(undefined);
    setPanel(next);
  }
  function closePanel() {
    if (botBack.current) return botBack.current();
    if (profile.current?.cancelEdit() || settingsBack.current?.()) return;
    if (accountNav.parent) return open(accountNav.parent);
    if (drawer.root && panel === drawer.root) drawer.back();
    if (isMember(panel)) return open(panel.kind ? { ...panel, kind: undefined } : panel.parent);
    open(panel === 'addMembers' || isCategory(panel) ? 'details' : null);
    if (panel === 'news' && !current) setHighlight(newsRowKey);
    if (panel === 'requests' && !current) setHighlight(incoming ? requestRowKey : null);
  }
  function openHistoryChat(id: string) {
    if (layout === 'split') rememberPosition();
    select(id, 'row');
    drawer.followHistory(selected, !!menu);
  }
  function callTranscript(id: string) {
    drawer.reset();
    // Keep the current reading position, even for calls from another contact’s history.
    if (selected !== id) rememberPosition();
    open(null);
    setDestination({ peer: id });
    setSelected(id);
  }
  function select(id: string, source?: 'notification' | 'row', botView?: string) {
    setDestination(source === 'notification' ? { peer: id, view: botView } : undefined);
    drawer.reset();
    open(null);
    setRevealChat(source === 'row' ? undefined : id);
    // A sidebar click can reveal an already mounted chat. Request its
    // unread boundary explicitly, unlike Back or simply refocusing the app.
    if (source === 'notification' || (chat.unreadByPeer?.[id] ?? 0) > 0 ||
        chat.history?.previews?.some(item => inConversation(item, id, account.id))) {
      positions.current.delete(id);
      setNotificationVisit({ peer: id, at: Date.now() });
    }
    setSelected(id);
    if (selected === id) conversation.current?.focus();
  }
  function openChild(parent: 'settings' | 'contacts', id: string) {
    select(id);
    drawer.follow(parent, selected);
  }
  function showInChat(peer: string, message: Message) {
    open(null);
    setDestination({ peer });
    setSelected(peer);
    setJump({ peer, message, media: true });
  }
  function choose(row: SearchResult) {
    if (refreshing) return;
    if (scope) {
      scoped.choose(row);
      search.current?.focus();
      return;
    }
    if (!hasSearch) return select(row.person.id);
    const { person, message } = row;
    if (!contacts.some(p => p.id === person.id && !p.deleted) ||
        (message && chat.history && !chat.history.locate(person.id, message))) {
      setStale(true);
      return;
    }
    setStale(false);
    dismiss();
    setPanel(null);
    setHighlight(row.key);
    globalSearch.revealVoice(row);
    setDestination({ peer: person.id });
    setSelected(person.id);
    // A fresh request also re-centers repeated selections of the same hit.
    setJump(message ? { peer: person.id, message } : undefined);
    // A selected hit stays in the foreground if the split window shrinks.
    setSearching(false);
    if (layout === 'split') search.current?.focus();
    else search.current?.blur();
  }
  const appRouteActive = !!current && !!chat.botUI?.forPeer(current.id)?.appOnly;
  useLayoutEffect(() => {
    if (scope && appRouteActive) stopSearch();
  }, [appRouteActive, scope]);
  function find(peer?: string) {
    if (peer && current && appRoute(chat, current)) return;
    if (conversation.current?.selecting) return;
    // Global search replaces the transcript in narrow windows. Restore its
    // reading anchor when Escape returns to the same chat.
    if (!peer && layout !== 'split') rememberPosition();
    setPreview(false);
    dismiss();
    setPanel(null);
    if (peer !== scope) {
      setScope(peer);
      setQuery(peer ? '' : query);
      setFilter('all');
      setHighlight(null);
      setJump(undefined);
      setStale(false);
    }
    return focusSearch();
  }
  function back() {
    // App-only pages have a nested Updates reader even without a transcript.
    if (appRouteActive && conversation.current?.dismissAction()) return;
    if (hasSearch) return focusSearch();
    if (historyChild) {
      rememberPosition();
      open(null);
      setSelected(drawer.previous);
      if (drawer.history === 'menu') showMenu('calls');
      drawer.reset();
      openHistory();
      return;
    }
    if (drawer.parent || drawer.root === 'saved') {
      rememberPosition();
      open(drawer.parent ?? null);
      setSelected(drawer.previous);
      drawer.back();
      return;
    }
    rememberPosition();
    setSelected(null);
    stopSearch();
    setHighlight(selected);
  }
  function toggleSidebar() {
    stopSearch();
    if (mode === 'single') {
      if (current && !panel && !invitation) back();
    } else setHidden(value => !value);
  }
  function newChat() {
    if (demo) return find();
    if (conversation.current?.switchBlocked) return;
    const prior = TextInput.State.currentlyFocusedInput();
    restoreCompose.current = () => prior?.focus();
    prior?.blur();
    setCompose('message');
  }
  function closeCompose() {
    if (!invitation && compose === 'nestedGroup') return setCompose('message');
    if (!invitation && compose === 'group' && drawer.root === 'newGroup' && !reduced) {
      setClosingGroup(true);
      return;
    }
    finishCompose();
  }
  function finishCompose() {
    setClosingGroup(false);
    setCompose(undefined);
    dismiss();
    if (compose === 'group' && drawer.root === 'newGroup') drawer.back();
    else restoreCompose.current?.();
    restoreCompose.current = undefined;
  }

  // Opening media beside global search selects the current chat just
  // like choosing a result. Keep the query for Back when the window shrinks.
  useLayoutEffect(() => {
    if (!searching || scope || layout !== 'split') return;
    const media = DeviceEventEmitter.addListener('PepperPhotoGallery', event => {
      if (event.open) setSearching(false);
    });
    return () => media.remove();
  }, [searching, scope, layout]);

  // Search can mount in place of a rail or an entire single-pane conversation.
  useLayoutEffect(() => {
    if (searching && !composing) search.current?.focus();
  }, [searching, composing, layout, scope]);
  const browse = !composing && !calls?.historyOpen && !expanded && !current && !panel && !invitation && !searching && !hasSearch &&
    !menu && !switching && !quality && !location.point && !preview && !forwarding &&
    !chat.nodeUpdates?.visible && !signIn.message;
  const active = scope ? scoped.selectedKey : searching || hasSearch ? rows[highlighted]?.key :
    page === 'news' ? newsRowKey : page === 'requests' ? requestRowKey :
    (panel || invitation) && !inProfile ? null : browse ? keyboardRow : selected;
  // Virtualize whole rows of pins. Search and keyboard shortcuts continue
  // to use the flat sequence, including every chat in each row.
  const split = layout === 'split';
  useEffect(() => {
    if (split && scoped.list) scoped.setList(false);
  }, [split, scoped.list]);
  const showPins = !chat.pinsAsRows && (split || layout === 'list') && favorites.length > 0 && !searching && !hasSearch;
  // A grid or drawer can become visible without another resize. Bring its
  // width up to date before paint, even after a long drag in detail mode.
  useLayoutEffect(() => {
    if (showPins || menu) setWindowWidth(measuredWidth.current);
  }, [showPins, menu, split]);
  const width = sidebarWidth(windowWidth ?? 0, split);
  const tile = pinGrid(width || splitSidebar.maxWidth, chat.pinsAsRows);
  const { columns, height: tileHeight } = tile;
  const cancelPinDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { if (!focused) cancelPinDrag.current?.(); }, [focused]);
  const normal = useMemo(() => {
    const chats = withNews(recent.slice(favorites.length), news.latest, row => activityAt(row.person));
    const unpinned = withRequests(chats, incoming);
    return favorites.length ? [{ key: 'pins', tiles: favorites }, ...unpinned] : unpinned;
  }, [favorites, recent, activityAt, news.latest, incoming]);
  const order = useMemo(() => normal.flatMap(row => 'tiles' in row ? row.tiles.map(p => p.id) : row.key), [normal]);
  // Focus the list itself, never a window-wide key monitor. AppKit keeps
  // routing typing, composition and shortcuts to the actual first responder.
  useLayoutEffect(() => {
    if (browse) focusMacControl(listFocus.current);
  }, [browse, layout]);
  useLayoutEffect(() => {
    if (!browse || !focused || (cursor.current && !order.includes(cursor.current))) cursor.clear();
  }, [browse, focused, order, cursor]);
  useLayoutEffect(() => cursor.clear, [cursor]);
  const showingRail = layout === 'rail' && !inline;
  const visibleRows = !showingRail && (searching || hasSearch) ? rows : normal;
  // A click already came from a visible row. Only follow explicit navigation
  // in the full sidebar. The compact rail has its own geometry and selection.
  const sidebarTarget = searching || hasSearch || browse ? active : split && active === revealChat ? active : undefined;
  const railTarget = page === 'news' || page === 'requests' ? active : selected;
  const target = showingRail ? (restoreRail ? undefined : railTarget) : sidebarTarget;
  const index = visibleRows.findIndex(p => 'tiles' in p ? p.tiles.some(person => person.id === target) : p.key === target);
  // A new rail needs its own layout. Reversing a push can instead reattach
  // the same list without another layout event, so keep its measurement.
  const [listHeights] = useState(() => new WeakMap<FlatList<InboxRow>, number>());
  const listHeader = !showingRail && !searching && !hasSearch ? searchRowHeight : 0;
  const pinColumns = showingRail ? 1 : columns;
  const pinIndex = visibleRows === normal ? favorites.findIndex(person => person.id === target) : -1;
  const pinHeight = showingRail ? rowHeight : tileHeight;
  const gridRows = Math.ceil(favorites.length / columns);
  const hasRequests = !!incoming;
  const revealSelection = useCallback(() => {
    const node = list.current;
    if (!node) return;
    const height = listHeights.get(node);
    if (!height) return;
    if (pinIndex >= 0) {
      const center = (Math.floor(pinIndex / pinColumns) + 0.5) * pinHeight;
      node.scrollToOffset({ offset: listHeader + Math.max(0, center - height / 2), animated: false });
    } else if (index >= 0 && listHeader) {
      // A centered first chat must never pull Search into view. Use the
      // same variable-height geometry as FlatList, including pins and requests.
      const frame = inboxRowFrame(index, gridRows * tileHeight, hasRequests);
      node.scrollToOffset({ offset: listHeader + Math.max(0, frame.offset + (frame.length - height) / 2), animated: false });
    } else if (index >= 0) node.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
  }, [index, listHeights, pinColumns, pinHeight, pinIndex, listHeader, gridRows, tileHeight, hasRequests]);
  // Pinning moves rows around the selection. Keep this viewport still so
  // AppKit can animate the reflow without a simultaneous jump to the chat.
  const pinOrder = JSON.stringify(favorites.map(person => person.id));
  const lastPinOrder = useRef(pinOrder);
  useEffect(() => {
    const previous = lastPinOrder.current;
    lastPinOrder.current = pinOrder;
    if (previous === pinOrder) revealSelection();
  }, [revealSelection, pinOrder]);
  useEffect(() => {
    if (invitation || (!focused && !calls?.historyOpen && !composing)) setMenu(null);
  }, [focused, invitation, calls?.historyOpen, composing]);
  useEffect(() => { setPreview(false); }, [layout, focused, invitation]);
  useLayoutEffect(() => {
    if (!drawer.returning) return;
    if (!invitation && focused && !menu) showMenu(drawer.returning);
    drawer.reset();
  }, [drawer.returning]);

  function closePreview() {
    setPreview(false);
    conversation.current?.focus();
  }

  function closeSwitcher(id?: string) {
    if (!switchSession.current) return;
    const { prior } = switchSession.current;
    switchSession.current = null;
    switchInput.current?.blur();
    setSwitching(false);
    if (id && !conversation.current?.switchBlocked && contacts.some(p => p.id === id && !p.deleted)) {
      const position = conversation.current?.position();
      if (current && position) positions.current.set(current.id, position);
      return select(id);
    }
    // Restore now, so a deferred focus cannot steal the next invocation.
    if (prior) prior.focus();
    else conversation.current?.focus();
  }

  useLayoutEffect(() => {
    const notification = DeviceEventEmitter.addListener('PepperOpenConversation', (id: string, botView?: string) => {
      if (!composing && !dismissBotDialog.current && contacts.some(p => p.id === id && !p.deleted)) {
        select(id, 'notification', botView);
      }
    });
    function handleCommand(command: string) {
      if (command === 'composerFocus') {
        chatsFocus.current = false;
        return;
      }
      if (callPrompt) {
        if (command === 'escape' || command === 'back') present(undefined);
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (expanded || calls?.historyOpen) {
        if (command === 'escape' || command === 'back') {
          if (expanded && command === 'escape' && screenKey.current?.('Escape')) return;
          if (expanded) minimize();
          else calls?.closeHistory();
        }
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (command === 'escape' && cancelPinDrag.current) return cancelPinDrag.current();
      if (chat.nodeUpdates?.visible) {
        if (command === 'escape' || command === 'back') chat.nodeUpdates.close();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (quality) {
        if (command === 'escape' || command === 'back') dismissQuality.current?.();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (composing) {
        if (command === 'escape' || command === 'back') dismissCompose.current?.();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (dismissBotDialog.current) {
        if (command === 'escape' || command === 'back') dismissBotDialog.current();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (command === 'nodeUpdates') {
        chat.nodeUpdates?.show();
        return;
      }
      if (location.point) {
        if (command === 'escape' || command === 'back') location.close();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (signIn.message) {
        if (command === 'escape' || command === 'back') signIn.close();
        if (command === 'switchChat') NativeModules.MacWindow.finishQuickSwitch(false);
        return;
      }
      if (command === 'searchShortcut') {
        if (!scope && !menu && !panel && !invitation && !preview && !forwarding && !switchSession.current &&
            !cancelPinDrag.current && !conversation.current?.switchBlocked) return find();
        return;
      }
      if (command === 'switchChat') {
        if (switchSession.current) {
          switchInput.current?.focus();
          switchInput.current?.setSelection(0, 1000);
          NativeModules.MacWindow.finishQuickSwitch(true);
        } else if (preview || forwarding || menu || invitation || panel || conversation.current?.switchBlocked) {
          NativeModules.MacWindow.finishQuickSwitch(false);
        } else {
          switchSession.current = { prior: TextInput.State.currentlyFocusedInput() };
          setSwitchID(id => id + 1);
          setSwitching(true);
        }
        return;
      }
      if (switching) {
        if (command === 'escape' || command === 'back') closeSwitcher();
        return;
      }
      if (preview) {
        if (command === 'escape' || command === 'back') closePreview();
        else if (preview === true && command === 'find') return find(current?.id);
        return;
      }
      if (forwarding) {
        if (command === 'escape' || command === 'back') dismissForward.current?.();
        return;
      }
      if (menu) {
        if (command === 'escape' || command === 'back') return closeMenu();
        setMenu(null);
      }
      if (command === 'escape' && !panel && !invitation && dismissQuickAdd.current) return dismissQuickAdd.current();
      if ((command === 'escape' || command === 'back') && !panel && !invitation &&
          conversation.current?.dismissSelection()) return;
      if (scope && (command === 'back' || command === 'escape') && !invitation && !panel) return closeFind();
      const globalSearchOpen = !scope && (searching || (split && hasSearch));
      if (command === 'find') {
        if (globalSearchOpen) return focusSearch();
        const inChat = layout === 'detail' || !!scope || (layout !== 'list' && !chatsFocus.current);
        return find(inChat && (!panel || inProfile) && !invitation && !current?.deleted ? current?.id : undefined);
      } else if (command === 'findAll') return find();
      else if (command === 'requests') {
        if (!invitation) open('requests');
      } else if (command === 'newChat') newChat();
      else if (command === 'settings') accountNav.parent ? closePanel() : open('settings');
      else if (command === 'toggleSidebar') toggleSidebar();
      else if (command === 'previousChat' || command === 'nextChat') {
        const previous = command === 'previousChat';
        const start = sorted.findIndex(contact => contact.id === selected);
        const next = start < 0 ? (previous ? sorted.length - 1 : 0) : start + (previous ? -1 : 1);
        if (sorted[next]) select(sorted[next].id);
      } else if (command === 'back') {
        if (panelBack.current) panelBack.current();
        else if (panel) closePanel();
        else if (searching) clearSearch();
        else if (current && layout !== 'list') back();
      } else if (command === 'escape') {
        if (globalSearchOpen) return cancelSearch();
        if (panelBack.current) panelBack.current();
        else if (panel) closePanel();
        else if (listTop.current < searchRowHeight && (layout === 'list' || (split && chatsFocus.current))) {
          list.current?.scrollToOffset({ offset: searchRowHeight, animated: false });
        } else if (current && (appRouteActive || !conversation.current?.dismissAction())) back();
        else cursor.clear();
      }
    }
    const sub = DeviceEventEmitter.addListener('PepperCommand', command => {
      const accepted = handleCommand(command);
      // A modal or blocked destination can decline Find before mounting a field.
      if (!accepted && (command === 'find' || command === 'findAll' || command === 'searchShortcut')) {
        NativeModules.MacWindow.finishFind(false);
      }
    });
    return () => { sub.remove(); notification.remove(); };
  });

  function sidebar(layout: typeof route.layout, visible: boolean, floating = false) {
    const rail = layout === 'rail';
    const transcript = floating && !scoped.list;
    const showFilters = !rail && (searching || hasSearch);
    const hint = !floating && (rail || !showFilters) ? status : undefined;
    const showResults = !rail && hasSearch;
    const filters = filterLayout(windowWidth ?? 0, layout === 'split', !!scope);
    const compactFilters = filters !== 'regular';
    const twoRows = filters === 'rows';
    const data = showFilters ? rows : normal;
    const gridHeight = showFilters ? 0 : rail ? favorites.length * rowHeight : gridRows * tileHeight;
    const hasHeading = showResults && heading > 0;
    const empty = !showResults && !data.length ? emptyNotice(chat, 'chats', status?.title) : undefined;
    const emptyLabel = !showResults ? empty?.label :
      showProgress ? 'Searching…' : loading && !refreshing ? null : prompt ? 'Search messages' : 'No results';
    const size = rail ? 36 : 32;
    const compose = <GlassButton radius={size / 2} label="New message" onPress={newChat}
      style={[{ width: size, height: size }, rail && { alignSelf: 'center', marginVertical: 10 }]}>
      <Glyph name="square.and.pencil" size={18} color={c.primary} />
    </GlassButton>;
    const arrows = scope && <View style={[s.row, { gap: chatSearchBar.gap }]}>
      <Text style={[s.note, { flex: 1, color: c.muted, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>
        {stale ? 'Unavailable' : showProgress ? 'Searching…' : scoped.countLabel}
      </Text>
      {floating && <Button label={scoped.list ? 'Show in Chat' : 'Show as List'} style={{ paddingHorizontal: 5 }}
        onPress={() => { scoped.setList(!scoped.list); search.current?.focus(); }} />}
      <Button label="Older match" disabled={!scoped.canOlder} onPress={scoped.older}
        style={{ width: chatSearchBar.action, paddingHorizontal: 0, borderRadius: 14 }}>
        <Glyph name="chevron.up" size={13} color={c.primary} />
      </Button>
      <Button label="Newer match" disabled={!scoped.canNewer} onPress={scoped.newer}
        style={{ width: chatSearchBar.action, paddingHorizontal: 0, borderRadius: 14 }}>
        <Glyph name="chevron.down" size={13} color={c.primary} />
      </Button>
    </View>;
    const globalSearchBar = !floating && !rail && !scope;
    const headerHeight = globalSearchBar && !showFilters ? searchRowHeight : 0;
    const fieldHeight = globalSearchBar ? inboxSearchBar.height : floating ? chatSearchBar.height : 32;
    const searchFontSize = globalSearchBar ? 14 : 13;
    // Leave room for “Search this chat” and its clear button at the minimum sidebar width.
    const splitFind = !!scope && layout === 'split';
    const field = headerHeight ? (
      <MacPressable accessibilityRole="button" accessibilityLabel="Search chats" onPress={focusSearch} focusable
        style={[s.fill, { cursor: 'text' }]}>
        <Glass pointerEvents="none" radius={fieldHeight / 2} style={[s.row, { height: fieldHeight, paddingHorizontal: 11 }]}>
          <Glyph name="magnifyingglass" color={c.muted} size={15} />
          <Text style={{ fontSize: searchFontSize, color: c.muted }}>Search</Text>
        </Glass>
      </MacPressable>
    ) :
      <Glass testID="inbox-search" radius={fieldHeight / 2} style={[s.row, s.fill,
        { height: fieldHeight, paddingLeft: globalSearchBar ? 11 : 10, paddingRight: floating && !query ? 10 : 3,
          gap: splitFind ? 3 : 8 }]}>
        {/* AppKit drops the field editor's vertical inset when Clear changes its width.
            Center one unpadded line and keep the whole glass surface clickable. */}
        <MacPressable accessible={false} focusable={false} onPress={() => search.current?.focus()}
          style={[StyleSheet.absoluteFill, { cursor: 'text' }]} />
        <View pointerEvents="none">
          <Glyph name="magnifyingglass" color={searchFocused ? c.primary : c.muted} size={globalSearchBar ? 15 : 13} />
        </View>
        <Field ref={visible ? search : null} style={{ flex: 1, height: Math.round(searchFontSize * 1.25),
          fontSize: searchFontSize,
          paddingTop: 0, paddingBottom: 0, paddingHorizontal: 0, backgroundColor: 'transparent',
          borderWidth: 0 }} placeholderTextColor={c.muted}
          placeholder={scope ? 'Search this chat' : 'Search'} accessibilityLabel={scope ? 'Search this chat' : 'Search chats'} value={query}
          onFocus={() => {
            setSearchFocused(true);
            setSearching(true);
            NativeModules.MacWindow.finishFind(true);
          }}
          onBlur={() => setSearchFocused(false)}
          onChangeText={text => { changeSearch(text); setSearching(true); }}
          keyDownEvents={resultKeys}
          onKeyDown={({ nativeEvent: e }) => {
            if (refreshing || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            if (scope) return e.key === 'ArrowUp' ? scoped.older() : scoped.newer();
            const next = highlighted + (e.key === 'ArrowDown' ? 1 : -1);
            if (rows[next]) setHighlight(rows[next].key);
            if (more && next >= rows.length - 2) loadMore();
          }}
          submitBehavior="submit"
          onSubmitEditing={() => {
            if (scope && !scoped.list) scoped.older();
            else if (rows[highlighted]) choose(rows[highlighted]);
          }} />
        {globalSearchBar && showFilters && !query && filter === 'all' &&
          <MacPressable accessibilityRole="button" accessibilityLabel="Search filters" focusable
            accessibilityState={{ expanded: expandedFilters }} highlight={c.selection}
            style={[s.center, { width: 30, height: 30, borderRadius: 15, cursor: 'pointer' }]}
            onPress={() => { setExpandedFilters(!expandedFilters); focusSearch(); }}>
            <Glyph name="line.3.horizontal.decrease.circle" color={expandedFilters ? c.primary : c.muted} size={17} />
          </MacPressable>}
        {showFilters && ((!globalSearchBar && !floating) || !!query) &&
          <Button label={query ? 'Clear search' : 'Cancel search'}
            onPress={clearSearch} style={{ width: splitFind ? 26 : 30, paddingHorizontal: 0, borderRadius: 15 }}>
            <View pointerEvents="none">
              <Glyph name="xmark.circle.fill" color={c.muted} size={14} />
            </View>
          </Button>}
      </Glass>;
    const categories = showFilters && (!globalSearchBar || inboxFilters(query, filter, expandedFilters)) &&
      <View style={{ paddingHorizontal: 10, paddingBottom: 6, gap: 5 }}>
        {!!scope && <Button label="Search all chats" style={{ flexDirection: 'row', gap: 6, alignSelf: 'flex-start',
          maxWidth: '100%', borderRadius: 15, backgroundColor: c.selection }}
          onPress={() => find()}>
          {!!scopePerson && <Avatar person={scopePerson} size={20} />}
          <Text style={[s.note, { flexShrink: 1, color: c.text }]} numberOfLines={1}>
            {scopePerson ? scopePerson.name : 'Unavailable chat'}
          </Text>
          <Glyph name="xmark" size={10} color={c.muted} />
        </Button>}
        <View style={[s.row, { gap: compactFilters ? 1 : 3, flexWrap: 'wrap' }]}>
          {searchFilters.filter(item => !scope || (item !== 'all' && item !== 'chats')).map(item =>
            <MacPressable key={item} accessibilityRole="button" accessibilityLabel={searchLabel(item)}
              accessibilityState={{ selected: filter === item }} highlight={filter === item ? undefined : c.surface}
              style={[s.center, { height: 25, paddingHorizontal: compactFilters ? 4 : 8, borderRadius: 13,
                flexBasis: twoRows ? '32%' : 'auto', flexGrow: compactFilters ? 1 : 0, cursor: 'pointer',
                backgroundColor: filter === item ? c.selection : 'transparent' }]}
              onPress={() => { changeSearch(query, item); focusSearch(); }}>
              <Text style={[s.note, { fontWeight: '600', color: filter === item ? c.primary : c.muted }]}>{searchLabel(item)}</Text>
            </MacPressable>)}
        </View>
        {arrows}
        {stale && !scope && <Note>That result is no longer available.</Note>}
      </View>;
    return <View onFocus={() => { chatsFocus.current = true; }}
      onStartShouldSetResponderCapture={() => { chatsFocus.current = true; return false; }}
      style={floating ? [StyleSheet.absoluteFill, { top: titleBar, bottom: transcript ? undefined : 0,
      backgroundColor: transcript ? 'transparent' : c.panel }] :
      [{ backgroundColor: c.panel, paddingTop: titleBar, borderRightColor: c.line, borderRightWidth: StyleSheet.hairlineWidth },
        rail ? { width: railWidth } : layout === 'list' ? s.fill : splitSidebar]}>
      {globalSearchBar ? <InboxSearchHeader active={showFilters} reduced={reduced} close={cancelSearch}
        heading={<><MenuButton expanded={!!menu} show={showMenu} />
          <Text accessibilityRole="header" numberOfLines={1}
            style={[s.fill, { textAlign: 'center', fontWeight: '600', fontSize: 16, color: c.text }]}>
            {hint?.title ?? 'Chats'}
          </Text>
          {compose}</>} field={field} /> :
      <View style={[s.row, { paddingHorizontal: floating ? chatSearchBar.margin : 12, paddingVertical: floating ? 5 : 8, gap: 10 },
        splitFind && { paddingHorizontal: 6, gap: 3 }, rail && { flexDirection: 'column' }]}>
        {!floating && <MenuButton expanded={!!menu} show={showMenu} />}
        {rail ? <GlassButton label={hint?.title ? 'Search chats, ' + hint.title : 'Search chats'} onPress={() => find()} style={{ height: 36, width: 36, borderRadius: 18 }}>
          <Glyph name="magnifyingglass" color={c.primary} size={16} />
          {hint && <ConnectionHint status={hint} rail reduced={reduced} />}
        </GlassButton> : field}
        {floating ? <GlassButton toolbarButton label="Close search" onPress={closeFind} style={{ width: 36, height: 36, borderRadius: 18 }}>
          <Glyph name="xmark" color={c.primary} size={14} />
        </GlassButton> : !rail && compose}
      </View>}
      {transcript ? <Glass style={{ marginHorizontal: chatSearchBar.margin, paddingHorizontal: 10 }}>{arrows}</Glass> : <>
      {categories}
      {signIn.entryVisible && <SignInEntry {...signInEntry} rail={rail} />}
      <View style={s.fill} ref={visible ? listFocus : null} focusable={visible && browse} enableFocusRing={false}
        onBlur={event => { if (visible && event.target === event.currentTarget) cursor.clear(); }}
        keyDownEvents={visible && browse ? listKeys : []}
        onKeyDown={event => {
          const e = event.nativeEvent;
          if (!visible || !browse || !focused || cancelPinDrag.current || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          const action = chatListKey(e.key);
          if (!action) return;
          const id = cursor.target(order, action, highlight);
          if (!id) return;
          if (action === 'open') {
            // A tab-focused Pressable handles its own Return.
            if (event.target !== event.currentTarget) return;
            if (id === newsRowKey) open('news');
            else if (id === requestRowKey) open('requests');
            else select(id);
          } else {
            if (event.target !== event.currentTarget) focusMacControl(listFocus.current);
            setHighlight(id);
            setKeyboardRow(id);
          }
        }}>
      <InboxList key={showFilters ? 'search' : rail ? 'rail' : 'chats'} ref={visible ? list : null}
        headerHeight={headerHeight} data={data} keyExtractor={p => p.key}
        ListHeaderComponent={headerHeight ? <View style={[s.row, { height: headerHeight, paddingHorizontal: 6,
          paddingBottom: inboxSearchBar.gap }]}>{field}</View> : null}
        showsVerticalScrollIndicator={false} onScrollBeginDrag={visible ? cursor.clear : undefined}
        onScroll={visible && !showFilters ? ({ nativeEvent: e }) => {
          const offset = rail ? railTop : listTop;
          // On resize AppKit may clamp against the new clip size before the
          // document catches up. Don't save that transient scroll as a reveal.
          const limit = e.contentSize.height - e.layoutMeasurement.height;
          if (limit < headerHeight) return;
          const next = Math.max(0, Math.min(e.contentOffset.y, limit));
          if (!rail && !target && next !== offset.current) chatsFocus.current = true;
          offset.current = next;
        } : undefined}
        onLayout={visible ? ({ nativeEvent }) => {
          const { height } = nativeEvent.layout;
          const node = list.current;
          if (!node || !height) return;
          const previous = listHeights.get(node);
          if (previous === height) return;
          listHeights.set(node, height);
          // Restore after a push or viewport resize, never on data refresh.
          const top = rail ? railTop.current : listTop.current;
          if ((!previous || headerHeight) && !showFilters && index < 0 && top > 0) {
            node.scrollToOffset({ offset: top, animated: false });
          } else revealSelection();
        } : undefined}
        getItemLayout={(_, i) => {
          const frame = inboxRowFrame(i, gridHeight, !showFilters && hasRequests, hasHeading ? heading : -1);
          return { ...frame, offset: headerHeight + frame.offset };
        }}
        keyboardShouldPersistTaps="handled" renderItem={({ item, index }) => 'tiles' in item ?
          <PinGrid people={item.tiles} columns={rail ? 1 : columns} stride={rail ? railWidth - 13 : tile.stride}
            height={rail ? rowHeight : tileHeight} reduced={reduced} movePin={visible ? chat.movePin : undefined} cancel={cancelPinDrag}>
            {(person, reorder) => <ChatRow person={person} rail={rail} tile={rail || chat.pinsAsRows ? undefined : tile} reduced={reduced}
              onFocus={visible && browse ? () => focusRow(person.id) : undefined}
              reorder={reorder} gridShift={!rail && !chat.pinsAsRows && favorites.length % columns === 1 ? tileHeight : 0}
              last={latest.get(person.id)} active={page !== 'news' && page !== 'requests' && (rail ? selected : active) === person.id} select={() => select(person.id, 'row')} />}
          </PinGrid> : 'requestCount' in item ?
          <RequestsRow item={item} rail={rail} active={active === requestRowKey}
            onFocus={visible && browse ? () => focusRow(requestRowKey) : undefined} select={() => open('requests')} />
          : 'post' in item ?
          <ChannelRow post={item.post} unread={news.unread} rail={rail} active={active === newsRowKey}
            onFocus={visible && browse ? () => focusRow(newsRowKey) : undefined} select={() => open('news')} />
          : showResults ? <>
          {hasHeading && index === heading && <Text style={[s.note, { height: headingHeight, paddingLeft: 8,
            paddingTop: 5, fontWeight: '600', color: c.muted }]}>Messages</Text>}
          <SearchRow actions={scope && !refreshing ? resultActions : undefined} hit={item} active={active === item.key}
            select={refreshing ? undefined : () => choose(item)} />
        </> : <ChatRow person={item.person} rail={rail} last={latest.get(item.person.id)} reduced={reduced} searching={showFilters}
          onFocus={visible && browse ? () => focusRow(item.key) : undefined}
          gridShift={!rail && !chat.pinsAsRows && !showFilters && favorites.length % columns === 0 ? tileHeight : 0}
          active={page !== 'news' && page !== 'requests' && (rail ? selected : active) === item.key} select={() => select(item.person.id, 'row')} />}
        onEndReached={showResults && more ? loadMore : undefined} onEndReachedThreshold={0.5}
        ListFooterComponent={<><OverlayScroller />
          {showResults && data.length > 0 && (
          showProgress ? <View style={s.center}><Note>Searching…</Note></View> :
            more && !loading && <Button label="Show more" onPress={loadMore} />)}</>}
        ListEmptyComponent={rail || !emptyLabel ? null : <View style={{ padding: 12 }}>
          <Note>{emptyLabel}</Note>
          {empty?.reconnect && <Button label="Reconnect" onPress={empty.reconnect} />}
        </View>} />
      </View>
      {floating ? null : rail ? compose : demo ? <View style={[s.row, { padding: 9 }]}>
        <Text style={[s.fill, s.note, { color: c.muted, marginLeft: 6 }]}>Local demo</Text>
        <Button label="Exit demo" onPress={() => void endSession('logout')} />
      </View> : connection === 'online' && notifications?.offer && notifications.supported ? <View style={[s.row, { padding: 8, flexWrap: 'wrap' }]}>
        <Button label="Set up notifications" disabled={notifications.busy} onPress={() => open('notifications')} />
        <Button label="Later" onPress={notifications.dismiss} />
      </View> : null}
      </>}
    </View>;
  }

  const sidebarAction = mode === 'single' ? undefined : { hidden, toggle: toggleSidebar };

  function panelContent({ current, panel, fromMenu }: typeof route, visible: boolean, reduceMotion: boolean) {
    if (panel === 'contacts' || panel === 'requests') return <Contacts
      ref={visible ? panelBack : null} fromMenu={fromMenu && panel === 'contacts'} requestsOnly={panel === 'requests'} directory={panel === 'contacts'}
      select={panel === 'contacts' ? id => openChild('contacts', id) : select} close={closePanel} />;
    if (panel === 'profile' || panel === 'settingsProfile') return <Profile ref={visible ? profile : null} />;
    if (panel === 'settings' || isSettingsSection(panel)) return <Settings ref={visible ? settingsBack : null}
      visible={visible} section={panel === 'settings' ? undefined : panel} onSection={open} onProfile={() => open('settingsProfile')}
      onInvitations={() => open('contactInvitations')} onSaved={id => openChild('settings', id)} />;
    if (panel === 'contactInvitations') return <InvitationSettings visible={visible} />;
    if (isMember(panel)) {
      const target = groupMemberProfile(current, panel.member, chat);
      if (!target) return <Note>This member is no longer available.</Note>;
      if (target.kind === 'self') return <Profile ref={visible ? profile : null} />;
      if (panel.kind && target.kind === 'contact') return <SharedMediaPage mode={mode} peer={target.person} kind={panel.kind} showInChat={showInChat}
        active={visible} reduceMotion={reduceMotion} back={closePanel} />;
      return <ChatProfile mode={mode} key={target.person.id} peer={target.person} member={target.kind} groupId={current?.id} back={closePanel}
        message={select} open={kind => open({ ...panel, kind })} reduceMotion={reduceMotion} />;
    }
    if (panel === 'details' || isCategory(panel)) {
      if (!current) return <Note>This chat is no longer available.</Note>;
      if (panel !== 'details') return <SharedMediaPage mode={mode} peer={current} kind={panel} showInChat={showInChat}
        active={visible} reduceMotion={reduceMotion} back={closePanel} />;
      return <ChatProfile mode={mode} sidebar={sidebarAction} active={visible} key={current.id} peer={current} back={closePanel} open={open} reduceMotion={reduceMotion}
        search={() => find(current.id)}>
        {current.group && groups && <GroupDetails actions={groups} peer={current} add={() => open('addMembers')}
          openMember={member => open({ member, parent: 'details' })} left={() => { if (navigation.current === visit) back(); }} />}
      </ChatProfile>;
    }
    if (!groups || !current?.group) return <Note>This group is no longer available.</Note>;
    if (panel === 'addMembers') return <GroupPicker actions={groups} target={current} ref={visible ? panelBack : null} back close={closePanel}
      added={() => { if (navigation.current === visit) open('details'); }} />;
  }

  function content(pane: typeof route, visible: boolean, width: number, transitioning: boolean) {
    const { layout, current, panel } = pane;
    // A pop commits before the menu restoration effect. The conversation
    // stays covered for that render too, including bot read acknowledgements.
    const underMenu = !!drawer.returning || (!!menu && !(split && calls?.historyOpen));
    const nested = pane.depth >= 3;
    const member = isMember(panel) && groupMemberProfile(current, panel.member, chat);
    const title = panel === 'settings' ? 'Settings' : isSettingsSection(panel) ? settingsTitles[panel] :
      panel === 'contactInvitations' ? 'Invitations' : panel === 'profile' || panel === 'settingsProfile' ||
      (member && member.kind === 'self') ? 'My Profile' :
      isMember(panel) && !member ? 'Member' : (panel === 'details' || isCategory(panel)) && !current ? 'Chat' :
      panel === 'addMembers' && (!groups || !current?.group) ? 'Add members' : null;
    if (pane.history && calls) return <View style={[s.fill, { paddingTop: titleBar }]}>
      <HistoryList position={historyPosition} calls={calls} reduced={reduced} fromMenu={pane.fromMenu} select={openHistoryChat}/>
    </View>;
    if (layout === 'list') return sidebar(layout, visible);
    return <>
      {layout === 'rail' && sidebar(layout, visible && !inline)}
      <View style={[s.fill, { paddingTop: titleBar }]}
        onFocus={() => { chatsFocus.current = false; }}
        onStartShouldSetResponderCapture={() => { chatsFocus.current = false; return false; }}>
        {panel === 'news' ? <News news={news} close={closePanel} reduced={reduced} transitioning={transitioning}
          active={visible && !composing && focused && !covered && !menu && !signIn.message && !chat.nodeUpdates?.visible} /> : panel ? <>
          {title && <PanelHeader title={title} back={nested} fromMenu={pane.fromMenu && !nested} close={closePanel} />}
          <BotBack.Provider value={visible ? botBack : null}>{panelContent(pane, visible, reduced)}</BotBack.Provider>
        </> : current ? <Conversation key={current.id} ref={visible ? conversation : null}
          destination={destination?.peer === current.id ? destination : undefined}
          notificationVisit={notificationVisit?.peer === current.id ? notificationVisit.at : 0}
          peer={current} active={visible} obscured={covered || !!callPrompt || composing} focused={!composing && visible && focused && !underMenu && !quality && !location.point && !signIn.message && !chat.nodeUpdates?.visible && !switching && !forwarding && !preview && !(inline && scoped.list)}
          preview={() => { TextInput.State.currentlyFocusedInput()?.blur(); setPreview(true); }}
          publishSearch={visible && scope === current.id ? setResultActions : undefined}
          searchMatch={visible ? searchMatch : undefined} inlineSearch={visible && inline} closeSearch={stopSearch}
          forward={visible && chat.forward ? openForward : undefined} forwarding={!!forwarding || switching || !!quality}
          openQuality={setQuality}
          onComposerInput={() => { chatsFocus.current = false; }}
          find={() => find(current.id)} searchActive={searching || (layout === 'split' && hasSearch)}
          jump={visible && jump?.peer === current.id ? jump : undefined}
          onJump={found => {
            setJump(undefined);
            if (jump?.media) return;
            setStale(!found);
            if (!found) focusSearch();
          }}
          details={() => open('details')}
          drafts={drafts.current} initialPosition={positions.current.get(current.id)}
          narrow={mode !== 'wide'} initialWidth={layout === 'rail' ? width - railWidth : width}
          underMenu={underMenu} backLabel={pane.backLabel}
          back={pane.backLabel || layout === 'detail' || (layout === 'rail' && hasSearch) ? back : undefined}
          backToSearch={hasSearch}
          sidebar={sidebarAction} />
          : <View style={[s.page, { gap: 12 }]}>
            <Mark />
            <Text style={[s.title, { color: c.text }]}>{sorted.length ? 'Select a chat' : 'Start a conversation'}</Text>
            {sorted.length ? <Note>Press ⌘K to switch chats or / to search.</Note>
              : <Button primary label="New message" onPress={newChat} />}
          </View>}
        {inline && visible && !panel && !invitation && sidebar('list', true, true)}
      </View>
    </>;
  }

  const invitationNotice = inviteToast.label && <View pointerEvents="box-none" style={{ position: 'absolute', left: 8, right: 8, bottom: 20, alignItems: 'center' }}>
      <MacPressable focusable accessibilityRole="button" accessibilityLabel={inviteToast.label + '. Manage invitations'}
        highlight={c.muted} style={{ borderRadius: 18, paddingVertical: 10, paddingHorizontal: 16, backgroundColor: c.text, cursor: 'pointer' }}
        onPress={() => open('contactInvitations')}>
        <Text style={{ color: c.background, fontSize: 13 }}>{inviteToast.label}    <Text style={{ fontWeight: '700' }}>Manage</Text></Text>
      </MacPressable>
    </View>;
  const menuLayer = (menu || fromMenu || drawer.returning) && <SidebarMenu close={closeMenu}
    afterClose={menu?.afterClose} covered={!menu || composing || !!calls?.historyOpen}
    returning={menu?.returning ?? drawer.returning} hidden={split && !menu}
    split={split} available={width} reduced={reduced} />;
  return <CallAudio.Provider value={audio}><View style={s.fill}>
  <CallTranscript.Provider value={callTranscript}><PresentCall.Provider value={present}>
  <DismissQuickAdd.Provider value={dismissQuickAdd}><BotDialogHost dismiss={dismissBotDialog}>
  <View accessibilityElementsHidden={!!callPrompt || composing} pointerEvents={composing ? 'none' : 'auto'}
    style={{ flex: 1, flexDirection: 'row', marginTop: display?.minimized ? callStripHeight : 0 }}
    onStartShouldSetResponderCapture={() => { cursor.clear(); return false; }}
    onLayout={({ nativeEvent }) => {
      const next = nativeEvent.layout.width;
      const previous = measuredWidth.current;
      measuredWidth.current = next;
      if (previous !== next && (previous == null || menu || inboxWidthChanged(previous, next, split, showPins))) {
        setWindowWidth(next);
      }
    }}>
    {layout === 'split' && sidebar(layout, !calls?.historyOpen)}
    <MentionProfile.Provider value={showMention}>
      <PortraitProfile.Provider value={openPortrait}>
        <InvitationCreated.Provider value={inviteToast.show}>
        <OpenLocation.Provider value={location.open}>
          <PaneStack menu={!split && menuLayer} menuOpen={!!menu && !calls?.historyOpen}
            profile={!current?.deleted && !current?.saved && !inline ? current : undefined}
            reduce={reduced} route={route} retained={retained} shell={layout === 'split' ? 'split' : mode + (hidden ? '-hidden' : '')}
            overlayWidth={menu || calls?.historyOpen ? windowWidth : undefined} railWidth={layout === 'rail' ? railWidth : 0}>{content}</PaneStack>
        </OpenLocation.Provider>
        </InvitationCreated.Provider>
      </PortraitProfile.Provider>
    </MentionProfile.Provider>
    {!composing && invitationNotice}
    {[maps.detached, location.session].map(session => session && <LocationViewer key={session.token}
      point={session.point} sender={session.sender} reduceMotion={reduced} focus={maps.focus}
      detached={session === maps.detached} detach={location.detach}
      close={() => { maps.close(session.token); if (session === location.session) location.close(); }} />)}
    {layout === 'detail' && signIn.notice && !location.point && !menu && !forwarding && !switching && !preview &&
      <SignInEntry {...signInEntry} top={titleBar + 62} />}
    {signIn.message && <SignInMessage color={c} message={signIn.message} close={signIn.close} />}
    {split && menuLayer}
    {split && calls && <CallHistory key={historyPosition.account} position={historyPosition} reduced={reduced} calls={calls}
      split={split} width={width} fromMenu={!!menu} select={openHistoryChat}/>}
    {fade.mounted && <QuickSwitcher key={switchID} input={switchInput} current={current?.id} recent={visits.current}
      sorted={sorted} open={switching} opacity={fade.opacity} reduced={reduced} close={closeSwitcher} />}
    {mentioned && <MentionCard person={mentioned} close={closePreview}
      open={mentioned.id !== account.id && groupMemberProfile(current, mentioned.id, chat)
        ? () => { setPreview(false); openPortrait(mentioned.id); } : undefined} />}
    {preview === true && current && <ProfilePreview peer={current} pane={layout} reduce={reduced} close={closePreview}
      search={() => find(current.id)} profile={() => open('details')} />}
    {forwarding && <ForwardSheet messages={forwarding} dismiss={dismissForward} reduced={reduced}
      close={(text, sent) => {
        if (sent) conversation.current?.dismissSelection();
        setForwarding(undefined);
        setConfirmation(text ?? '');
        conversation.current?.focus();
      }} />}
    {quality && <DraftQuality request={quality} close={closeQuality} dismiss={dismissQuality} />}
    {chat.nodeUpdates?.visible && <View accessibilityViewIsModal style={[StyleSheet.absoluteFill,
      s.center, { backgroundColor: '#0004', padding: 16, paddingTop: titleBar + 16 }]}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={chat.nodeUpdates.close} />
      <View style={{ width: '100%', maxWidth: 360, maxHeight: '100%', borderRadius: 22, backgroundColor: c.background,
        paddingVertical: 12, paddingHorizontal: 20, gap: 6 }}>
        <ScrollView showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingTop: 6, gap: 6 }}>
          {chat.nodeUpdates.working && !reduced && animationVisible &&
            <ActivityIndicator color={c.primary} accessible={false} />}
          <NodeUpdateControls desktop updates={chat.nodeUpdates} Button={Button} />
        </ScrollView>
        <Button label={desktopNodeUpdate(chat.nodeUpdates).dismiss} onPress={chat.nodeUpdates.close} />
      </View>
    </View>}
    {!!confirmation && <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.center, { padding: 20 }]}>
      <Text numberOfLines={2} accessibilityRole="alert" style={[s.name, { backgroundColor: c.text,
        color: c.background, borderRadius: 12, overflow: 'hidden', paddingVertical: 10, paddingHorizontal: 16 }]}>
        {confirmation}
      </Text>
    </View>}
  </View>
  </BotDialogHost></DismissQuickAdd.Provider>
  {composing && <ComposeSheet animate={compose === 'group' && !reduced} closing={closingGroup}
    onClosed={finishCompose} close={() => dismissCompose.current?.()}>
    <InvitationCreated.Provider value={inviteToast.show}>
      {invitation || compose === 'message' || !groups ?
        <Contacts key={invitation?.id ?? 'message'} ref={dismissCompose} invitation={invitation}
          select={select} close={closeCompose} newGroup={() => setCompose('nestedGroup')} /> :
        <GroupPicker actions={groups} ref={dismissCompose} back={compose === 'nestedGroup'} close={closeCompose}
          created={id => { if (navigation.current === visit) select(id); }} />}
    </InvitationCreated.Provider>
    {invitationNotice}
  </ComposeSheet>}
  </PresentCall.Provider>
  {callPrompt && <CallChooser request={callPrompt} close={() => present(undefined)}/>}
  </CallTranscript.Provider>
  {display && calls && <VoiceCall key={display.id} reduced={reduced} visible={focused && animationVisible} call={display} calls={calls} dismiss={minimize} screenKey={screenKey}/>}
  </View></CallAudio.Provider>;
}
