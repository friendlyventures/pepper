import { appRoute } from '../../shared/botSurfaces';
import type { BotDestination } from '../../shared/botSurfaces';
import type { SearchActions } from '../../shared/searchActions';
import { LocationWindowContext, useLocationWindow } from '../../shared/useLocationViewer';
import { DetachedLocation } from './Location';
import { pendingRequests, requestRowHeight, requestRowKey, withRequests } from '../../shared/incoming';
import { discardDraftFile } from './attachmentIO';
import { discardDesktopMedia } from '../../shared/desktopMedia';
import { hasUpdateDraft } from '../../shared/composer';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { navigatePane } from './navigation';
import { Bell, BellOff, Bookmark, CircleAlert, ChevronRight, Phone, Pin, Search, SlidersHorizontal, X, Settings as SettingsIcon, SquarePen, UsersRound, UserRoundPlus } from 'lucide-react';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { CallAudio, CallTranscript, historyLabel, useCalls, useCallShell } from '../../shared/useCalls';
import { CallHistory, releasePlayback, useCallVideoFocus, VoiceCall } from './Calls';
import { SendingClock } from './SendingClock';
import { settingsTitles, isSettingsSection, type SettingsSection } from '../../../mobile/settingsSections';
import { useChat } from '../../../mobile/chatContext';
import type { Invitation } from '../../../mobile/contactLink';
import { inboxContentAt, isGroupId } from '../../../mobile/groups';
import { chatBackLabel } from '../../../mobile/jumpToLatest';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message, Person } from '../../../mobile/model';
import { pinnedPhotoLayout } from '../../../mobile/pins';
import { colorsById, isDarkTheme, useAppearance } from '../../../mobile/appearance';
import { pinBoxShadow } from '../../../mobile/pinShadow';
import { pinTint } from '../../shared/avatar';
import type { ReceiptInfo } from '../../../mobile/receipt';
import { useChatTimestamp } from '../../../mobile/useChatTimestamp';
import { useMediaSource } from '../../../mobile/useMediaSource';
import { searchFilters, searchLabel, useChatSearch, type SearchFilter, type SearchResult } from '../../../mobile/useChatSearch';
import { SignInEntry, SignInMessage } from './SignInMessage';
import { useSignInMessage } from '../../../mobile/useSignInMessage';
import { emptyNotice } from '../../shared/transcript';
import { inboxChats, inboxRow } from '../../shared/inbox';
import { chatListKey, createChatListCursor } from '../../shared/chatListKeys';
import { type MenuDestination, useMenuVisit } from '../../shared/useMenuVisit';
import { accountNavigation, type AccountPanel, filterLayout, inboxFilters, inboxLayout, inboxSearchBar, pinGrid,
  railWidth, rowHeight, searchRowHeight, sidebarWidth, splitSidebar, windowMode } from '../../shared/inboxLayout';
import { Avatar, Mark, NewsAvatar, OnlineDot } from './Avatar';
import { Conversation, type Draft, type ReadingPosition } from './Conversation';
import { Glass } from './Glass';
import { usePepperNews, type NewsPost } from '../../../mobile/usePepperNews';
import { newsLabel, newsRowKey, newsTitle, withNews } from '../../shared/news';
import { News, NewsTitle } from './News';
import { useSidebarStatus } from '../../shared/sidebarStatus';
import { ConnectionHint } from './ConnectionHint';
import { QuickSwitcher } from './QuickSwitcher';
import { visitChat } from '../../shared/quickSwitcher';
import { flushSync } from 'react-dom';
import { useConversationSearch } from '../../../mobile/useConversationSearch';
import { ChatSearch, ClearSearch, SearchRow } from './ChatSearch';
import { OverlayScrollbar } from './OverlayScrollbar';
import { GifPosterContext, GifPosters } from './gifPosters';
import { PanelHeader } from './Sheet';
import { GroupPicker } from './Groups';
import { useNotificationOpen } from './notifications';
import { Contacts, Profile, type ProfileHandle } from './Profile';
import { InvitationSettings, Settings } from './Settings';
import { InvitationCreated, useInvitationToast } from '../../shared/InvitationActions';
import { choiceMenu, pinMenu } from './shell';
import { changePin } from './pinMotion';
import { usePinReorder } from './pinReorder';
import { setUpdateBusy } from './updates';

type Panel = 'requests' | 'news' | AccountPanel | 'contacts' | null;

function Badge({ count }: { count: number }) {
  return count > 0 ? <span className="win-badge">{count > 99 ? '99+' : count}</span> : null;
}

function PinnedPhoto({ message, size }: { message: Message; size: number }) {
  const { source, failed } = useMediaSource(message, true);
  const [ready, setReady] = useState(false);
  if (!source) return null;
  const { radius, corner, inset, ...frame } = pinnedPhotoLayout(size);
  const radii = (r: number, left: number) => `${r}px ${r}px ${r}px ${left}px`;
  return <span className="win-pin-preview" aria-hidden hidden={!ready}
    style={{ ...frame, padding: inset, borderRadius: radii(radius, corner) }}>
    <img src={source} alt="" draggable={false} decoding="async"
      style={{ borderRadius: radii(radius - inset, corner - inset) }}
      onLoad={event => void event.currentTarget.decode().then(() => setReady(true), failed)} onError={failed} />
  </span>;
}

