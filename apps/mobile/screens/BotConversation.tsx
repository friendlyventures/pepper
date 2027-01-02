import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { QuickAdd } from './QuickAdd';
import { useLocalSearchParams } from 'expo-router';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { botDestination, type Override } from '../botPlacement';
import { tabUnread, type BotConversation, type BotView } from '../botUi';
import { maxColumn } from '../conversationLayout';
import { showAlert } from '../showAlert';
import { BotBlocks } from './BotBlocks';
import { BotMenu, BotPanels, openBotLink, type MobileBotKit } from './BotTools';
import { Sheet, useScreen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { noScrollIndicators } from './ui';

export function useBotDestination(bot: BotConversation | undefined, jump: boolean) {
  const { notificationVisit, botView, shareVisit, groupAppVisit } = useLocalSearchParams<{
    notificationVisit?: string; botView?: string; shareVisit?: string; groupAppVisit?: string;
  }>();
  const visit = groupAppVisit ? 'group-app-' + groupAppVisit : shareVisit ? 'share-' + shareVisit : notificationVisit;
  const [positions] = useState(() => new Map<string, number>());
  const [override, setOverride] = useState<Override>();
  const chatOnly = useCallback(() => setOverride({ visit, mode: 'chat' }), [visit]);
  if (jump && (override?.mode !== 'chat' || override.visit !== visit)) chatOnly();
  const destination = bot && !jump ? botDestination(override, visit, shareVisit && !groupAppVisit ? undefined : botView,
    bot.selected, bot.tabs, bot.messages) : undefined;
  return {
    destination, chatOnly, positions,
    choose(tab?: BotView, local?: boolean) {
      Keyboard.dismiss();
      setOverride({ visit, mode: 'preference' });
      bot?.select(tab, local);
    },
  };
}

export function BotTabs({ bot, selected, choose, chatUnread, kit, scope }: {
  kit: MobileBotKit; scope: string;
  bot: BotConversation; selected?: BotView; choose: (tab?: BotView) => void; chatUnread: boolean;
}) {
  const { base, color, s } = useStyles();
  const { width, fontScale } = useWindowDimensions();
  const compact = width < 360 || (width < 420 && fontScale > 1.15) ||
    (bot.tabs.length > 1 && width < 470);
  // Constrain the button to the viewport left by Chat and the actions, so
  // the label ellipsizes instead of being cut off by the horizontal scroller.
  const [stripWidth, setStripWidth] = useState(186);
  // Fit complete tabs when there is room. Keep the strip scrollable at large font sizes.
  const visible = Math.max(1, Math.min(bot.tabs.length, Math.floor(stripWidth / (94 * fontScale))));
  const tabWidth = Math.min(186, Math.floor(stripWidth / visible));
  const choosing = kit.overlay === 'tabs';
  function dismiss() { kit.setOverlay(undefined); }
  const current = selected?.id ?? '';
  const strip = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    strip.current?.scrollTo({ x: offsets.current.get(current) ?? 0, animated: false });
  }, [current]);
  const extras = bot.tabs.length > 1 || !!bot.approvals.length;
  function tab(view?: BotView) {
    const id = view?.id ?? '';
    const active = current === id;
    const badge = view ? tabUnread(bot, view) : chatUnread;
    const label = view?.title ?? 'Chat';
    return <Pressable key={id} onLayout={e => {
      if (!view) return;
      const x = e.nativeEvent.layout.x;
      offsets.current.set(id, x);
      if (active) strip.current?.scrollTo({ x, animated: false });
    }} testID={view ? 'bot-tab-' + view.id : 'bot-chat-tab'} accessibilityRole="tab"
      accessibilityState={{ selected: active }} accessibilityLabel={view ? label + ', ' + view.botName : label}
      accessibilityValue={badge ? { text: 'Unread' } : undefined}
      onPress={() => choose(view)} style={({ pressed }) => [
        s.tab, compact && s.compactTab, view && tabWidth < 186 && { width: tabWidth }, pressed && base.pressed,
      ]}>
      <Text style={[s.tabLabel, active && s.active]} numberOfLines={1}
        adjustsFontSizeToFit={compact} minimumFontScale={0.9}>{label}</Text>
      {badge && <View style={s.dot} />}
      {active && <View style={s.underline} />}
    </Pressable>;
  }
  return <View style={[s.strip, compact && s.compactStrip]}>
    {tab()}
    {!!bot.tabs.length && <ScrollView {...noScrollIndicators} horizontal ref={strip} style={{ flex: 1 }}
      onLayout={e => setStripWidth(e.nativeEvent.layout.width)}
      keyboardShouldPersistTaps="handled">{bot.tabs.map(tab)}</ScrollView>}
    {extras && <Pressable accessibilityLabel="All bot tabs" accessibilityRole="button"
      onPress={() => { Keyboard.dismiss(); kit.setOverlay('tabs'); }} style={base.action}>
      <SymbolView name={bot.tabs.length ? 'chevron.down' : 'plus'} tintColor={color.primary} size={17} />
      {(bot.approvals.length > 0 || bot.tabs.some(view => view.id !== current && tabUnread(bot, view))) &&
        <View style={[s.dot, s.moreDot]} />}
    </Pressable>}
    {extras && choosing && <Sheet title="Tabs" close={dismiss}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={s.page}>
        {bot.tabs.map(view => <Pressable key={view.id} accessibilityRole="button"
          accessibilityState={{ selected: current === view.id }} style={s.option}
          onPress={() => { dismiss(); choose(view); }}>
          <View style={s.shrink}><Text style={base.title}>{view.title}</Text><Text style={base.note}>{view.botName}</Text></View>
          {tabUnread(bot, view) && <View style={s.dot} />}
          {current === view.id && <SymbolView name="checkmark" size={18} tintColor={color.primary} />}
        </Pressable>)}
        {bot.approvals.map(view => <Pressable key={view.id} accessibilityRole="button" style={s.option}
          disabled={!!bot.pending} onPress={() => showAlert('Add “' + view.title + '”?', view.botName + ' wants to add a tab to this conversation.', [
            { text: 'Cancel', style: 'cancel' }, { text: 'Add tab', onPress: () => { dismiss(); approve(bot, view, true); } },
          ])}>
          <SymbolView name="plus" size={18} tintColor={color.primary} />
          <View style={s.shrink}><Text style={base.title}>{view.title}</Text><Text style={base.note}>{view.botName}</Text></View>
        </Pressable>)}
      </ScrollView>
    </Sheet>}
    {!bot.tabs.length && <View style={{ flex: 1 }} />}
    {selected && <View style={s.row}>
      <Pressable accessibilityLabel={selected.alerts ? 'Mute tab notifications' : 'Enable tab notifications'}
        accessibilityRole="button" style={base.action} onPress={() => bot.alerts(selected, !selected.alerts)}>
        <SymbolView name={selected.alerts ? 'bell' : 'bell.slash'} size={19} tintColor={selected.alerts ? color.primary : color.muted} />
      </Pressable>
      <BotMenu key={JSON.stringify([scope, selected.botId, selected.id])} view={selected} kit={kit} remove={selected.canApprove
        ? () => {
          kit.setOverlay('alert');
          showAlert('Remove “' + selected.title + '”?', selected.botName, [
            { text: 'Cancel', style: 'cancel', onPress: dismiss },
            { text: 'Remove tab', style: 'destructive', onPress: () => { dismiss(); approve(bot, selected, false); } },
          ], { onDismiss: dismiss });
        } : undefined} tab />
    </View>}
  </View>;
}

