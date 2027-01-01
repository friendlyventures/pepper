import { type NativeStackHeaderItem, Stack, useFocusEffect, useIsFocused, useLocalSearchParams, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, AppState, BackHandler, Keyboard, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View,
} from 'react-native';
import { scheduleOnRN } from 'react-native-worklets';
import Motion, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { SignInEntry, SignInMessage } from '../SignInMessage';
import { noticeRadius } from '../SystemNotice';
import { useSignInMessage } from '../useSignInMessage';
import { isLightPalette } from '../appearance';
import { useChat } from '../chatContext';
import { useChatBack } from '../ChatBackBadge';
import { chatMuteMenu } from '../chatMuteMenu';
import { draftPreview, messagePreview } from '../chatPreview';
import { appInbox, chatRecents, groupAuthor, inboxContentAt, listChats } from '../groups';
import { contactOnline, contactTyping, type Person, type Message } from '../model';
import { OnlineDot } from '../OnlineDot';
import { chooseNotifications } from '../notificationChoice';
import { incomingDetails } from '../settingsDetails';
import { SettingSwitchRow } from './AppearancePicker';
import { PinnedPreview, pinnedPreviewLabel } from '../PinnedPreview';
import { pinnedPreview, splitPinned } from '../pins';
import { pinBoxShadow, pinDiameter } from '../pinShadow';
import { inboxReceipt, type ReceiptInfo } from '../receipt';
import { TypingPreview } from '../TypingPreview';
import { useChatTimestamp } from '../useChatTimestamp';
import { useConnectionTitle } from '../useConnectionTitle';
import { usePepperNews } from '../usePepperNews';
import { SearchPanel, useGlobalSearch, useSearchJump } from './ChatSearch';
import { ChatSidebar, useChatPanes } from './ChatSidebar';
import { ChatsTitle, RailConnection } from './ChatsTitle';
import { LiveLocationBanner } from './LocationSharing';
import { PositionedList, SearchableContacts, useContactSearch } from './ContactSearch';
import { contactShareHint } from '../invitationLink';
import { RecipientList, useRecipientList } from './RecipientList';
import { ContactForm, ContactLinkNotice, ContactMenu, OutgoingRequests, useContactShare } from './contacts';
import { GroupEditor } from './Groups';
import { DrawerDetails, MainDrawer } from './MainDrawer';
import { useMenuBackLabel } from './MenuPage';
import { PinMenu } from './PinMenu';
import { usePinMotion } from './PinMotion';
import { PinListDrop, usePinDrag } from './PinDrag';
import { PinActions, PinShade } from './PinSpotlight';
import { Screen, useScreen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { WelcomeArt } from './WelcomeArt';
import { UpdateButton } from './UpdateButton';
import { Avatar, avatarTint, ControlSurface, IconButton, Mark, NewsAvatar, SendingClock } from './ui';

const tileInset = 11;
const captionGap = 7;

// Each row of favorites is a virtualized item in the same list as the regular chats.
function pinLayout(width: number) {
  const available = width - 16;
  const columns = Math.max(1, Math.min(3, Math.floor(available / 100)));
  // Base the diameter on a full row, so adding a pin never resizes its neighbors.
  const stride = Math.min(121, Math.floor(available / columns));
  return { columns, stride, diameter: pinDiameter(available / columns) };
}
export const newsChannel = 'pepper-news';
type ListRow = Person | typeof newsChannel | 'requests';
type ChatItem = ListRow | Person[];
const recentKey = (item: ListRow) => typeof item === 'string' ? item : item.id;

function RequestsRow({ count, rail, compact }: { count: number; rail: boolean; compact: boolean }) {
  const router = useRouter();
  const { base, color, s } = useStyles();
  const badge = <View style={[s.unread, rail && s.railCount]}>
    <Text style={s.count} maxFontSizeMultiplier={rail ? 1 : undefined}>{count > 99 ? '99+' : count}</Text>
  </View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={`Requests, ${count} pending`}
    testID="open-requests" onPress={() => router.push('/requests')}
    style={({ pressed }) => [rail ? s.avatar : [s.chat, compact && s.compact, s.requests], pressed && s.highlight]}>
    <View style={s.requestIcon}>
      <SymbolView name="person.badge.plus" size={22} tintColor={color.primary} />
      {rail && badge}
    </View>
    {!rail && <DrawerDetails style={s.requestDetails}>
      <Text style={[base.title, s.name]}>Requests</Text>
      {badge}
      <SymbolView name="chevron.right" size={15} weight="semibold" tintColor={color.muted} />
    </DrawerDetails>}
  </Pressable>;
}

function Preview({ person, last, draft, typing, reduced }: { person: Person; last?: Message; draft?: string; typing?: boolean; reduced: boolean }) {
  const { s, color } = useStyles();
  const author = !person.deleted && person.group && last?.status === 'received' && !last.botNotice
    ? groupAuthor(person, last.sender, last.botAuthorName) : undefined;
  return (
    <View style={s.previewSlot}>
      {/* Keep the original line count so typing never moves the following chats. */}
      <Text aria-hidden={typing} style={[s.preview, typing && s.maskedPreview]} numberOfLines={2}>
        {draft ? <><Text style={s.draft}>Draft: </Text>{draft}</> : <>
          {author && <Text style={s.author} accessibilityLabel={author.bot ? author.name + ', bot: ' : undefined}>{author.name}: </Text>}
          {person.deleted ? 'Deleted account' : last ? messagePreview(last) : person.saved ? 'Save a note' : 'Start a conversation'}
        </>}
      </Text>
      {typing && <View style={s.typing}><TypingPreview color={color.primary} fontSize={15} reduced={reduced} /></View>}
    </View>
  );
}

function Delivery({ status, label, doubleCheck, background }: ReceiptInfo & { background: string }) {
  const { color, s } = useStyles();
  if (status === 'received') return null;
  if (status === 'queued') return <SendingClock />;
  const failed = status === 'failed';
  const filled = status === 'read' || failed;
  const ink = failed ? color.error : color.muted;
  const check = (
    <View style={[s.circle, { borderColor: ink, backgroundColor: filled ? ink : background }]}>
      <SymbolView name={failed ? 'xmark' : 'checkmark'} size={10} weight="bold" tintColor={filled ? background : ink} />
    </View>
  );
  return (
    <View style={s.checks} accessible accessibilityLabel={label}>
      {check}
      {doubleCheck &&
        <View style={[s.overlap, { backgroundColor: background }]}>{check}</View>}
    </View>
  );
}

export function useDetailRail(split: boolean) {
  const { rail, paddingLeft, paddingRight } = useScreen();
  return {
    left: !split && rail && 'left' in rail ? paddingLeft : 0,
    right: rail && 'right' in rail ? paddingRight : 0,
  };
}

export function ChatsFrame({ selected, children }: {
  selected?: string; children: (split: boolean, vertical: boolean) => ReactNode;
}) {
  const screen = useScreen();
  const menuBack = useMenuBackLabel();
  const layout = useChatPanes();
  // A menu drill-down owns a stack entry even when two panes would fit.
  // Keep the original split view beneath it, with its selection intact.
  const panes = selected && menuBack ? undefined : layout;
  const width = panes?.preferred ?? 0;
  const window = useWindowDimensions();
  const android = Platform.OS === 'android';
  const headerWidth = width || window.width - screen.paddingLeft - screen.paddingRight;
  const compactHeader = !screen.vertical && (!!width || (android ? headerWidth : window.width) < 388 || window.fontScale > 1.1);
  // Android's three trailing actions leave room for a fourth 48dp target
  // on phones. Keep the full update notice in the list on narrower panes.
  const [pane, setPane] = useState(headerWidth);
  const compactUpdate = android && compactHeader && (width ? pane : headerWidth) >= 320;
  const showList = !selected || width > 0;
  const { base, color, s } = useStyles();
  const router = useRouter();
  const chat = useChat();
  const status = useConnectionTitle(chat);
  const { show, close: closeCode, dismiss, entryVisible, notice, message: signIn } = useSignInMessage(chat.adminSignIn);
  const entry = {
    show, dismiss, color,
    surface: <ControlSurface radius={noticeRadius} fallback={color.surface} />,
    closeIcon: <SymbolView name="xmark" size={15} weight="semibold" tintColor={color.muted} />,
  };
  useFocusEffect(useCallback(() => closeCode, [closeCode]));
  useEffect(() => {
    if (Platform.OS !== 'android' || !signIn) return;
    // Android's notification shade can cover the window without changing AppState.
    const listener = AppState.addEventListener('blur', closeCode);
    const back = BackHandler.addEventListener('hardwareBackPress', () => { closeCode(); return true; });
    return () => { listener.remove(); back.remove(); };
  }, [closeCode, signIn]);
  const { account, messages, contacts, groups, connection, requests, notifications, unreadByPeer, pinned, setPinned } = chat;
  const incoming = notifications?.incomingCalls;
  const { columns, diameter, stride } = pinLayout(pane);
  const [compose, setCompose] = useState<'message' | 'group'>();
  const close = () => setCompose(undefined);

  const { composerDrafts, botUI } = chat;
  const { latest, rows, activityAt } = useMemo(() => chatRecents(contacts, messages, account.id, botUI),
    [contacts, account.id, messages, botUI]);
  const chats = useMemo(() => listChats(rows, messages, pinned, composerDrafts, botUI), [rows, messages, pinned, composerDrafts, botUI]);
  const { favorites, remaining } = useMemo(() => splitPinned(chats, pinned), [chats, pinned]);
  const news = usePepperNews();
  const publishedAt = news.subscribed && news.latest?.publishedAt;
  const requestCount = connection === 'revoked' ? 0 : (requests?.incoming.length ?? 0) + (groups?.invitations.length ?? 0);
  // Use the same order to lay out the list and measure where an unpinned chat lands.
  const unpinnedRows = useCallback((people: Person[]): ListRow[] => {
    if (!publishedAt && !requestCount) return people;
    const result: ListRow[] = [...people];
    if (publishedAt) {
      const index = people.findIndex(person => activityAt(person) < publishedAt);
      result.splice(index < 0 ? result.length : index, 0, newsChannel);
    }
    if (requestCount) result.unshift('requests');
    return result;
  }, [publishedAt, activityAt, requestCount]);
  const recents = useMemo(() => unpinnedRows(remaining), [unpinnedRows, remaining]);
  const pinsAsRows = !!chat.pinsAsRows;
  const motion = usePinMotion(pinned, setPinned, pinsAsRows ? 0 : Math.ceil(favorites.length / columns));
  const drag = usePinDrag(favorites, chat.movePin, motion, {
    columns, diameter, narrow: !!width, pinsAsRows,
    neighbors(peer) {
      const order = unpinnedRows(chats.filter(person => person.id === peer || !pinned?.includes(person.id))).map(recentKey);
      const index = order.indexOf(peer);
      return { previous: order[index - 1], next: order[index + 1] };
    },
  });
  // The collapsed sidebar renders avatars for both pin preferences. Keep that source through pickup.
  const railDrag = drag && { ...drag, start: (peer: string) => drag.start(peer, true) };
  const held = drag?.pickup && favorites[drag.pickup.from];
  function viewPin(person: Person) {
    drag?.dismissMenu();
    if (person.saved) router.push({ pathname: '/profile', params: { fromPins: '1' } });
    else router.push({ pathname: '/chat-info', params: { peer: person.id, fromPins: '1', selected } });
  }
  const reduced = motion.reduced;
  const items = useMemo(() => {
    if (pinsAsRows) return [...favorites, ...recents];
    const result: ChatItem[] = [];
    for (let i = 0; i < favorites.length; i += columns) result.push(favorites.slice(i, i + columns));
    return result.concat(recents);
  }, [favorites, recents, columns, pinsAsRows]);
  const search = useContactSearch(chats.length || publishedAt ? items : [], 'Search chats and messages');
  const global = useGlobalSearch();
  // A persistent sidebar can enter search at the end of the list. Grow
  // the scroll range before expanding the viewport and release it after
  // the header returns. Android otherwise clamps a few pixels per frame.
  const [reserveSpace, setReserveSpace] = useState(global.open);
  const searchProgress = useSharedValue(global.open ? 1 : 0);
  useEffect(() => {
    const target = global.open ? 1 : 0;
    if (reduced || target) setReserveSpace(!!target);
    searchProgress.value = reduced ? target : withTiming(target, {
      duration: 290, easing: Easing.bezier(0.28, 0, 0.2, 1),
    }, finished => {
      if (finished && !target) scheduleOnRN(setReserveSpace, false);
    });
  }, [global.open, reduced, searchProgress]);
  const barHeight = android ? s.appBar.minHeight : base.bar.minHeight;
  const titleStyle = useAnimatedStyle(() => ({
    marginTop: -barHeight * searchProgress.value, opacity: Math.max(0, 1 - 2 * searchProgress.value),
  }));
  const persistent = !!panes && !panes.fixed && panes.tablet;
  const jump = useSearchJump();
  const timestamp = useChatTimestamp();

  function open(person: Person, message?: Message) {
    close();
    if (global.open && !message) {
      Keyboard.dismiss();
      global.session.select('chat:' + person.id);
    }
    const ticket = message && jump.request(person.id, message, person.id !== selected);
    if (person.id === selected) return;
    const route = { pathname: '/conversation' as const, params: { peer: person.id, ...(ticket && { ticket }) } };
    if (selected) router.replace(route);
    else router.navigate(route);
  }

  function renderRecent(item: ListRow, rail = false) {
    const cell = motion.cell(recentKey(item), rail || pinsAsRows);
    if (item === 'requests') return <Animated.View {...cell}>
      <RequestsRow count={requestCount} rail={rail} compact={!!width} />
    </Animated.View>;
    if (item !== newsChannel) return <Animated.View {...cell}>
      {rail ? avatarButton(item, true) : renderRow({ item })}
    </Animated.View>;
    const { latest: post, unread } = news;
    if (!post) return null;
    const active = selected === newsChannel;
    const badge = unread > 0 && <View style={[s.unread, rail && s.railCount]}>
      <Text style={s.count} maxFontSizeMultiplier={1}>{unread}</Text>
    </View>;
    return <Animated.View {...cell}>
      <Pressable testID="open-pepper-news" accessibilityRole="button" accessibilityState={{ selected: active }}
        accessibilityLabel={['Pepper News', 'Official channel', unread > 0 && unread + ' unread', post.title].filter(Boolean).join(', ')}
        onPress={() => {
          if (active) return;
          if (selected) router.replace('/news');
          else router.navigate('/news');
        }}
        style={({ pressed }) => [rail ? s.avatar : [s.chat, !!width && s.compact], (pressed || active) && s.highlight]}>
        <View><NewsAvatar size={width ? 44 : 56} />{rail && badge}</View>
        {!rail && <DrawerDetails style={s.details}>
          <View style={s.line}>
            <View style={[s.name, { flexDirection: 'row', alignItems: 'center', gap: 4 }]}>
              <Text numberOfLines={1} style={[base.title, { flexShrink: 1 }]}>Pepper News</Text>
              <SymbolView name="checkmark.seal.fill" size={16} tintColor={color.primary} />
            </View>
            <Text numberOfLines={1} style={base.note}>{timestamp(post.publishedAt)}</Text>
          </View>
          <View style={s.line}>
            <Text style={[s.previewSlot, s.preview]} numberOfLines={2}>{post.title} · {post.body}</Text>
            {badge}
          </View>
        </DrawerDetails>}
      </Pressable>
    </Animated.View>;
  }

  function renderRow({ item: person }: { item: Person }, previewPinned?: boolean) {
    const ghost = previewPinned !== undefined;
    const favorite = previewPinned ?? !!pinned?.includes(person.id);
    const rowPin = pinsAsRows && favorite && !global.open;
    const mute = chatMuteMenu(chat, person);
    const background = rowPin ? color.panel : color.background;
    const app = appInbox(chat, person.id);
    const last = app ? undefined : latest.get(person.id);
    const unread = app?.unread ?? unreadByPeer?.[person.id] ?? 0;
    const composing = !app && contactTyping(person, chat);
    const draft = !app && !unread && !person.deleted ? draftPreview(composerDrafts?.[person.id]) : undefined;
    const receipt = !draft && inboxReceipt(person, last, account.id);
    const contentAt = app?.createdAt ?? inboxContentAt(chat, person.id, last);
    const active = selected === person.id;
    const present = contactOnline(person, chat);
    const size = width ? 44 : 56;
    return (
      <PinMenu person={person} pinned={favorite} mute={mute}
        drag={rowPin && !ghost ? drag : undefined}
        viewProfile={rowPin && !ghost ? () => viewPin(person) : undefined}
        setPinned={ghost ? undefined : global.open ? setPinned : motion.toggle}
        onPress={() => open(person)} testID={ghost ? undefined : 'contact-' + person.name} accessibilityRole="button"
        accessibilityState={{ selected: active }}
        accessibilityValue={rowPin || present || mute?.muted ? {
          text: [rowPin && 'Pinned', present && 'Online', mute?.muted && mute.status].filter(Boolean).join(', '),
        } : undefined}
        style={({ pressed }) => [s.chat, !!width && s.compact, motion.restoring && s.mask, rowPin && s.pinnedRow,
          (pressed || active) && s.highlight]}>
        {({ pressed }) => <>
          <Animated.View style={[{ alignSelf: 'flex-start' }, !pinsAsRows && motion.avatar(person.id)]}>
            <Avatar person={person} size={size} />
            <OnlineDot size={size} online={present} reduceMotion={reduced} colors={color}
              background={pressed || active ? color.surface : background} />
          </Animated.View>
          <DrawerDetails style={s.details}>
            <View style={s.line}>
              <View style={s.nameLine}>
                <Text numberOfLines={1} style={[base.title, s.chatName]} accessibilityLabel={person.bot ? person.name + ', bot' : undefined}>{person.name}</Text>
                {mute?.muted && <SymbolView name="bell.slash" size={14} tintColor={color.muted} />}
              </View>
              {contentAt > 0 && !draft && <Text numberOfLines={1} style={base.note}>{timestamp(contentAt)}</Text>}
            </View>
            <View style={s.line}>
              {app ? <Text style={[s.previewSlot, s.preview]} numberOfLines={2}>{app.preview}</Text> :
                <Preview person={person} last={last} draft={draft} typing={composing} reduced={reduced} />}
              {receipt && <Delivery {...receipt} background={pressed || active ? color.surface : background} />}
              {rowPin && !unread && <View style={s.rowPin} aria-hidden>
                <SymbolView name="pin.fill" size={14} tintColor={color.muted} />
              </View>}
              {unread > 0 && <View style={[s.unread, mute?.muted && s.quiet]}>
                <Text style={s.count} accessibilityLabel={unread + ' unread'}>{unread > 99 ? '99+' : unread}</Text>
              </View>}
            </View>
          </DrawerDetails>
        </>}
      </PinMenu>
    );
  }

  function avatarButton(person: Person, compact: boolean, ghost = false, lifted = false) {
    const active = selected === person.id;
    const favorite = ghost ? !pinned?.includes(person.id) : !!pinned?.includes(person.id);
    const mute = chatMuteMenu(chat, person);
    const app = appInbox(chat, person.id);
    const unread = app?.unread ?? unreadByPeer?.[person.id] ?? 0;
    const label = person.group ? person.name : person.name.trim().split(/\s+/, 1)[0];
    const present = contactOnline(person, chat);
    const size = compact ? 44 : diameter;
    const pin = favorite && !ghost && (app
      ? unread > 0 && { kind: 'text' as const, text: app.preview }
      : pinnedPreview(person, latest.get(person.id), unread, account.id, contactTyping(person, chat))
        ?? (!unread && !person.deleted && draftPreview(composerDrafts?.[person.id]) ? { kind: 'text' as const, text: 'Draft' } : undefined));
    const unreadDot = unread > 0 && <View style={[s.unreadDot, compact && s.railDot, mute?.muted && s.quiet]} />;
    return (
      <PinMenu person={person} pinned={favorite} mute={mute} setPinned={ghost || lifted ? undefined : motion.toggle}
        drag={favorite && !ghost && !lifted ? (compact ? railDrag : drag) : undefined}
        liftHeight={compact ? 0 : tileInset + diameter + captionGap}
        viewProfile={favorite && !ghost && !lifted ? () => viewPin(person) : undefined}
        testID={ghost || lifted ? undefined : 'contact-' + person.name} accessibilityRole="button"
        accessibilityLabel={[person.name, person.bot && 'Bot', favorite && 'Pinned', mute?.muted && mute.status,
          unread > 0 && unread + ' unread', pin && pinnedPreviewLabel(pin)].filter(Boolean).join(', ')}
        accessibilityValue={present ? { text: 'Online' } : undefined}
        accessibilityState={{ selected: active }} onPress={() => open(person)}
        style={({ pressed }) => compact ? [s.avatar, !lifted && (pressed || active) && s.highlight] : [s.tile, android && pressed && base.pressed]}>
        <View style={!compact && {
          borderRadius: diameter / 2, backgroundColor: color.background,
          boxShadow: pinBoxShadow(diameter, isLightPalette(color), avatarTint(person, color)),
        }}>
          <Avatar person={person} size={size} />
          {!compact && active && <View style={[s.ring, { borderRadius: diameter / 2 + 5 }]} />}
          <OnlineDot size={size} online={present} reduceMotion={reduced} colors={color}
            background={compact && active ? color.surface : color.background} />
          {compact && (favorite || mute?.muted) && <View style={s.pin}>
            <SymbolView name={mute?.muted ? 'bell.slash' : 'pin.fill'} size={11} tintColor={mute?.muted ? color.muted : color.primary} />
          </View>}
          {pin && <PinnedPreview preview={pin} size={size} stride={compact ? undefined : stride} frame={color.background} reduced={reduced} />}
          {compact && (favorite ? unreadDot : unread > 0 && <View style={[s.unread, s.railCount, mute?.muted && s.quiet]}>
            <Text style={s.count} maxFontSizeMultiplier={1}>{unread > 99 ? '99+' : unread}</Text>
          </View>)}
        </View>
        {!compact && <View style={s.caption}>
          {unreadDot}
          <Text numberOfLines={1} style={[base.note, s.label, unread > 0 && s.unreadName, active && s.selected]}>{label}</Text>
          {mute?.muted && <SymbolView name="bell.slash" size={12} tintColor={color.muted} />}
        </View>}
      </PinMenu>
    );
  }

  // Keep the measured drop targets fixed. UIKit otherwise autoscrolls
  // near the edges and can leave Search partially revealed on cancel.
  const scrollEnabled = !PinListDrop || !drag?.pickup;
  function listStage(list: ReactNode, compact = false) {
    return <View ref={motion.mountStage} style={[base.screen, s.viewport]}>
      {PinListDrop ? <PinListDrop style={base.screen} landing={drag?.pickup?.landing}
        onPinDropFinished={({ nativeEvent }) => motion.landed(nativeEvent.dropID)}>{list}</PinListDrop> : list}
      {motion.departing((id, tile) => {
        const person = contacts.find(contact => contact.id === id);
        if (!person) return null;
        return compact || (tile && !pinsAsRows) ? avatarButton(person, compact, true) : renderRow({ item: person }, tile);
      })}
    </View>;
  }

  // A capability refresh must never move Settings or replace a button
  // under a finger. Only the Calls destination depends on a working engine.
  const mainMenu = connection !== 'demo' && connection !== 'revoked';
  const focused = useIsFocused();
  type Visit = { notificationVisit?: string; shareVisit?: string };
  const { widget, notificationVisit, shareVisit } = useLocalSearchParams<Visit & { widget?: string }>();
  const [origin, setOrigin] = useState<Visit & { selected?: string }>();
  const drawer = !!origin;
  useFocusEffect(useCallback(() => {
    if (selected || !widget) return;
    router.setParams({ widget: undefined });
    if (!mainMenu || compose) return;
    setOrigin(undefined);
    if (widget === 'compose') setCompose('message');
  }, [selected, widget, router, mainMenu, compose, setOrigin]));
  // Only a destination opened from the drawer should return to it. Unrelated
  // navigation (like a notification) still closes an unattended drawer.
  const visiting = useRef(false);
  useFocusEffect(useCallback(() => {
    visiting.current = false;
    return () => { if (!visiting.current) setOrigin(undefined); };
  }, [setOrigin]));
  function visit(action: () => void) {
    if (visiting.current) return;
    visiting.current = true;
    action();
  }
  // Expanding a call over a child page must not erase the return path.
  // A notification or share can retarget this same route without blurring it.
  const call = chat.calls?.current;
  if (origin && (!mainMenu || (focused && call && !call.minimized) || origin.selected !== selected ||
    origin.notificationVisit !== notificationVisit || origin.shareVisit !== shareVisit)) setOrigin(undefined);
  const openMenu = () => {
    if (!mainMenu) return router.navigate('/settings');
    setOrigin(drawer ? undefined : { selected, notificationVisit, shareVisit });
  };
  const menuIcon = mainMenu ? 'line.3.horizontal' : 'gearshape';
  const menuLabel = mainMenu ? 'Main menu' : 'Settings';
  const menuID = mainMenu ? 'open-main-menu' : 'open-settings';
  const composeMessage = () => { setOrigin(undefined); setCompose('message'); };
  const settings = <IconButton name={menuIcon} label={menuLabel} testID={menuID} onPress={openMenu} />;
  const newMessage = <IconButton name="square.and.pencil" label="New message" onPress={composeMessage} filled />;
  const { sharing, share, progress, notice: linkCreated, dismissNotice } = useContactShare(requests);
  // An empty cache before the first sync is not evidence of an empty account.
  const waiting = !items.length && !requests?.outgoing.length && !search.query.trim() && mainMenu &&
    (connection !== 'online' || chat.checkingConnection || chat.catchingUp);
  const menu = !mainMenu && requests && connection !== 'revoked' && <ContactMenu requests={requests} share={share} sharing={sharing} />;
  const shareContact = requests && connection !== 'revoked' && (
    <Pressable accessibilityRole="button" testID="share-my-contact" onPress={share}
      disabled={sharing} accessibilityState={{ busy: sharing, disabled: sharing }}
      style={({ pressed }) => [s.invite, (pressed || sharing) && base.pressed]}>
      {sharing && android ? <ActivityIndicator color={color.primary} /> :
        <SymbolView name="square.and.arrow.up" size={24} tintColor={color.primary} />}
      <View style={s.detail}>
        <Text style={[base.title, { color: color.primary }]}>Share my contact</Text>
        <Text style={base.note}>{contactShareHint}</Text>
      </View>
    </Pressable>
  );
  const listBar = screen.vertical && showList;
  const detailBar = screen.vertical && !showList;
  const back = useChatBack(detailBar ? unreadByPeer : undefined, selected ?? '', global.open);
  const avatars = <>
    {!screen.vertical && <View style={[s.tools, { marginTop: screen.topBar?.marginTop }]}>{settings}</View>}
    {status && <RailConnection status={status} reduced={reduced} />}
    <UpdateButton compact />
    {entryVisible && <SignInEntry {...entry} rail />}
    {listStage(<PositionedList position={global.rail} data={[...favorites, ...recents]} keyExtractor={recentKey} scrollEnabled={scrollEnabled}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      renderItem={({ item }) => renderRecent(item, true)} />, true)}
    {!screen.vertical && <View style={[s.tools, { marginBottom: screen.bottom }]}>{menu}{newMessage}</View>}
  </>;
  const contactHint = mainMenu && requests ? 'Already have a link? Choose Add contact in Main menu → Contacts.'
    : menu ? 'Already have a link? Choose Add contact in More (…).' : 'Open a contact invitation to get started.';
  // Extend the entire hit-test path down to the conversation. A leading
  // rail beside the sidebar still belongs to the list.
  const rail = useDetailRail(!!width);
  return (
    <Screen extendBottom extendTop>
      {!compose && progress}
      {!compose && linkCreated && <ContactLinkNotice dismiss={dismissNotice}
        beforeManage={drawer ? () => { visiting.current = true; } : undefined} />}
      <Stack.Screen options={{
        // A back swipe would uncover another copy of this same chat list.
        ...(selected && Platform.OS === 'ios' && { gestureEnabled: !width }),
        // Use one native leading item for the entire conversation so UIKit
        // can badge it without adding a second chevron on the Duo rail.
        headerBackVisible: !showList && !detailBar,
        unstable_headerLeftItems: listBar ? () => [{
          type: 'button', label: menuLabel, accessibilityLabel: menuLabel, identifier: menuID,
          icon: { type: 'sfSymbol', name: menuIcon }, onPress: openMenu,
        }] : detailBar ? () => [{
          type: 'button', label: menuBack ?? back.label, accessibilityLabel: menuBack ?? back.label, identifier: 'chat-back',
          icon: { type: 'sfSymbol', name: 'chevron.backward' },
          badge: !menuBack && back.badge ? {
            value: back.badge, style: { backgroundColor: color.primary, color: color.onPrimary },
          } : undefined,
          onPress: () => router.canGoBack() ? router.back() : router.replace('/'),
        }] : undefined,
        unstable_headerRightItems: listBar ? () => {
          const items: NativeStackHeaderItem[] = [{
            type: 'button', label: 'New message', identifier: 'new-message',
            icon: { type: 'sfSymbol', name: 'square.and.pencil' }, onPress: composeMessage,
          }];
          if (menu && requests) items.push({
            type: 'menu', label: 'More', identifier: 'contact-menu', disabled: sharing,
            icon: { type: 'sfSymbol', name: 'ellipsis' },
            menu: { items: [
              { type: 'action', label: 'Add contact', icon: { type: 'sfSymbol', name: 'person.badge.plus' }, onPress: requests.add },
              { type: 'action', label: 'Share my contact', icon: { type: 'sfSymbol', name: 'square.and.arrow.up' }, onPress: share },
            ] },
          });
          return items;
        } : undefined,
      }} />
      <MainDrawer visible={drawer} close={() => setOrigin(undefined)} visit={visit}
        newGroup={() => setCompose('group')} listWidth={width}
        style={selected ? { marginLeft: -rail.left, marginRight: -rail.right } : undefined}
        detail={children(width > 0, screen.vertical)}>
        {showList && <ChatSidebar panes={panes} compact={avatars}>
          <Motion.View style={titleStyle} pointerEvents={global.open ? 'none' : 'auto'} aria-hidden={global.open}>
            <View style={[base.bar, s.header, width > 0 && s.narrow, android && s.appBar, android && pane < 320 && s.tight,
              width ? { marginTop: screen.topBar?.marginTop } : screen.topBar]}>
              {!screen.vertical && (!android || mainMenu) && settings}
              <ChatsTitle status={status} reduced={reduced} {...search.titleProps} />
              {!global.open && (!compactHeader || compactUpdate) && <UpdateButton compact={compactUpdate} />}
              {!screen.vertical && (android && !mainMenu ? <>{settings}{newMessage}{menu}</> : <>{menu}{newMessage}</>)}
            </View>
          </Motion.View>
          {entryVisible && <SignInEntry {...entry} />}
          <LiveLocationBanner contacts={contacts} />
          <SearchPanel session={global.session} open={global.open} split={!!width} activate={() => global.setOpen(true)} progress={searchProgress}
            close={() => {
              Keyboard.dismiss();
              global.session.type('');
              global.session.filterBy('all');
              global.setOpen(false);
            }}
            choose={({ person, message }) => open(person, message)}
            render={panel => listStage(<SearchableContacts search={search} chats={panel}
            persistent={persistent} position={persistent ? global.tablet : global.chats}
            scrollEnabled={scrollEnabled}
            automaticallyAdjustKeyboardInsets bottomClearance={android ? 0 : screen.bottom}
            contentContainerStyle={android ? s.content : { flexGrow: 1 }}
            keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled"
            header={<>
              {compactHeader && !compactUpdate && <UpdateButton />}
              {notifications?.offer && <View style={s.offer}>
                <Text style={base.copy}>Get notified about new messages on this device, with or without previews.</Text>
                {incoming && <SettingSwitchRow title="Incoming voice calls" value={incoming.wanted}
                  disabled={notifications.busy || incoming.busy} onValueChange={incoming.change} />}
                <Pressable accessibilityRole="button" disabled={notifications.busy}
                  style={({ pressed }) => [s.primary, pressed && base.pressed]} onPress={() => chooseNotifications(notifications)}>
                  <Text style={[base.title, { color: color.onPrimary }]}>Set up notifications</Text>
                </Pressable>
                <Pressable accessibilityRole="button" disabled={notifications.busy} style={s.choice} onPress={notifications.dismiss}>
                  <Text style={base.copy}>Not now</Text>
                </Pressable>
              </View>}
              {!notifications?.offer && incoming?.wanted && !incoming.enabled && incoming.ready &&
                !chat.calls?.current && <View style={s.offer}>
                  <Text style={base.title}>Incoming voice calls</Text>
                  <Text style={base.copy}>{incomingDetails}</Text>
                  {incoming.error && <Text accessibilityRole="alert" style={base.copy}>{incoming.error}</Text>}
                  <Pressable accessibilityRole="button" disabled={incoming.busy} onPress={() => incoming.change(true)}
                    style={({ pressed }) => [s.primary, pressed && base.pressed]}>
                    <Text style={[base.title, { color: color.onPrimary }]}>{incoming.busy ? 'Setting up…'
                      : incoming.error ? 'Try again' : 'Allow calls'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={incoming.busy} style={s.choice} onPress={() => incoming.change(false)}>
                    <Text style={base.copy}>Turn off</Text>
                  </Pressable>
                </View>}
              {!waiting && !chats.length && !requestCount && shareContact && <>
                {!requests?.outgoing.length && <View style={s.garden}><WelcomeArt /></View>}
                {shareContact}
              </>}
            </>}
            data={items}
            onLayout={event => setPane(event.nativeEvent.layout.width)}
            keyExtractor={item => Array.isArray(item) ? 'pins-' + item[0].id : recentKey(item)}
            renderItem={({ item }) => Array.isArray(item)
              ? <View style={s.favorites}>{item.map(person => {
                const cell = motion.cell(person.id);
                return <Animated.View key={person.id} ref={cell.ref} style={[s.slot, cell.style]}>
                  {avatarButton(person, false)}
                </Animated.View>;
              })}</View>
              : renderRecent(item)}
            ListFooterComponent={<>
              {!chats.length && requestCount > 0 && shareContact}
              {requests && connection !== 'revoked' && <OutgoingRequests people={requests.outgoing} />}
              {persistent && (global.open || reserveSpace) && <View style={{ height: barHeight }} />}
            </>}
            ListEmptyComponent={(!chats.length && requests?.outgoing.length) || (waiting && !status) ? undefined :
              waiting ? <View style={s.empty}>
                <Text style={base.copy}>Waiting for chats…</Text>
                {connection === 'offline' && !chat.catchingUp && chat.reconnect && <Pressable onPress={chat.reconnect} accessibilityRole="button"
                  style={({ pressed }) => [s.choice, pressed && base.pressed]}>
                  <Text style={[base.title, { color: color.primary }]}>Reconnect</Text>
                </Pressable>}
              </View> :
              <View style={s.empty}>
                {(chats.length > 0 || !shareContact) && <>
                  <Mark />
                  <Text style={base.title}>{chats.length ? 'No matches' : 'No contacts yet'}</Text>
                </>}
                <Text style={[base.copy, s.hint]}>{chats.length ? 'Try another name.' : contactHint}</Text>
              </View>
            }
          />)}>
            <PositionedList position={global.recents} data={rows} keyExtractor={person => person.id} renderItem={renderRow}
              keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
              contentInset={{ bottom: screen.bottom }} contentContainerStyle={s.content} />
          </SearchPanel>
        </ChatSidebar>}
      </MainDrawer>
      {/* Android lifts the pin over both panes in window coordinates. UIKit owns the iOS preview. */}
      {android && drag && <View style={s.pinLift} pointerEvents="none">
        {drag.pickup && <PinShade band={drag.pickup.band} reduced={reduced} />}
        {drag.overlay((person, compact) => !compact && pinsAsRows
          ? renderRow({ item: person }, true) : avatarButton(person, compact, false, true))}
      </View>}
      {drag?.menuOpen && drag.pickup && held && <PinActions frame={drag.pickup.anchor} reduced={reduced}
        group={!!held.group} mute={chatMuteMenu(chat, held)} onDismiss={drag.dismissMenu} onProfile={() => viewPin(held)}
        onUnpin={() => {
          drag.dismissMenu();
          motion.toggle?.(held.id, false);
        }} />}
      {!showList && notice && <SignInEntry {...entry} top={screen.paddingTop + 62} />}
      {/* Keep Android in this window. A separate dialog window itself causes a blur. */}
      {signIn && (android ? <SignInMessage color={color} message={signIn} close={closeCode} /> :
        <Modal transparent visible onRequestClose={closeCode} animationType="none">
          <SignInMessage color={color} message={signIn} close={closeCode} insets={screen} />
        </Modal>)}
      {compose && <NewMessage start={compose} open={person => { setOrigin(undefined); open(person); }} close={close} share={share} sharing={sharing}>
        {progress}
        {linkCreated && <ContactLinkNotice dismiss={dismissNotice} beforeManage={close} />}
      </NewMessage>}
    </Screen>
  );
}

function NewMessage({ start, open, close, share, sharing, children }: {
  start: 'message' | 'group'; open: (person: Person) => void; close: () => void;
  share: () => void; sharing: boolean; children: ReactNode;
}) {
  const { groups, requests } = useChat();
  const list = useRecipientList();
  const [page, setPage] = useState<'message' | 'group' | 'contact'>(start);
  const [link, change] = useState('');
  const [saving, setSaving] = useState(false);
  function back() {
    change('');
    setPage('message');
  }
  return <GroupEditor creating={page === 'group'} open={open} close={close}
    back={page !== start ? back : undefined}
    page={{ title: page === 'contact' ? 'Add contact' : 'New message', pending: saving || sharing }}>
    {page === 'contact' && requests ?
      <ContactForm link={link} change={change} requests={requests} close={back} pending={saving} setPending={setSaving} /> :
      <RecipientList {...list} open={open} share={share} sharing={sharing}
        newGroup={groups && (() => setPage('group'))} add={() => setPage('contact')} />}
    {children}
  </GroupEditor>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  tools: { alignItems: 'center', gap: 8, paddingVertical: 7 },
  avatar: { alignItems: 'center', paddingVertical: 9 },
  favorites: { flexDirection: 'row', justifyContent: 'center', paddingHorizontal: 8 },
  viewport: { overflow: 'hidden' },
  pinLift: { ...StyleSheet.absoluteFill, zIndex: 2 },
  slot: { flex: 1, maxWidth: 121 },
  tile: { paddingVertical: tileInset, alignItems: 'center', gap: captionGap },
  caption: { maxWidth: '94%', flexDirection: 'row', gap: 4, alignItems: 'center' },
  unreadName: { fontWeight: '600' },
  unreadDot: { width: 11, height: 11, borderRadius: 5.5, backgroundColor: color.primary },
  railDot: { position: 'absolute', top: -4, start: -7 },
  railCount: { position: 'absolute', top: -5, end: -6, paddingHorizontal: 4 },
  label: { flexShrink: 1, textAlign: 'center' },
  selected: { color: color.primary },
  ring: { position: 'absolute', inset: -5, borderWidth: 2, borderColor: color.primary },
  pin: { position: 'absolute', bottom: -3, start: -4, backgroundColor: color.background,
    width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  header: { paddingHorizontal: 20, gap: 8 },
  narrow: { paddingHorizontal: 12, gap: 6 },
  appBar: { paddingEnd: 8, gap: 4, minHeight: 64 },
  tight: { paddingStart: 12, paddingEnd: 4, gap: 0 },
  content: { flexGrow: 1, paddingBottom: 32 },
  offer: { backgroundColor: color.surface, borderRadius: 20, padding: 16, paddingBottom: 6,
    marginHorizontal: 16, marginVertical: 10, gap: 6 },
  primary: { backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center',
    borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, minHeight: 48, marginTop: 6 },
  choice: { alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  invite: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 17,
    backgroundColor: color.surface, borderRadius: 18, marginHorizontal: 20, marginTop: 12 },
  detail: { flex: 1, gap: 3 },
  chat: { flexDirection: 'row', gap: 12, paddingHorizontal: 20, paddingVertical: 11 },
  requests: { alignItems: 'center', paddingVertical: 6 },
  requestDetails: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  requestIcon: { width: 44, height: 44, borderRadius: 22, backgroundColor: color.surface,
    alignItems: 'center', justifyContent: 'center' },
  // As a row slides down, reveal the restored chat just behind its top edge.
  mask: { backgroundColor: color.background },
  pinnedRow: { backgroundColor: color.panel },
  rowPin: { minWidth: 18, height: 18, opacity: 0.7, alignItems: 'center', justifyContent: 'center' },
  compact: { paddingHorizontal: 12, gap: 10, paddingVertical: 9 },
  details: { flex: 1, gap: 2 },
  nameLine: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { flex: 1, letterSpacing: -0.2 },
  chatName: { flexShrink: 1, letterSpacing: -0.2 },
  quiet: { backgroundColor: color.muted },
  previewSlot: { flex: 1 },
  preview: { fontSize: 15, lineHeight: 18, color: color.muted },
  maskedPreview: { opacity: 0 },
  author: { color: color.text, fontWeight: '500' },
  draft: { color: color.primary, fontWeight: '600' },
  typing: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row' },
  line: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  checks: { height: 18, flexDirection: 'row', alignItems: 'center' },
  circle: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.2, alignItems: 'center', justifyContent: 'center' },
  overlap: { padding: 1, borderRadius: 8, marginLeft: -6, marginRight: -1 },
  unread: { backgroundColor: color.primary, borderRadius: 12, minWidth: 20, paddingHorizontal: 6, paddingVertical: 2 },
  count: { color: color.onPrimary, fontSize: 12, fontWeight: '600', lineHeight: 16, textAlign: 'center' },
  highlight: { backgroundColor: color.surface },
  garden: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 20, marginTop: 20 },
  empty: { alignItems: 'center', padding: 24, gap: 12 },
  hint: { alignSelf: 'center', textAlign: 'center', maxWidth: 296 },
}));