function ReceiptCheck({ underneath = false }: { underneath?: boolean }) {
  // The overlapping circle covers the right six points of the first glyph.
  // Center its check in the remaining crescent so both ticks stay legible.
  return <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" aria-hidden>
    <circle cx="7" cy="7" r="5.65" strokeWidth="1.2" />
    <path d={underneath ? 'M3 7.1 4.85 9.1 7.65 5' : 'M4.1 7.1 6.25 9.3 9.95 4.85'}
      strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function Receipt({ status, label, doubleCheck }: ReceiptInfo) {
  if (status === 'received') return null;
  if (status === 'queued') return <SendingClock />;
  return <span role="img" aria-label={label} className={'win-state ' + status}>
    {status === 'failed' ? <CircleAlert size={14} /> : <ReceiptCheck underneath={doubleCheck} />}
    {doubleCheck && <ReceiptCheck />}
  </span>;
}

function ChannelRow({ post, unread, rail, active, select }: {
  post: NewsPost; unread: number; rail: boolean; active: boolean; select: () => void;
}) {
  const timestamp = useChatTimestamp();
  return <button className="win-chat-row" data-channel={newsRowKey} aria-current={active} title={rail ? newsTitle : undefined}
    style={{ height: rowHeight }} aria-label={newsLabel(post, unread)} onClick={select}>
    <NewsAvatar size={44} />
    {rail ? <Badge count={unread} /> : <span className="win-row-main">
      <span className="win-row-line">
        <NewsTitle />
        <time>{timestamp(post.publishedAt)}</time>
      </span>
      <span className="win-row-line"><span className="win-truncate">{post.title} · {post.body}</span><Badge count={unread} /></span>
    </span>}
  </button>;
}

function ChatRow({ person, last, active, rail, select, tile, shadow, searching }: {
  person: Person; last?: Message; active: boolean; rail: boolean; select: () => void; tile?: ReturnType<typeof pinGrid>;
  shadow?: string; searching?: boolean;
}) {
  const chat = useChat();
  const { setPinned, mutedUntil, setMutedUntil } = chat;
  const timestamp = useChatTimestamp();
  const contentAt = inboxContentAt(chat, person.id, last);
  const time = contentAt ? timestamp(contentAt) : undefined;
  const { present, isPinned, pinnedRow, unread, writing, pin, outgoing, draft, preview, label, caption } =
    inboxRow(chat, person, last, rail, !!tile, time, searching);
  const pinEnabled = !!setPinned && !person.deleted;
  const mute = useMemo(() => chatMuteMenu({ mutedUntil, setMutedUntil }, person), [mutedUntil, setMutedUntil, person]);
  const hasMenu = pinEnabled || !!mute;
  async function show(button: HTMLButtonElement, x: number, y: number) {
    const labels = mute?.choices.map(c => c.label);
    const action = pinEnabled ? await pinMenu(isPinned, Math.round(x), Math.round(y), labels)
      : labels ? await choiceMenu(Math.round(x), Math.round(y), labels) : null;
    if (!button.isConnected || button.dataset.peer !== person.id || button.closest('[inert]')) return;
    if (typeof action === 'number') mute?.choices[action]?.run();
    else if (action === true && pinEnabled) {
      changePin(button, () => setPinned(person.id, !isPinned));
    }
  }
  const quiet = mute?.muted && <BellOff className="win-muted-bell" size={13} aria-hidden />;
  const avatarSize = tile?.size ?? 44;
  const unreadDot = unread > 0 && <span className="win-pin-unread" aria-hidden />;
  const slot = isPinned && (tile || rail || pinnedRow);
  return <button className="win-chat-row" data-peer={person.id} aria-current={active}
    title={mute?.muted ? person.name + ' · ' + mute.status : slot ? person.name : undefined}
    data-pin-slot={slot ? '' : undefined} data-pin-row={pinnedRow ? '' : undefined}
    style={{ width: tile?.stride, height: tile?.height ?? rowHeight }}
    aria-label={[label, person.bot && 'Bot', mute?.muted && mute.status].filter(Boolean).join(', ')}
    onClick={select} aria-haspopup={hasMenu ? 'menu' : undefined}
    aria-keyshortcuts={hasMenu ? 'Shift+F10 ContextMenu' + (slot && chat.movePin
      ? ' Control+Shift+ArrowLeft Control+Shift+ArrowRight Control+Shift+ArrowUp Control+Shift+ArrowDown' : '') : undefined}
    onKeyDown={event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      void show(event.currentTarget, rect.left + rect.width / 2, Math.max(0, Math.min(innerHeight, rect.top + rect.height / 2)));
    }}
    onContextMenu={event => {
      event.preventDefault();
      void show(event.currentTarget, event.clientX, event.clientY);
    }}>
    <span className={tile ? 'win-pin-photo' : 'win-chat-photo'} style={tile && { boxShadow: shadow }}>
      <Avatar person={person} size={avatarSize} />
      <OnlineDot online={present} />
      {pin?.kind === 'photo' && <PinnedPhoto key={galleryKey(pin.message)} message={pin.message} size={avatarSize} />}
      {pin && pin.kind !== 'photo' && <span className={'win-pin-speech' + (pin.kind === 'typing' ? ' chat-typing' : '')}
        aria-hidden style={{ top: -Math.round(avatarSize * 0.08), maxWidth: tile ? Math.floor((tile.stride + avatarSize) / 2) + 3 : 24 }}>
        {pin.kind === 'typing' ? <><span/><span/><span/></> : rail ? <i/> : <span dir="auto">{pin.text}</span>}
      </span>}
    </span>
    {tile ? <span className="win-pin-caption">
      {unreadDot}
      <bdi className="win-truncate">{caption}</bdi>
      {quiet}
    </span>
    : rail ? <>
      {quiet}
      {isPinned && <Pin className="win-rail-pin" size={11} fill="currentColor" />}
      {isPinned ? unreadDot : <Badge count={unread} />}
    </> : <span className="win-row-main">
      <span className="win-row-line">
        {person.group && <UsersRound size={14} aria-hidden />}
        <bdi className="win-truncate">{person.name}</bdi>
        {quiet}
        {time && <time>{time}</time>}
      </span>
      <span className={'win-row-line' + (writing ? ' typing' : '')}>
        <span className="win-truncate" dir="auto">
          {writing && <span className="win-typing-dots" aria-hidden="true"><i /><i /><i /></span>}
          {draft && <span style={{ color: 'var(--primary)', fontWeight: 600 }}>Draft: </span>}
          {writing ? 'typing' : preview}
        </span>
        {unread > 0 ? <Badge count={unread} /> : outgoing && <Receipt {...outgoing} />}
        {pinnedRow && !unread && <Pin size={12} fill="currentColor" aria-hidden />}
      </span>
    </span>}
  </button>;
}

function Offer({ open }: { open: () => void }) {
  const { notifications } = useChat();
  if (!notifications?.offer || !notifications.supported) return null;
  return <footer className="win-footer">
    <button disabled={notifications.busy} onClick={open}><Bell size={15} />Set up notifications</button>
    <button onClick={notifications.dismiss}>Later</button>
  </footer>;
}