function approve(bot: BotConversation, view: BotView, enabled: boolean) {
  void bot.approve(view, enabled).catch(() => showAlert('Couldn’t update this tab. Please try again.'));
}

function Identity({ view }: { view: BotView }) {
  const { s, base } = useStyles();
  return <View style={s.identity}>
    <Text style={s.publisher} numberOfLines={1}>{view.botName}</Text>
    {view.private && <Text style={base.note}>Only you</Text>}
  </View>;
}

type Content = { bot: BotConversation; view: BotView; scope: string; disabled?: boolean; kit?: MobileBotKit };

export function BotContent({ bot, view, scope, disabled, kit }: Content) {
  return <BotBlocks key={JSON.stringify([scope, view.botId, view.surface, view.id, view.private])}
    onEdit={kit?.edit} seenCursor={kit?.seenCursor}
    blocks={view.blocks} packs={view.packs} pending={kit?.pending || bot.pending === view.id}
    disabled={disabled || kit?.disabled || (!!bot.pending && bot.pending !== view.id)}
    onAction={kit?.invoke ?? ((action, fields) => bot.invoke(view, action, fields))} onLink={kit?.open ?? openBotLink} />;
}

export function BotPage({ active, close, group, positions, keyboardManaged, ...content }: Content & {
  active: boolean; close?: () => void; group: boolean; positions: Map<string, number>; keyboardManaged?: boolean;
}) {
  const { color, s, base } = useStyles();
  const { bot, view, kit } = content;
  const { bottom, vertical, chatBar } = useScreen();
  const message = view.surface === 'message';
  const list = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const restored = useRef(false);
  useEffect(() => {
    if (message && active && view.unread && AppState.currentState === 'active') bot.seen(view);
  }, [message, active, bot, view]);
  const docked = view.approved && view.surface === 'tab' && view.blocks[0]?.type === 'quickAdd';
  const page = <View style={{ flex: 1 }}>
  <ScrollView {...noScrollIndicators} ref={list} style={base.screen} keyboardShouldPersistTaps="handled"
    onContentSizeChange={() => {
      if (restored.current) return;
      restored.current = true;
      const y = positions.get(view.id);
      if (y) list.current?.scrollTo({ y, animated: false });
    }}
    onScroll={({ nativeEvent }) => { if (restored.current) positions.set(view.id, Math.max(0, nativeEvent.contentOffset.y)); }}
    // Duo header actions can also trigger the status-bar shortcut, as in the transcript.
    scrollsToTop={!vertical && !chatBar}
    scrollEventThrottle={50}
    contentContainerStyle={[s.page, { paddingBottom: Math.max(16, bottom) }]}
    testID="bot-page" keyboardDismissMode="on-drag">
    {((group && !docked) || message || view.private) && <View style={s.row}>
      <Identity view={view} />
      {message && close && <Pressable onPress={close} style={base.action} accessibilityRole="button" accessibilityLabel="Back to chat">
        <SymbolView name="xmark" size={18} tintColor={color.muted} />
      </Pressable>}
    </View>}
    {message && <Text style={base.title}>{view.title}</Text>}
    {!!bot.error && <Text style={base.note} accessibilityRole="alert">{bot.error}</Text>}
    {!!kit?.error && !kit.sheet && !kit.prompt && !kit.confirmation &&
      <Text style={[base.copy, { color: color.error }]} accessibilityRole="alert">{view.botName} · {kit.error}</Text>}
    <BotContent {...content} />
  </ScrollView>
    {docked && <QuickAdd bot={bot} view={view} bottom={bottom} kit={kit} />}
    {kit && <BotPanels key={JSON.stringify([content.scope, view.botId, view.id])} kit={kit} view={view} />}
  </View>;
  return keyboardManaged ? page : <DockedPage>{page}</DockedPage>;
}

