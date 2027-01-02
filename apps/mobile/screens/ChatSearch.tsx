import { requireNativeModule } from 'expo';
import { useFocusEffect, useNavigation } from 'expo-router';
import type { NativeStackNavigationProp } from 'expo-router/native-stack';
import { createContext, type ComponentProps, type ComponentRef, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, findNodeHandle, FlatList, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import Motion, { type SharedValue, useAnimatedStyle } from 'react-native-reanimated';

import { chatListPosition } from '../chatPanes';
import { useChat } from '../chatContext';
import type { ChatsSearch } from './ContactSearch';
import { CallCover } from './CallMenu';
import { PhotoPresentation } from '../MessagePhoto';
import { CodeClipboard, useMessageContent } from '../links/MessageText';
import type { Message, MessageRef, Person } from '../model';
import { MessageActions } from './MessageActions';
import { useChatTimestamp } from '../useChatTimestamp';
import { sharedSpeech } from '../searchIndex';
import { searchFilters, searchLabel, useChatSearch, type SearchFilter, type SearchResult } from '../useChatSearch';
import type { ConversationSearchSession } from '../useConversationSearch';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { actionSize, themedStyles } from './theme';
import { Avatar, ButtonFace, ControlSurface, IconButton, noScrollIndicators, useLiquidGlass } from './ui';

const actions = requireNativeModule<{ resumeComposer: (tag: number) => Promise<boolean> }>('PepperActions');

// When search and the composer exchange focus, Android may accept
// focus before it serves the new input connection. The native helper
// retries on the next frame only if this editor still owns focus.
export function resumeSearchKeyboard(editor: ComponentRef<typeof TextInput> | null) {
  if (Platform.OS !== 'android') return;
  const tag = findNodeHandle(editor);
  if (tag != null) void actions.resumeComposer(tag);
}

function useSession() {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SearchFilter>('all');
  const [selection, select] = useState<string>();
  const offset = useRef(0);
  const hits = useChatSearch(useChat(), query, filter);
  function reset() {
    offset.current = 0;
    select(undefined);
  }
  return { ...hits, query, filter, selection, select, offset,
    remember(y: number) { offset.current = y; },
    type(text: string) { reset(); setQuery(text); },
    filterBy(value: SearchFilter) { reset(); setFilter(value); },
  };
}

// The split sidebar is remounted when switching conversations. Keep a single
// search cursor above the stack, with only an opaque ticket in route params.
function useGlobalState() {
  const session = useSession();
  // Routes can mount independent copies of the same account's sidebar.
  const [chats] = useState(chatListPosition);
  const [tablet] = useState(chatListPosition);
  const [rail] = useState(chatListPosition);
  const [recents] = useState(chatListPosition);
  // Keep separate history positions in the account's navigation session.
  const [calls] = useState(() => {
    let missed = false;
    return { all: chatListPosition(), filtered: chatListPosition(),
      selected: () => missed, select: (value: boolean) => { missed = value; } };
  });
  const [open, setOpen] = useState(false);
  const { setBusy } = useChat();
  useEffect(() => {
    if (!open) return;
    setBusy(true, 'automatic');
    return () => setBusy(false, 'automatic');
  }, [open, setBusy]);
  return { session, open, setOpen, chats, tablet, rail, recents, calls };
}

type Target = { peer: string; ref: MessageRef; ticket?: string; scoped?: boolean };
function useJumpState() {
  const [target, setTarget] = useState<Target>();
  const [profilePeer, setProfilePeer] = useState<string>();
  const nonce = useRef(0);
  return useMemo(() => ({ target, profilePeer, setProfilePeer,
    requestScoped(peer: string, { sender, id }: MessageRef) {
      setTarget({ peer, ref: { sender, id }, scoped: true });
    },
    request(peer: string, { sender, id }: MessageRef, navigating = false) {
      const ticket = navigating ? String(++nonce.current) : undefined;
      setTarget({ peer, ref: { sender, id }, ticket });
      return ticket;
    },
    consume: (current: Target) => setTarget(value => value === current ? undefined : value),
  }), [target, profilePeer]);
}

const Global = createContext<ReturnType<typeof useGlobalState> | null>(null);
const VoiceHit = createContext<{ peer: string; message: Message; query: string } | undefined>(undefined);
export const useVoiceHit = () => useContext(VoiceHit);
const Jump = createContext<ReturnType<typeof useJumpState> | null>(null);
export const useGlobalSearch = () => useContext(Global)!;
export const useSearchJump = () => useContext(Jump)!;

export function ChatSearchProvider({ children }: { children: ReactNode }) {
  const global = useGlobalState();
  const jump = useJumpState();
  const { voiceHit, query } = global.session;
  const voice = useMemo(() => global.open && voiceHit?.message
    ? { peer: voiceHit.person.id, message: voiceHit.message, query } : undefined, [global.open, voiceHit, query]);
  return <Global.Provider value={global}><Jump.Provider value={jump}>
    <VoiceHit.Provider value={voice}>{children}</VoiceHit.Provider>
  </Jump.Provider></Global.Provider>;
}

type ScopedActions = Pick<ComponentProps<typeof MessageActions>, 'onReply' | 'onForward' | 'onEdit' | 'onSelect'>;

type PanelProps = {
  close: () => void;
  visible?: boolean;
} & ({
  scoped?: false; open: boolean; split: boolean; activate: () => void; progress: SharedValue<number>;
  render: (chats: ChatsSearch) => ReactNode;
  session: ReturnType<typeof useSession>; choose: (item: SearchResult) => void; children?: ReactNode;
} | {
  scoped: true; session: ConversationSearchSession; messageActions: ScopedActions;
});

export function SearchDock({ session }: { session: ConversationSearchSession }) {
  const { base, s, color } = useStyles();
  const glass = useLiquidGlass();
  const { canOlder, canNewer, countLabel, list } = session;
  return <View style={s.dock}>
    {!list && !!session.current && <>
      <IconButton testID="older-match" name="chevron.up" label="Older match" onPress={session.older} disabled={!canOlder} />
      <IconButton testID="newer-match" name="chevron.down" label="Newer match" onPress={session.newer} disabled={!canNewer} />
    </>}
    <View style={s.count}>
      {!!countLabel && <Text testID="search-count" accessibilityLiveRegion="polite" numberOfLines={1}
        adjustsFontSizeToFit style={s.counter}>{countLabel}</Text>}
    </View>
    <Pressable testID="toggle-search-list" accessibilityRole="button" onPress={() => session.setList(!list)}
      style={({ pressed }) => !glass && pressed && base.pressed}>
      <ButtonFace style={s.toggle} radius={actionSize / 2} fallback={color.surface}>
        <Text maxFontSizeMultiplier={1.25} style={s.toggleText}>{list ? 'Show in Chat' : 'Show as List'}</Text>
      </ButtonFace>
    </Pressable>
  </View>;
}

// A hit is only a snippet. Give the native menu the original message,
// so copying a match never truncates the body or substitutes a page title.
function ResultActions({ message, person, children, messageActions }: {
  message: Message; person: Person; children: ReactNode; messageActions?: ScopedActions;
}) {
  const { account } = useChat();
  const { links, codes, parts, card } = useMessageContent(message);
  // The global list has no active conversation. Keep it read-only by
  // withholding the chat target and its mutation actions.
  return <MessageActions {...messageActions} region="result" item={message} contact={messageActions ? person : undefined} outgoing={message.sender === account.id}
    links={links} codes={codes} parts={parts} previewHref={card?.link.href} reactionWidth={0} delivery="" label={message.body}>
    {() => children}
  </MessageActions>;
}

export function SearchPanel(props: PanelProps) {
  const { session, close, visible = true, scoped } = props;
  const dismissCall = useContext(CallCover);
  const covered = useContext(PhotoPresentation)?.viewing || !!dismissCall;
  const { base, s, color } = useStyles();
  const { bottom, vertical, chatBar } = useScreen();
  const timestamp = useChatTimestamp();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const list = useRef<FlatList<SearchResult>>(null);
  const localOffset = useRef(0);
  const selection = scoped ? session.selectedKey : session.selection;
  const active = scoped || props.open;
  const inline = scoped && !session.list;
  const [filters, setFilters] = useState(false);
  const progress = scoped ? undefined : props.progress;
  const inset = !scoped && !props.split ? chatBar : undefined;
  const fieldStyle = useAnimatedStyle(() => ({
    marginLeft: (inset?.marginLeft ?? 0) * (progress?.value ?? 0),
    marginRight: (inset?.marginRight ?? 0) * (progress?.value ?? 0),
    paddingEnd: (actionSize + 10) * (progress?.value ?? 0),
    transform: [{ translateY: 2 * (progress?.value ?? 0) }],
  }));
  const cancelStyle = useAnimatedStyle(() => ({
    opacity: progress?.value ?? 0, transform: [{ scale: 0.78 + 0.22 * (progress?.value ?? 0) }],
  }));
  const { query, filter, results, more, loading, refreshing, showProgress, loadMore } = session;
  const recent = !query.trim() && (filter === 'all' || filter === 'chats');
  const firstMessage = results.findIndex(item => item.message);
  const prompt = scoped && !query.trim() && filter === 'messages';
  const navigation = useNavigation<NativeStackNavigationProp<{ conversation: { peer: string } }>>();
  // A second copy of the sidebar may still be mounted below the active
  // route. Only the visible route can claim the keyboard.
  const autofocus = useRef(active && !selection);
  useFocusEffect(useCallback(() => {
    if (visible && !covered && autofocus.current) {
      autofocus.current = false;
      input.current?.focus();
      // UIKit can refuse a responder change while popping the profile.
      if (scoped) return navigation.addListener('transitionEnd', ({ data }) => {
        if (!data.closing && !input.current?.isFocused()) input.current?.focus();
      });
    }
  }, [visible, covered, scoped, navigation]));
  useFocusEffect(useCallback(() => {
    if (!active || !visible || covered) return;
    const handler = BackHandler.addEventListener('hardwareBackPress', () => {
      if (scoped && session.list) session.setList(false);
      else close();
      return true;
    });
    return () => handler.remove();
  }, [active, visible, covered, close, scoped, session]));

  function type(text: string) {
    localOffset.current = 0;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    session.type(text);
  }

  // Inset only the background so the input and its controls keep their full touch targets.
  const { fontScale } = useWindowDimensions();
  const pillHeight = Math.min(actionSize, Math.max(36, Math.ceil(20 * fontScale) + 12));
  const field = <View style={s.field}>
    {scoped ? <ControlSurface radius={actionSize / 2} fallback={color.surface} /> :
      <View pointerEvents="none" style={[s.pill, { marginVertical: (actionSize - pillHeight) / 2 }]} />}
    {inline && showProgress ? <ActivityIndicator color={color.muted} /> :
      <Pressable accessible={false} disabled={scoped} onPress={() => input.current?.focus()} hitSlop={12}>
        <SymbolView name="magnifyingglass" size={18} tintColor={color.muted} />
      </Pressable>}
    <TextInput ref={input} testID={scoped ? 'scoped-search-input' : active ? 'chat-search-input' : 'open-chat-search'}
      accessibilityLabel={scoped ? 'Search this chat' : 'Search chats and messages'}
      onFocus={() => {
        if (!scoped && !props.open) {
          setFilters(false);
          props.activate();
        }
        resumeSearchKeyboard(input.current);
      }}
      value={query} onChangeText={covered ? undefined : type} autoCorrect={false} autoCapitalize="none"
      placeholder={scoped ? 'Search this chat' : 'Search'} placeholderTextColor={color.muted} returnKeyType="search"
      onKeyPress={event => {
        if (event.nativeEvent.key === 'Escape' && (dismissCall || !covered)) (dismissCall ?? close)();
      }} style={s.input} />
    {!!query && <Pressable style={base.action} accessibilityRole="button" accessibilityLabel="Clear search"
      onPress={() => { type(''); input.current?.focus(); }}>
      <SymbolView name="xmark" size={16} weight="semibold" tintColor={color.muted} />
    </Pressable>}
    {!scoped && active && !query && <Pressable style={base.action} accessibilityRole="button"
      accessibilityLabel="Search filters" accessibilityState={{ expanded: filters || filter !== 'all' }}
      onPress={() => {
        setFilters(!filters && filter === 'all');
        if (filter !== 'all') session.filterBy('all');
      }}>
      <SymbolView name="slider.horizontal.3" size={18} tintColor={filter !== 'all' ? color.primary : color.muted} />
    </Pressable>}
  </View>;
  const cancel = <IconButton name="xmark" label="Close search" testID="cancel-search" onPress={close} />;
  const bar = scoped ? <View style={[s.bar, vertical && s.rail, chatBar]}>{field}{cancel}</View> :
    <Motion.View style={[s.searchRow, fieldStyle]} onAccessibilityEscape={active ? close : undefined}>
      {field}
      <Motion.View pointerEvents={active ? 'auto' : 'none'} aria-hidden={!active} style={[s.cancel, cancelStyle]}>
        {cancel}
      </Motion.View>
    </Motion.View>;
  const showFilters = scoped || filters || !!query || filter !== 'all';
  const panel = <View pointerEvents={inline ? 'box-none' : 'auto'} style={inline ? s.inline : base.screen} onAccessibilityEscape={close}>
    {scoped && bar}
    {!inline && showFilters && <ScrollView horizontal {...noScrollIndicators} style={s.filterStrip} contentContainerStyle={s.filters}
      keyboardShouldPersistTaps="handled">
      {searchFilters.map(value => {
        if (scoped && (value === 'all' || value === 'chats')) return null;
        const selected = value === filter;
        return <Pressable key={value} testID={'search-filter-' + value} accessibilityRole="tab"
          accessibilityState={{ selected }} onPress={() => {
            if (selected) return;
            localOffset.current = 0;
            list.current?.scrollToOffset({ offset: 0, animated: false });
            session.filterBy(value);
          }} style={({ pressed }) => [s.filter, selected && s.selected, pressed && base.pressed]}>
          <Text style={[s.label, selected && { color: color.primary }]}>{searchLabel(value)}</Text>
        </Pressable>;
      })}
    </ScrollView>}
    {!inline && (!scoped && recent ? props.children : <FlatList {...noScrollIndicators} ref={list} keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={!scoped} contentInset={{ bottom: scoped ? 0 : bottom }}
      contentContainerStyle={{ paddingBottom: 24 }} onScroll={e => {
        const y = Math.max(0, e.nativeEvent.contentOffset.y);
        if (scoped) localOffset.current = y;
        else session.remember(y);
      }}
      onLayout={() => {
        const offset = scoped ? localOffset.current : session.offset.current;
        if (offset > 0) list.current?.scrollToOffset({ offset, animated: false });
      }}
      data={results} onEndReached={visible && more && !loading ? loadMore : undefined} onEndReachedThreshold={0.6}
      ListEmptyComponent={showProgress || (loading && !refreshing) ? undefined :
        <Text style={[base.copy, s.empty]}>{prompt ? 'Search messages' : 'No matches'}</Text>}
      ListFooterComponent={showProgress ? <ActivityIndicator style={s.empty} color={color.muted} /> : undefined}
      renderItem={({ item, index }) => {
        const { person, title, message, snippet, match } = item;
        const selected = item.key === selection;
        const bot = person.bot || message?.botAuthorName || person.group?.members.some(p => p.id === message?.sender && p.bot);
        const hit = (
          <Pressable testID={'search-result-' + index} accessibilityRole="button" accessibilityState={{ selected }} disabled={refreshing}
            style={({ pressed }) => [s.hit, (pressed || selected) && s.highlight]}
            onPress={() => {
              if (scoped) session.choose(item);
              else { session.select(item.key); session.revealVoice(item); Keyboard.dismiss(); props.choose(item); }
            }}>
            <Avatar person={person} size={44} />
            <View style={s.details}>
              <View style={s.line}>
                <Text style={[base.title, { flex: 1 }]} numberOfLines={1}
                  accessibilityLabel={bot ? title + ', bot' : undefined}>{title}</Text>
                {message && <Text numberOfLines={1} style={base.note}>{timestamp(message.createdAt)}</Text>}
              </View>
              <Text numberOfLines={2} style={s.preview}>{match ? <>
                {snippet.slice(0, match[0])}<Text style={s.match}>{snippet.slice(...match)}</Text>{snippet.slice(match[1])}
              </> : snippet}</Text>
            </View>
          </Pressable>
        );
        return <>
          {index === firstMessage && index > 0 && <Text accessibilityRole="header" style={[base.note, s.heading]}>Messages</Text>}
          {message && !message.botNotice && !message.notificationPreview && !refreshing &&
            (scoped || ((message.body || sharedSpeech(message)) && message.status !== 'failed' && message.status !== 'queued'))
            ? <ResultActions message={message} person={person} messageActions={scoped ? props.messageActions : undefined}>{hit}</ResultActions> : hit}
        </>;
      }} />)}
  </View>;
  return scoped ? panel : props.render({
    // Focusing an empty field should move the existing chats, including
    // pinned tiles, rather than replacing them with a new recents list.
    field: bar, open: active, progress: props.progress,
    results: active && showFilters && <CodeClipboard colors={color} bottom={bottom + 12}>{panel}</CodeClipboard>,
  });
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  bar: { paddingTop: 8, paddingHorizontal: 14, flexDirection: 'row', gap: 10, alignItems: 'center' },
  rail: { paddingTop: 24 },
  inline: { flex: 1 },
  dock: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6, gap: 6 },
  count: { flex: 1, alignItems: 'center' },
  counter: { fontSize: 14, fontVariant: ['tabular-nums'], fontWeight: '500', color: color.muted },
  toggle: { justifyContent: 'center', minHeight: actionSize, paddingHorizontal: 14 },
  toggleText: { color: color.primary, fontSize: 14, fontWeight: '600' },
  field: { flex: 1, flexDirection: 'row', paddingLeft: 14, gap: 8, alignItems: 'center' },
  pill: { ...StyleSheet.absoluteFill, borderRadius: actionSize / 2, backgroundColor: color.surface },
  input: { height: actionSize, flex: 1, paddingRight: 4, fontSize: 16, color: color.text },
  searchRow: { flex: 1, flexDirection: 'row' },
  cancel: { position: 'absolute', top: 0, end: 0, width: actionSize, height: actionSize },
  // Keep the labels' intrinsic height. Only the results list should shrink when space is tight.
  filterStrip: { flexGrow: 0, flexShrink: 0 },
  filters: { paddingHorizontal: 12, paddingVertical: 8, gap: 2 },
  filter: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 20 },
  selected: { backgroundColor: color.selection },
  label: { color: color.muted, fontWeight: '600', fontSize: 14 },
  hit: { flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 10 },
  highlight: { backgroundColor: color.surface },
  details: { flex: 1, gap: 2 },
  line: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  heading: { fontWeight: '600', marginHorizontal: 16, marginTop: 14, marginBottom: 4 },
  preview: { fontSize: 15, lineHeight: 18, color: color.muted },
  match: { color: color.primary, fontWeight: '700' },
  empty: { marginTop: 40, textAlign: 'center', color: color.muted },
}));