function subscribeResize(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function chatButton(list: HTMLDivElement, id: string) {
  const selector = id === newsRowKey ? '[data-channel]' : id === requestRowKey ? '[data-requests]' : `[data-peer="${CSS.escape(id)}"]`;
  return list.querySelector<HTMLButtonElement>(selector);
}

// Chromium reflows the transcript directly. Only the pin grid needs actual
// pixels between navigation breakpoints, and only while it is on screen.
function PinnedChats({ favorites, latest, active, select, split }: {
  favorites: Person[]; latest: ReadonlyMap<string, Message>; active?: string | null; select: (id: string) => void; split: boolean;
}) {
  const width = useSyncExternalStore(subscribeResize, () =>
    sidebarWidth(window.innerWidth, split));
  const tile = pinGrid(width);
  const { active: theme } = useAppearance();
  return <div role="group" aria-label="Pinned chats" className="win-pins">
    {favorites.map(person => <ChatRow key={person.id} person={person} active={person.id === active}
      shadow={pinBoxShadow(tile.size, !isDarkTheme(theme), pinTint(person, colorsById[theme]))}
      rail={false} tile={tile} last={latest.get(person.id)} select={() => select(person.id)} />)}
  </div>;
}

const searchStyle = {
  '--search-height': inboxSearchBar.height + 'px',
  '--search-travel': inboxSearchBar.heading + 'px',
  '--search-gap': inboxSearchBar.gap + 'px',
  '--search-time': inboxSearchBar.duration + 'ms',
};

export function Inbox({ focused, invitation, dismiss }: {
  focused: boolean; invitation: Invitation | null; dismiss: () => void;
}) {
  const chat = useChat();
  const news = usePepperNews();
  const maps = useLocationWindow(chat);
  const status = useSidebarStatus(chat);
  const signIn = useSignInMessage(chat.adminSignIn, focused);
  const { account, connection, contacts, messages, groups, endSession, loadImage } = chat;
  const demo = connection === 'demo';
  const mode = useSyncExternalStore(subscribeResize, () => windowMode(window.innerWidth));
  const [hidden, setHidden] = useState(false);
  const drawer = useMenuVisit(account.id);
  const [selected, setSelected] = useState<string | null>(() => demo && mode !== 'single' ? contacts[0]?.id : null);
  const [page, setPanel] = useState<Panel>(null);
  useLayoutEffect(() => {
    if (page === 'news' && !news.subscribed) setPanel(null);
  }, [page, news.subscribed]);
  // Reopening the same peer (e.g. via a notification) should return from
  // profile details without remounting the transcript or its draft.
  const [destination, setDestination] = useState<BotDestination>();
  const [visit, setVisit] = useState(0);
  const [callVisit, setCallVisit] = useState(0);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [expandedFilters, setExpandedFilters] = useState(false);
  const [resultActions, setResultActions] = useState<SearchActions>();
  const [scope, setScope] = useState<string>();
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [resultOpen, setResultOpen] = useState(false);
  // Opening media beside search makes the conversation the active detail.
  // Narrowing the window now keeps the viewer mounted, with Back to results.
  const openSearchDetail = useCallback(() => setResultOpen(true), []);
  const [stale, setStale] = useState(false);
  const [target, setTarget] = useState<Message>();
  const [highlight, setHighlight] = useState<string | null>(null);
  const detail = useRef<HTMLDivElement>(null);
  // Wheel and scrollbar gestures leave the draft focused. Track the gesture,
  // never a scroll event from restoring the list or resizing the window.
  const gestureInDetail = useRef<boolean | undefined>(undefined);
  function trackPane(event: { target: EventTarget }) {
    gestureInDetail.current = detail.current?.contains(event.target as Node);
  }
  function followFocus() {
    gestureInDetail.current = undefined;
  }
  const profile = useRef<ProfileHandle>(null);
  const settingsBack = useRef<() => boolean>(null);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const searchKey = useRef<string | null>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [historyMenu, setHistoryMenu] = useState(false);
  const returnToMenu = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const listTop = useRef(searchRowHeight);
  const searchControls = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | undefined>(undefined);
  const [cursor] = useState(() => createChatListCursor(id => {
    const button = list.current && chatButton(list.current, id);
    if (button && document.activeElement === button) button.blur();
  }));
  const returnRow = useRef<string | undefined>(undefined);
  const drafts = useRef(new Map<string, Draft>()).current;
  const positions = useRef(new Map<string, ReadingPosition>()).current;
  const visits = useRef<string[]>([]);
  const switchID = useRef(0);
  const [switcher, setSwitcher] = useState<number>();
  useLayoutEffect(() => {
    if (selected) visits.current = visitChat(visits.current, selected);
  }, [selected]);
  const previews = useMemo(() => new GifPosters(), [account.id]);
  // The mailbox rotates its image loader when synced media is deleted.
  const posters = useMemo(() => ({ previews, messages: new GifPosters() }), [previews, loadImage]);
  useEffect(() => {
    const previous = drafts.size;
    for (const id of drafts.keys()) {
      if (isGroupId(id) && !contacts.some(p => p.id === id)) {
        discardDesktopMedia(drafts.get(id)?.images);
        discardDraftFile(drafts.get(id)?.attachment);
        drafts.delete(id);
      }
    }
    if (previous !== drafts.size) setUpdateBusy(hasUpdateDraft(drafts));
  }, [contacts, drafts]);
  useEffect(() => () => {
    for (const draft of drafts.values()) {
      discardDesktopMedia(draft.images);
      discardDraftFile(draft.attachment);
    }
    drafts.clear();
    setUpdateBusy(false);
  }, [drafts]);
  const saved = contacts.find(p => p.saved);
  const { openHistory } = useCalls();
  const current = contacts.find(p => p.id === selected);
  const incoming = pendingRequests(chat);
  const [composeSheet, setComposeSheet] = useState<'message' | 'newGroup'>();
  const sheet = invitation ? 'invite' : composeSheet;
  const contactBack = useRef<() => boolean>(null);
  const inviteToast = useInvitationToast(sheet ?? page, focused);
  useLayoutEffect(() => {
    if (page) setSwitcher(undefined);
  }, [page]);
  const { parent, retainChat } = accountNavigation(page);
  const section = isSettingsSection(page) ? page : undefined;
  useLayoutEffect(() => {
    if (parent || drawer.parent) return;
    if (page === 'settings' || page === 'contacts') settingsTrigger.current?.focus({ preventScroll: true });
    settingsTrigger.current = null;
  }, [page, parent, drawer.parent]);
  const scoped = !page && current && !current.deleted && current.id === scope ? current : undefined;
  const scopedInput = useRef<HTMLInputElement>(null);
  const session = useConversationSearch(chat, scoped?.id, hit => {
    if (scoped) setDestination({ peer: scoped.id });
    setTarget(hit.message);
  });
  const browsing = searching && !page && (!resultOpen || !current);
  const layout = inboxLayout(mode, hidden, !!(current || page), browsing);
  const { calls, display, historyPosition, covered, audio, dismiss: minimize } = useCallShell(layout === 'split', releasePlayback);
  useCallVideoFocus(audio);
  const rail = layout === 'rail';
  const searchOrigin = useRef<{ layout: typeof layout; top: number; selected: string | null } | null>(null);
  const backTarget = useMemo(() => {
    if (page || !current || layout === 'list') return;
    if (drawer.backLabel && (!drawer.history || calls)) return { label: drawer.backLabel };
    if (layout === 'split') return;
    if (resultOpen && searching) return { label: 'Back to search results' };
    if (layout === 'detail') return chatBackLabel(chat.unreadByPeer, current.id);
  }, [page, current, layout, resultOpen, searching, chat.unreadByPeer, drawer.backLabel, drawer.history, !!calls]);
  const showSearch = searching && !page && (layout === 'split' || layout === 'list');
  const empty = emptyNotice(chat, 'chats', status?.title);
  const fullList = (layout === 'list' || (layout === 'split' && !scoped)) && !showSearch;
  const { results, more, loading, refreshing, showProgress, loadMore, voiceHit, revealVoice } = useChatSearch(chat, query, filter);
  const recents = !query.trim() && (filter === 'all' || filter === 'chats');
  const prompt = !query.trim() && filter === 'messages';
  const filters = useSyncExternalStore(subscribeResize, () =>
    filterLayout(window.innerWidth, layout === 'split', false));
  const { latest, activityAt, favorites, remaining, sorted } = useMemo(() => inboxChats(contacts, messages, chat.pinned, account.id, chat.composerDrafts, chat.botUI),
    [contacts, messages, chat.pinned, account.id, chat.composerDrafts, chat.botUI]);
  const inlinePins = rail || !!chat.pinsAsRows;
  const rows = useMemo(() => {
    const chats = withNews(remaining, news.latest, activityAt);
    const unpinned = withRequests(chats, incoming);
    return inlinePins ? [...favorites, ...unpinned] : unpinned;
  }, [inlinePins, remaining, news.latest, activityAt, favorites, incoming]);
  const showGrid = !inlinePins && !showSearch && favorites.length > 0;
  const chatIds = useMemo(() => [
    ...(showGrid ? favorites.map(person => person.id) : []),
    ...rows.map(row => 'key' in row ? row.key : row.id),
  ], [showGrid, favorites, rows]);
  const pinAnnouncement = usePinReorder(list, favorites, !showSearch && layout !== 'detail' &&
    !(scoped && layout === 'split') ? chat.movePin : undefined);
  const highlighted = Math.max(0, recents ? sorted.findIndex(p => p.id === highlight) :
    results.findIndex(hit => hit.key === highlight));
  const active = showSearch ? recents ? sorted[highlighted]?.id : results[highlighted]?.key : page ? null : selected;

  function stopSearch() {
    search.current?.blur();
    setExpandedFilters(false);
    setSearching(false);
    setStale(false);
    setScope(undefined);
    setFilter('all');
    setResultOpen(false);
    setTarget(undefined);
    setQuery('');
    setHighlight(null);
  }
  function open(next: Panel, id: string | null = selected, hit?: SearchResult, media?: Message,
    route?: () => void, motion?: 'push' | 'pop') {
    if (hit) {
      // An indexed hit may disappear during sync between rendering and activation.
      if (refreshing) return;
      if (!contacts.some(person => person.id === hit.person.id && !person.deleted) ||
          (hit.message && chat.history && !chat.history.locate(hit.person.id, hit.message))) {
        setStale(true);
        return;
      }
      setStale(false);
    }
    if (fullList && list.current) listTop.current = list.current.scrollTop;
    if (!next && !id) returnRow.current = page === 'news' ? newsRowKey : page === 'requests' ? requestRowKey : current?.id;
    const update = () => {
      if (!next) setDestination(id && (hit || media) ? { peer: id } : undefined);
      menu.current?.close();
      if (route) route();
      else if (!next && !media) drawer.reset();
      if (hit) {
        setHighlight(hit.key);
        revealVoice(hit);
        setResultOpen(true);
        setTarget(hit.message);
      } else {
        stopSearch();
        if (media) setTarget(media);
      }
      setComposeSheet(undefined);
      dismiss();
      setPanel(next);
      setSelected(id);
      // Reviewing a request only covers the chat. Preserve its current reading position.
      if (next !== 'requests') setVisit(previous => previous + 1);
    };
    // Snapshot the native modal together with the compact inbox. Closing it
    // before capture would expose Chats for a frame on every menu selection.
    if (motion) {
      return navigatePane(layout === 'split' ? 'detail' : 'menu', motion === 'push', update);
    }
    if (route && (page === 'contacts' || page === 'settings') && !next && id ||
        route && drawer.parent && next === drawer.parent) {
      return navigatePane('detail', !next, update);
    }
    if ((page === 'settings' && accountNavigation(next).parent) || (parent && next === parent)) {
      return navigatePane('detail', !parent, update);
    }
    // Slide the entire inbox only when the list and detail replace each other.
    const destination = inboxLayout(mode, hidden, !!(next || id), false);
    const push = layout === 'list' && destination === 'detail';
    const pop = layout === 'detail' && destination === 'list';
    if (!push && !pop) return update();
    navigatePane('inbox', push, update);
  }
  function closePanel() {
    if (contactBack.current?.()) return;
    if (page === 'requests' && current) setPanel(null);
    else if (!profile.current?.cancelEdit() && !settingsBack.current?.()) {
      if (page === drawer.root) open(null, drawer.previous, undefined, undefined, drawer.back, 'pop');
      else open(parent);
    }
  }
  function openSettingsPage(destination: 'settingsProfile' | 'contactInvitations' | SettingsSection) {
    settingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open(destination);
  }
  useLayoutEffect(() => {
    if (!calls?.historyOpen) return;
    // A direct launch can race an already completed Back (notably with
    // reduced motion). A modal drawer must not strand Calls underneath.
    menu.current?.close();
    returnToMenu.current = false;
  }, [calls?.historyOpen]);

  function backFromHistory() {
    returnToMenu.current = historyMenu;
    calls?.closeHistory();
  }
  function historyClosed() {
    if (historyMenu && returnToMenu.current) {
      const dialog = menu.current;
      if (dialog) {
        dialog.inert = false;
        showMenu();
        dialog.querySelector<HTMLElement>('[data-calls]')?.focus({ preventScroll: true });
      }
    }
    returnToMenu.current = false;
    setHistoryMenu(false);
  }
  useLayoutEffect(() => {
    if (!drawer.returning) return;
    const dialog = menu.current;
    if (dialog && !invitation && focused) {
      showMenu();
      dialog.querySelector<HTMLElement>('[data-target="' + drawer.returning + '"]')?.focus({ preventScroll: true });
    }
    drawer.reset();
  }, [drawer.returning]);

  function showMenu() {
    menu.current?.showModal();
    setMenuOpen(true);
  }
  async function hideMenu(next?: MenuDestination) {
    const dialog = menu.current;
    if (!dialog?.open || dialog.hasAttribute('data-closing')) return;
    if (next === 'calls') {
      // Retain the drawer visually but free the native top layer so the
      // split conversation stays interactive. Back restores its focus trap.
      dialog.close();
      setHistoryMenu(true);
      openHistory();
      return;
    }
    if (next === 'newGroup') {
      // Keep the native menu in its own layer under the creation sheet.
      navigatePane('new-group', true, () => {
        drawer.enter(next, selected);
        setComposeSheet(next);
      });
      return;
    }
    if (next) {
      open(next === 'saved' ? null : next, next === 'saved' ? account.id : selected, undefined, undefined,
        () => drawer.enter(next, selected), 'push');
      return;
    }
    // Keep the native focus trap until both the drawer and backdrop finish.
    // CSS transitions can reverse from a partially open position.
    dialog.setAttribute('data-closing', '');
    const transitions = dialog.getAnimations({ subtree: true });
    await Promise.allSettled(transitions.map(animation => animation.finished));
    dialog.removeAttribute('data-closing');
    if (!dialog.open || !dialog.isConnected) return;
    dialog.close();
    // The original trigger can have unmounted during a compact push.
    menuTrigger.current?.focus({ preventScroll: true });
  }
  function callTranscript(id: string) {
    drawer.reset();
    // Close profile details without starting a new unread visit.
    stopSearch();
    setPanel(null);
    setSelected(id);
    setDestination({ peer: id });
    setCallVisit(previous => previous + 1);
  }
  function openChild(parent: 'contacts' | 'settings', id: string) {
    settingsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    open(null, id, undefined, undefined, () => drawer.follow(parent, selected));
  }
  function openFromHistory(id: string) {
    open(null, id, undefined, undefined, () => {
      drawer.followHistory(selected, historyMenu);
      calls?.closeHistory();
      setHistoryMenu(false);
    }, 'push');
  }
  useLayoutEffect(() => {
    // Opening the chat already beside Calls doesn't remount the composer.
    if (drawer.history && !calls?.historyOpen && document.activeElement === document.body) {
      detail.current?.querySelector<HTMLButtonElement>('.chat-back')?.focus({ preventScroll: true });
    }
  }, [drawer.history, calls?.historyOpen]);
  function select(id: string) {
    open(null, id);
  }
  function beginSearch() {
    // Chromium scrolls an offscreen field into view before firing focus.
    if (!searching && !searchOrigin.current && list.current) {
      const top = fullList && document.activeElement === search.current ? listTop.current : list.current.scrollTop;
      // Dismiss to the original pixel, except that a pulled-down field
      // always tucks back above the first row. The icon rail has no field.
      searchOrigin.current = { layout, top: fullList ? Math.max(searchRowHeight, top) : top, selected };
    }
    setSearching(true);
  }
  const appRouteActive = !!current && !!chat.botUI?.forPeer(current.id)?.appOnly;
  useLayoutEffect(() => {
    if (scope && appRouteActive) stopSearch();
  }, [appRouteActive, scope]);
  function find(peer?: string) {
    if (peer && current && appRoute(chat, current)) return;
    dismiss();
    setPanel(null);
    setResultOpen(false);
    if (peer) {
      if (scope !== peer) {
        stopSearch();
        setScope(peer);
        // Also dismiss the profile when search is invoked via Ctrl+F.
        setVisit(previous => previous + 1);
      }
      scopedInput.current?.focus();
      scopedInput.current?.select();
      return;
    }
    if (scope) {
      setQuery(session.query);
      setScope(undefined);
    }
    beginSearch();
    search.current?.focus({ preventScroll: true });
    search.current?.select();
  }
  function cancelSearch() {
    stopSearch();
    detail.current?.querySelector<HTMLTextAreaElement>('.chat-compose textarea')?.focus({ preventScroll: true });
  }
  function clear() {
    setStale(false);
    if (query) setQuery('');
    else if (filter !== 'all') setFilter('all');
    else if (expandedFilters) setExpandedFilters(false);
    else return cancelSearch();
    setHighlight(null);
    search.current?.focus();
  }
  function back() {
    if (resultOpen && searching) setResultOpen(false);
    else if (drawer.history && calls) open(null, drawer.previous, undefined, undefined, () => {
      setHistoryMenu(drawer.history === 'menu');
      drawer.reset();
      openHistory();
    }, 'pop');
    else if (drawer.parent || drawer.root === 'saved') open(drawer.parent ?? null, drawer.previous,
      undefined, undefined, drawer.back, drawer.parent ? undefined : 'pop');
    else open(null, null);
  }
  function toggleSidebar() {
    stopSearch();
    if (mode === 'single') {
      if (current && !page) back();
    } else setHidden(value => !value);
  }
  function newChat() {
    if (demo) find();
    else setComposeSheet('message');
  }

  useNotificationOpen(chat, (id, botView?: string) => {
    drawer.reset();
    setComposeSheet(undefined);
    if (id === undefined) {
      if (invitation) return;
      menu.current?.close();
      setSwitcher(undefined);
      stopSearch();
      setPanel('requests');
      return;
    }
    menu.current?.close();
    setSwitcher(undefined);
    stopSearch();
    setPanel(null);
    setDestination({ peer: id, view: botView });
    setSelected(id);
    setVisit(previous => previous + 1);
  });
  useLayoutEffect(() => {
    if (scope && !scoped) stopSearch();
    else if (browsing || (showSearch && resultOpen)) search.current?.focus({ preventScroll: true });
  }, [browsing, layout, scope, scoped?.id, resultOpen, showSearch, visit]);
  useLayoutEffect(() => {
    if (showSearch && list.current) list.current.scrollTop = 0;
  }, [query, filter, scope, showSearch]);
  useLayoutEffect(() => {
    const node = list.current, controls = searchControls.current;
    if (!showSearch || !node || !controls) return;
    // Keep keyboard highlights below the sticky field and wrapping filters.
    const measure = () => { node.style.scrollPaddingTop = controls.offsetHeight + 'px'; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls);
    return () => { observer.disconnect(); node.style.scrollPaddingTop = ''; };
  }, [showSearch]);
  useLayoutEffect(() => {
    // The narrow pane remounts on Back. Search and the compact rail
    // reuse this element with a different collection and scroll range.
    if (fullList && list.current) list.current.scrollTop = listTop.current;
  }, [fullList]);
  useLayoutEffect(() => {
    const node = list.current;
    // Returning from global search should restore the viewport, even if
    // the selected chat was offscreen on the compact rail.
    if (!searching && searchOrigin.current) {
      const origin = searchOrigin.current;
      searchOrigin.current = null;
      if (node && !page && origin.layout === layout && origin.selected === selected) {
        node.scrollTop = origin.top;
        if (fullList) listTop.current = node.scrollTop;
        return;
      }
    }
    // Changing layouts can wrap the pins, moving the focused row out of view.
    if (drawer.root || drawer.history || drawer.returning || menu.current?.open || calls?.historyOpen) return;
    const row = node?.querySelector('.win-chat-row:focus-visible') ?? node?.querySelector('[aria-current="true"]');
    if (!node || !row) return;
    // Picking an already visible chat (even part of a row) shouldn't
    // move the split sidebar. Keyboard movement has its own reveal.
    if (fullList) {
      const bounds = node.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) return;
    }
    row.scrollIntoView({ block: 'nearest' });
  }, [active, layout, inlinePins, fullList, searching, page, selected]);
  useLayoutEffect(() => {
    if (!list.current || page || current || showSearch || !returnRow.current) return;
    const id = returnRow.current;
    returnRow.current = undefined;
    if (document.activeElement !== document.body) return;
    // Restore the keyboard anchor without scrolling or focusing the row.
    anchor.current = id;
  }, [current, page, showSearch, layout]);

  useLayoutEffect(() => {
    if (!focused || page || searching || switcher || signIn.message || (cursor.current && !chatIds.includes(cursor.current))) {
      cursor.clear();
    }
  }, [focused, page, searching, switcher, signIn.message, chatIds, cursor]);
  useLayoutEffect(() => cursor.clear, [cursor, selected]);
  useEffect(() => {
    window.addEventListener('pointerdown', cursor.clear, true);
    window.addEventListener('wheel', cursor.clear, { passive: true });
    window.addEventListener('blur', cursor.clear);
    return () => {
      window.removeEventListener('pointerdown', cursor.clear, true);
      window.removeEventListener('wheel', cursor.clear);
      window.removeEventListener('blur', cursor.clear);
    };
  }, [cursor]);

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (!e.repeat) searchKey.current = null;
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      const key = e.key.toLowerCase();
      const detailActive = gestureInDetail.current ?? detail.current?.contains(document.activeElement);
      if (calls?.historyOpen) {
        if (key === 'escape' || (e.altKey && key === 'arrowleft')) {
          e.preventDefault();
          backFromHistory();
        }
        return;
      }
      if (e.ctrlKey && key === 'k' && !e.shiftKey && !e.altKey && !e.metaKey) {
        if (page || e.repeat || document.querySelector('[data-switch-blocked="true"]')) return;
        // Mount and focus before the next keystroke can reach the draft.
        flushSync(() => setSwitcher(++switchID.current));
      } else if (key === 'escape' || (e.altKey && key === 'arrowleft')) {
        if (page) closePanel();
        else if (scoped) {
          if (session.list && layout !== 'split') session.setList(false);
          else stopSearch();
        } else if (resultOpen && layout !== 'split') back();
        else if (searching) {
          if (key === 'escape') cancelSearch();
          else clear();
        } else if (key === 'escape' && fullList && !detailActive && list.current && list.current.scrollTop < searchRowHeight) {
          listTop.current = list.current.scrollTop = searchRowHeight;
        } else if (current) back();
        else if (cursor.current) cursor.clear();
        else return;
      } else if (key === '/') {
        if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.keyCode === 229) return;
        // Focus moves to a text input while the shortcut can still be held.
        if (e.repeat) {
          if (searchKey.current === e.code) e.preventDefault();
          return;
        }
        if (page || scoped || switcher || signIn.message || !(e.target instanceof HTMLElement) ||
            e.target.isContentEditable || e.target.closest('input, textarea, select, [role="textbox"]') ||
            document.querySelector('[data-pin-drag], [data-switch-blocked="true"]')) return;
        searchKey.current = e.code;
        // A compact rail has no input until search expands the sidebar.
        flushSync(() => find());
      } else if (e.ctrlKey && key === 'f') {
        // A selected chat can remain open beside the focused Chats list.
        // Commit the search field before the next keystroke, including on the rail.
        const inChat = layout === 'detail' || scoped || detailActive;
        flushSync(() => find(!e.shiftKey && inChat && !page && !current?.deleted ? current?.id : undefined));
      } else if (e.ctrlKey && key === 'n') newChat();
      else if (e.ctrlKey && key === ',') parent ? closePanel() : open('settings');
      else if (e.ctrlKey && key === 'b') toggleSidebar();
      else if (e.ctrlKey && /^[1-9]$/.test(key)) {
        const person = sorted[Number(key) - 1];
        if (person) select(person.id);
      } else if ((e.ctrlKey && key === 'tab') || (e.altKey && ['arrowup', 'arrowdown'].includes(key))) {
        const previous = key === 'arrowup' || e.shiftKey;
        const index = sorted.findIndex(person => person.id === selected);
        const next = index < 0 ? (previous ? sorted.length - 1 : 0) :
          (index + (previous ? -1 : 1) + sorted.length) % sorted.length;
        if (sorted[next]) select(sorted[next].id);
      } else {
        const action = chatListKey(e.key);
        const node = list.current;
        if (!action || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.keyCode === 229 ||
            !node || page || scoped || searching || switcher || signIn.message) return;
        // Only the empty Chats surface and its actual row buttons own these
        // keys. Keep text entry, selection, dialogs and pin reordering native.
        const row = e.target instanceof HTMLButtonElement && node.contains(e.target) ? e.target : undefined;
        const focusedId = row?.dataset.peer ?? row?.dataset.channel ?? row?.dataset.requests;
        if (!focusedId && (e.target !== document.body || current)) return;
        if (node.querySelector('[data-pin-drag]') || document.querySelector('[data-switch-blocked="true"]')) return;
        // Native Tab focus owns activation independently of the timed cursor.
        if (action === 'open' && !cursor.current) return;
        const id = cursor.target(chatIds, action, focusedId ?? anchor.current);
        if (!id) return;
        if (action === 'open') {
          if (!e.repeat && focusedId === id) row?.click();
        } else {
          anchor.current = id;
          const button = chatButton(node, id);
          button?.focus({ preventScroll: true });
          button?.scrollIntoView({ block: 'nearest' });
        }
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  const toast = inviteToast.label && <button className="win-invitation-toast" onClick={() => open('contactInvitations')}>
    <span role="status">{inviteToast.label}</span><strong>Manage</strong>
  </button>;
  const compose = <button className="win-icon win-compose" data-glass="control" aria-label="New message" title="New message (Ctrl+N)"
    onClick={newChat}><Glass /><SquarePen size={18} /></button>;

  const menuButton =
    <button ref={menuTrigger} className="win-icon win-menu-trigger" aria-label="Main menu" aria-haspopup="dialog"
      title="Main menu" onClick={showMenu}>
      <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden="true">
        <path d="M.75 .75H17.25 M.75 5.75H17.25 M.75 10.75H17.25"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </button>;
  const menuDialog =
    <dialog className="win-menu" ref={menu} closedby="any" aria-label="Main menu"
      onClose={event => { if (!event.currentTarget.open) setMenuOpen(false); }}
      inert={historyMenu} data-covered={historyMenu ? layout : undefined} data-away={historyMenu && calls?.historyOpen || undefined}
      onCancel={event => { event.preventDefault(); void hideMenu(); }}
      onKeyDown={event => {
        if (event.key === 'BrowserBack' || (event.altKey && event.key === 'ArrowLeft')) {
          event.preventDefault();
          void hideMenu();
        }
      }}>
      <button className="win-menu-account" data-target="profile" onClick={() => hideMenu('profile')}>
        <Avatar person={account} size={48} />
        <span className="win-truncate"><bdi>{account.name}</bdi><small>My Profile</small></span>
        <ChevronRight size={16} />
      </button>
      {saved && <button data-target="saved" onClick={() => hideMenu('saved')}><Bookmark size={20}/> {saved.name}</button>}
      {calls && <button data-calls onClick={() => hideMenu('calls')}><Phone size={20}/> {historyLabel(calls.missed)}</button>}
      <button data-target="contacts" onClick={() => hideMenu('contacts')}><UsersRound size={20}/> Contacts</button>
      {groups && <button data-target="newGroup" onClick={() => hideMenu('newGroup')}><UserRoundPlus size={20}/> New group</button>}
      <button data-target="settings" onClick={() => hideMenu('settings')} aria-keyshortcuts="Control+,">
        <SettingsIcon size={20} />Settings<kbd>Ctrl+,</kbd>
      </button>
    </dialog>;

  const hint = rail || (!showSearch && !query) ? status : undefined;
  const footer = demo ? <footer className="win-footer">Local demo
    <button onClick={() => void endSession('logout')}>Exit demo</button>
  </footer> : connection === 'online' && <Offer open={() => open('notifications')} />;

  const searchBar = !rail && <div ref={searchControls} className="win-chat-controls">
    <div className="win-toolbar win-chat-toolbar">
      <div className="win-search" data-glass="pill"
        onClick={e => { if (!(e.target as Element).closest('button')) search.current?.focus(); }}>
        <Glass />
        <Search size={15} />
        <input ref={search} placeholder="Search" aria-label="Search chats and messages" aria-keyshortcuts="Control+F Control+Shift+F /"
          value={query} spellCheck={false}
          onFocus={() => { dismiss(); setPanel(null); beginSearch(); }}
          onChange={e => { setResultOpen(false); setQuery(e.target.value); setStale(false); setHighlight(null); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
                (e.key !== 'Enter' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
            e.preventDefault();
            if (refreshing) return;
            if (e.key === 'Enter') {
              const hit = results[highlighted];
              if (recents && sorted[highlighted]) select(sorted[highlighted].id);
              else if (hit) open(null, hit.person.id, hit);
            } else {
              const index = highlighted + (e.key === 'ArrowDown' ? 1 : -1);
              const next = recents ? sorted[index]?.id : results[index]?.key;
              if (next) setHighlight(next);
              if (more && index >= results.length - 2) loadMore();
            }
          }} />
        {showSearch && !query && filter === 'all' && <button aria-label="Search filters" title="Search filters"
          aria-expanded={expandedFilters} onClick={() => {
            setExpandedFilters(!expandedFilters);
            search.current?.focus();
          }}><SlidersHorizontal size={16} /></button>}
        {showSearch && query && <button aria-label="Clear search"
          onClick={clear}>
          <ClearSearch /></button>}
      </div>
      <div className="win-search-dismiss" inert={!showSearch}>
        <button className="win-icon" data-glass="control" aria-label="Close search" onClick={cancelSearch}>
          <Glass /><X size={17} />
        </button>
      </div>
    </div>
    {showSearch && inboxFilters(query, filter, expandedFilters) &&
      <div className="win-filters" data-layout={filters} role="group" aria-label="Search filters">
        {searchFilters.map(value => {
          const label = searchLabel(value);
          return <button key={value} title={label} aria-label={label} aria-pressed={filter === value}
            onClick={() => { setFilter(value); setStale(false); setHighlight(null); search.current?.focus(); }}>
            {label}
          </button>;
        })}
      </div>}
    {showSearch && stale && <p className="win-search-notice" role="status">That result is no longer available.</p>}
  </div>;

  // Returning commits the chat before the dialog regains the top layer.
  // Keep reads suspended across that commit, including bot tab receipts.
  const menuCoversChat = menuOpen || !!drawer.returning || (historyMenu && !calls?.historyOpen);
  return <LocationWindowContext.Provider value={maps}>
  {maps.detached && <DetachedLocation key={maps.detached.token} session={maps.detached} focus={maps.focus} close={maps.close}/>}
  <CallAudio.Provider value={audio}><CallTranscript.Provider value={callTranscript}>
  {display && calls && <VoiceCall key={display.id} focused={focused} call={display} calls={calls} dismiss={minimize}/>}
  <main className={'win-inbox ' + layout} inert={calls?.historyOpen && layout !== 'split'}
    onWheelCapture={trackPane} onPointerDownCapture={trackPane} onFocusCapture={followFocus} onInputCapture={followFocus}>
    {menuDialog}
    {switcher && !page && <QuickSwitcher key={switcher} current={current?.id} recent={visits.current}
      sorted={sorted} select={select} finished={() => setSwitcher(id => id === switcher ? undefined : id)} />}
    {scoped && <ChatSearch actions={resultActions} session={session} peer={scoped} input={scopedInput}
      menu={menuButton} compose={compose} footer={footer} split={layout === 'split'} rail={rail} global={() => find()} close={stopSearch}/>}
    {layout !== 'detail' && !(scoped && layout === 'split') && <aside className="win-sidebar" inert={calls?.historyOpen}
      data-searching={showSearch || undefined}
      style={rail ? { width: railWidth } : { ...searchStyle, ...(layout === 'split' && splitSidebar) }}>
      {!rail && <div className="win-chat-heading" inert={showSearch}>
        {menuButton}
        <h2 className="win-truncate" aria-live="polite">{hint?.title ?? 'Chats'}</h2>
        {compose}
      </div>}
      {rail && <div className="win-toolbar">
        {menuButton}
        <button className="win-icon" data-glass="control" aria-label="Search" aria-keyshortcuts="Control+F Control+Shift+F /"
          title={['Search (Ctrl+F or /)', hint?.title].filter(Boolean).join(' · ')} onClick={() => find()}>
          <Glass /><Search size={17} />{hint && <ConnectionHint status={hint} />}</button>
      </div>}
      {signIn.entryVisible && <SignInEntry show={signIn.show} dismiss={signIn.dismiss} rail={rail} />}
      <div className="win-list" ref={list} data-testid="chat-list" onBlur={event => {
        if (fullList && event.relatedTarget === search.current) listTop.current = event.currentTarget.scrollTop;
        if (cursor.current && chatButton(event.currentTarget, cursor.current)?.isSameNode(event.target)) cursor.clear();
      }} onScroll={({ currentTarget: node }) => {
        if (fullList) listTop.current = node.scrollTop;
        if (showSearch && more && node.scrollHeight - node.scrollTop - node.clientHeight < 140) loadMore();
      }}>
        <OverlayScrollbar />
        <div className="win-list-content">
          {searchBar}
          <span className="win-sr-only" role="status">{pinAnnouncement}</span>
          <div className="win-chat-rows">{(!showSearch || recents) ? <>
            {showGrid && <PinnedChats favorites={favorites} latest={latest} active={active} select={select} split={layout === 'split'} />}
            {(showSearch ? sorted : rows).map(person => 'requestCount' in person ?
              <button key={person.key} className="win-chat-row win-requests-row" style={{ height: requestRowHeight }}
                data-requests={person.key} aria-current={page === 'requests'} aria-label={person.label}
                title={rail ? person.label : undefined} onClick={() => open('requests')}>
                <UserRoundPlus size={21} />
                {!rail && <strong>Requests</strong>}
                <Badge count={person.requestCount} />
                {!rail && <ChevronRight size={15} />}
              </button>
              : 'post' in person ?
              <ChannelRow key={person.key} post={person.post} unread={news.unread} rail={rail}
                active={page === 'news'} select={() => open('news')} />
              : <ChatRow key={person.id} person={person} last={latest.get(person.id)} searching={showSearch}
              active={person.id === active} rail={rail} select={() => select(person.id)} />)}
            {!sorted.length && (showSearch || (!news.latest && !incoming)) && !rail && empty && <>
              <p>{empty.label}</p>
              {empty.reconnect && <button className="win-more" onClick={empty.reconnect}>Reconnect</button>}
            </>}
          </> : <>
            {results.map((hit, index) => <Fragment key={hit.key}>
              {hit.message && index > 0 && !results[index - 1].message && <h3>Messages</h3>}
              <SearchRow hit={hit} active={active === hit.key}
                select={refreshing ? undefined : () => open(null, hit.person.id, hit)} />
            </Fragment>)}
            {showProgress ? <p role="status">Searching…</p> :
              more && !loading ? <button className="win-more" onClick={loadMore}>Show more</button> :
              !results.length && (!loading || refreshing) && <p role="status">{prompt ? 'Search messages' : 'No results'}</p>}
          </>}</div>
        </div>
      </div>
      {rail ? compose : footer}
    </aside>}
    {layout !== 'list' && <div ref={detail} inert={!!scoped && layout !== 'split' && session.list} className="win-detail" key={page && !retainChat ? page : (drawer.parent ? drawer.previous : current?.id) ?? 'empty'}>
      {page === 'news' ? <News news={news} close={closePanel} active={focused && !sheet && !covered && !signIn.message} /> : (page || drawer.parent) &&
        <InvitationCreated.Provider value={inviteToast.show}>
        {page && page !== 'contacts' && page !== 'requests' &&
          <PanelHeader title={section ? settingsTitles[section] : page === 'settings' ? 'Settings'
            : page === 'contactInvitations' ? 'Invitations' : 'My Profile'}
            back={!!parent || page === drawer.root && 'Back to menu'}
            autoFocus={!!parent || page === drawer.root} dismiss={closePanel} />}
        {(page === 'settings' || parent || drawer.parent === 'settings') && <Settings ref={settingsBack} visible={!!page && (!parent || !!section)} section={section}
          onSection={openSettingsPage} onProfile={() => openSettingsPage('settingsProfile')}
          onInvitations={() => openSettingsPage('contactInvitations')} onSaved={id => openChild('settings', id)} />}
        {(page === 'profile' || page === 'settingsProfile') && <Profile ref={profile} />}
        {page === 'contactInvitations' && <InvitationSettings />}
        {(page === 'requests' || page === 'contacts' || drawer.parent === 'contacts') &&
          <div style={{ display: page ? 'contents' : 'none' }}>
            <Contacts key={page ?? 'contacts'} ref={page ? contactBack : null}
              mode={page === 'requests' ? 'requests' : 'contacts'} close={closePanel} fromMenu={drawer.root === 'contacts'}
              select={page === 'contacts' ? id => openChild('contacts', id) : select} toast={!sheet && toast} />
          </div>}
        {page !== 'contacts' && page !== 'requests' && !sheet && toast}
      </InvitationCreated.Provider>}
      {current && (!page || retainChat) && <GifPosterContext.Provider value={posters}>
        <Conversation key={current.id} peer={current} destination={destination?.peer === current.id ? destination : undefined}
          visit={visit} callVisit={callVisit} covered={retainChat}
          obscured={covered || !!sheet || !!switcher || menuCoversChat}
          focused={focused && !sheet && !retainChat && !signIn.message} drafts={drafts} positions={positions} find={() => find(current.id)} messageMember={select}
          onGalleryOpen={browsing ? openSearchDetail : undefined}
          sidebar={mode === 'single' ? undefined : { hidden, toggle: toggleSidebar }}
          match={scoped ? session.current?.message : resultOpen && voiceHit?.person.id === current.id ? voiceHit.message : undefined}
          needle={scoped ? session.query : query}
          publishSearch={scoped ? setResultActions : undefined}
          closeSearch={scoped && stopSearch} inlineSearch={!!scoped && layout !== 'split'}
          showInChat={(peer, message) => open(null, peer, undefined, message)}
          target={target} handled={() => setTarget(undefined)}
          back={backTarget && { ...backTarget, onClick: back }} />
      </GifPosterContext.Provider>}
      {!page && !current && <div className="win-center"><div className="win-form win-empty-inbox">
          <Mark size={56} />
          <h1>{sorted.length ? 'Select a chat' : 'Start a conversation'}</h1>
          {sorted.length ? <p>Press Ctrl+K to switch chats or / to search.</p> :
            <button className="win-action primary" onClick={newChat}>New message</button>}
        </div></div>}
    </div>}
    {(layout === 'detail' || scoped && layout === 'split') && signIn.notice && !switcher &&
      <SignInEntry show={signIn.show} dismiss={signIn.dismiss} floating />}
    {signIn.message && <SignInMessage message={signIn.message} close={signIn.close} />}
  </main>
  {sheet && <InvitationCreated.Provider value={inviteToast.show}>
    {sheet === 'newGroup' && groups ?
      <GroupPicker actions={groups} cancel={() => {
        navigatePane('new-group', false, () => {
          setComposeSheet(undefined);
          drawer.reset();
        });
      }} done={select} /> :
      <Contacts key={invitation?.id ?? sheet} mode="message" invitation={invitation} select={select} toast={toast}
        close={() => { if (invitation) dismiss(); else setComposeSheet(undefined); }} />}
  </InvitationCreated.Provider>}
  {calls && <CallHistory key={historyPosition.account} position={historyPosition} calls={calls} split={layout === 'split'}
    fromMenu={historyMenu} visitingPeer={!!drawer.history} onBack={backFromHistory} onClosed={historyClosed} select={openFromHistory}/>}
  </CallTranscript.Provider></CallAudio.Provider>
  </LocationWindowContext.Provider>;
}