// The full-screen app already tracks the keyboard. Conversation tabs live
// below the group header, so use the IME height instead of screen coordinates.
function DockedPage({ children }: { children: React.ReactNode }) {
  const { height } = useReanimatedKeyboardAnimation();
  const inset = useAnimatedStyle(() => ({ flex: 1, paddingBottom: Math.max(0, -height.value) }));
  return <Animated.View style={inset}>{children}</Animated.View>;
}

const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
type Host = React.ComponentRef<typeof View>;

export function BotCards({ views, scope, bot, register, disabled }: {
  views?: BotView[]; scope: string; bot?: BotConversation; disabled: boolean;
  register: (id: string, node: Host | null) => void;
}) {
  const { s, base } = useStyles();
  if (!views?.length || !bot) return null;
  return <View style={s.cards}>
    {views.map(view => <View key={view.id} style={s.card} ref={view.unread ? node => register(view.id, node) : undefined} collapsable={false}>
      <View style={s.row}><Identity view={view} /><Text style={base.note}>{stamp.format(view.created * 1000)}</Text></View>
      <Text style={base.title}>{view.title}</Text>
      <BotContent {...{ bot, view, scope, disabled }} />
    </View>)}
  </View>;
}

// Only acknowledge exposed cards. Inverted list overscan can mount a card
// long before it reaches the area between header and composer.
export function useBotExposure(bot: BotConversation | undefined, visible: boolean,
  viewport: RefObject<Host | null>, header: RefObject<Host | null>, bottom: number) {
  const nodes = useRef(new Map<string, Host>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const check = useCallback(() => {
    clearTimeout(timer.current);
    if (!visible || !bot || !nodes.current.size) return;
    timer.current = setTimeout(() => {
      const box = viewport.current?.getBoundingClientRect();
      if (!box?.height || AppState.currentState !== 'active') return;
      const top = Math.max(box.top, header.current?.getBoundingClientRect().bottom ?? box.top);
      for (const item of bot.messages) {
        if (!item.unread) continue;
        const rect = nodes.current.get(item.id)?.getBoundingClientRect();
        if (rect?.height && Math.min(box.bottom - bottom, rect.bottom) - Math.max(top, rect.top) >= 40) bot.seen(item);
      }
    }, 180);
  }, [bot, bottom, header, viewport, visible]);
  useLayoutEffect(() => { check(); return () => clearTimeout(timer.current); }, [check]);
  function register(id: string, node: Host | null) {
    if (node) { nodes.current.set(id, node); check(); }
    else nodes.current.delete(id);
  }
  return { check, register };
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  strip: { flexDirection: 'row', paddingStart: 10, paddingEnd: 6, alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  shrink: { flexShrink: 1 },
  moreDot: { position: 'absolute', right: 7, top: 8 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, backgroundColor: color.surface, borderRadius: 15 },
  tab: { minHeight: 44, maxWidth: 186, paddingHorizontal: 14, gap: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  compactStrip: { paddingStart: 0, paddingEnd: 0 },
  compactTab: { minWidth: 48, paddingHorizontal: 6 },
  tabLabel: { flexShrink: 1, fontSize: 15, fontWeight: '600', color: color.muted },
  active: { color: color.primary },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.primary },
  underline: { position: 'absolute', bottom: 0, height: 3, left: 10, right: 10, backgroundColor: color.primary, borderRadius: 3 },
  identity: { flex: 1, gap: 6, alignItems: 'center', flexDirection: 'row' },
  publisher: { color: color.primary, flexShrink: 1, fontWeight: '600', fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center' },
  page: { paddingTop: 15, paddingHorizontal: 16, gap: 10, width: '100%', alignSelf: 'center', maxWidth: maxColumn },
  cards: { gap: 6, paddingVertical: 5, paddingHorizontal: 4 },
  card: { paddingHorizontal: 15, paddingVertical: 12, borderRadius: 20, borderBottomLeftRadius: 6,
    gap: 9, backgroundColor: color.surface, maxWidth: 480 },
}));
