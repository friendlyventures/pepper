import { shareText } from './shareSelection';
import { QuickAdd } from '../../../mobile/screens/QuickAdd';
import { notificationLabel } from '../../shared/chatMute';
import { chatMuteMenu } from '../../../mobile/chatMuteMenu';
import { useChat } from '../../../mobile/chatContext';
import type { Person } from '../../../mobile/model';
import { AppMenu, AppError } from './BotMenu';
import { useBotBack } from '../../shared/native/Bots';
import { useAppPage, useAppSettings } from '../../shared/useBotApp';
import type { ConversationProps } from './Conversation';
import { showMuteOptions, ToolbarActions, toolbarCircle } from './ChatToolbar';
import { GlassButton } from './Glass';
import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { tabUnread, type BotView } from '../../../mobile/botUi';
import { linkHost } from '../../../mobile/botBlock';
import { openLink } from '../../../mobile/links/MessageText';
import { BotBlocks } from '../../../mobile/screens/BotBlocks';
import { tabHeight, viewTitle } from '../../shared/botSurfaces';
import type { BotApp, BotKeyboard } from '../../shared/useBotApp';
import { Avatar, Button, Glyph, MacPressable, useColors } from './ui';

type Props = { bot: BotApp };

export function Surface({ bot, view }: Props & { view: BotView }) {
  const c = useColors();
  const app = bot.app!;
  const restore = useRef<(() => void) | undefined>(undefined);
  const editing = bot.kit.prompt?.value !== undefined;
  React.useEffect(() => {
    if (!editing && restore.current) {
      const focus = restore.current;
      restore.current = undefined;
      const frame = requestAnimationFrame(focus);
      return () => cancelAnimationFrame(frame);
    }
  }, [editing]);
  return <>
    {view.private && <View style={s.line}>
      <Glyph name="lock.fill" size={11} color={c.muted}/>
      <Text style={{ color: c.muted, fontSize: 12 }}>Only you</Text>
    </View>}
    {view.approved && <BotBlocks onShare={shareText} key={bot.key(view)} blocks={view.blocks} packs={view.packs}
      editIcon={<Glyph name="pencil" color={c.muted} size={14}/>}
      onEdit={view.surface === 'tab' ? (label, edit, focus) => {
        restore.current = focus;
        bot.kit.edit(label, edit);
      } : undefined}
      seenCursor={view.surface === 'tab' ? bot.kit.seenCursor : undefined}
      onLink={href => {
        const host = linkHost(href);
        if (host) openLink({ text: href, href, host, destination: href });
      }}
      pending={app.pending === view.id} disabled={view.surface === 'tab' ? bot.kit.disabled : !!app.pending || !!(app.appOnly && app.loading)}
      onAction={view.surface === 'tab' ? bot.kit.invoke : (id, fields) => app.invoke(view, id, fields)} />}
  </>;
}

export function BotCard({ bot, view }: Props & { view: BotView }) {
  const c = useColors();
  return <View style={[s.card, { backgroundColor: c.surface }]}>
    <View style={s.line}>
      <Text style={[s.author, { color: c.primary }]}>{view.botName}</Text>
      <Text style={{ color: c.muted, fontSize: 12 }}>
        {new Date(view.created * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
      </Text>
    </View>
    {!!view.title && <Text style={{ fontWeight: '600', fontSize: 15, color: c.text }}>{view.title}</Text>}
    <Surface bot={bot} view={view}/>
  </View>;
}

function Tabs({ bot }: Props) {
  const c = useColors();
  const scroll = useRef<ScrollView>(null);
  const { app, panel, choose } = bot;
  const positions = useRef(new Map<string, { x: number; width: number }>());
  const offset = useRef(0);
  const width = useRef(0);
  function reveal(id: string) {
    const box = positions.current.get(id);
    if (!box || !width.current) return;
    if (box.x < offset.current || box.x + box.width > offset.current + width.current)
      scroll.current?.scrollTo({ x: Math.max(0, box.x - 12), animated: false });
  }
  React.useLayoutEffect(() => reveal(panel?.id ?? ''), [panel?.id]);
  if (!app) return null;
  return <View style={[s.line, { height: tabHeight, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, paddingHorizontal: 10 }]}>
  <MacPressable accessibilityRole="tab" accessibilityState={{ selected: !panel }} accessibilityLabel="Chat"
    focusable={!app.pending} disabled={!!app.pending} onPress={() => choose()}
    highlight={c.surface} style={[s.line, s.tab, !panel && { backgroundColor: c.selection }]}>
    <Text style={{ fontSize: 13, fontWeight: '600', color: panel ? c.muted : c.primary }}>Chat</Text>
  </MacPressable>
  <ScrollView ref={scroll} horizontal
    style={{ flex: 1, height: tabHeight }}
    contentContainerStyle={s.line} scrollEventThrottle={16}
    onScroll={e => { offset.current = e.nativeEvent.contentOffset.x; }}
    onLayout={e => { width.current = e.nativeEvent.layout.width; reveal(panel?.id ?? ''); }}>
    {[...app.tabs, ...app.approvals].map(tab => {
      const title = tab.title;
      const id = tab.id;
      const selected = panel?.id === id;
      const unread = tabUnread(app, tab);
      const suffix = !tab.approved ? ' · Review' : '';
      return <MacPressable key={id} accessibilityRole="tab" accessibilityState={{ selected }}
        accessibilityLabel={viewTitle(tab, bot.group) + suffix + (unread ? ', unread' : '')}
        focusable={!app.pending} disabled={!!app.pending} onPress={() => choose(tab)}
        onFocus={() => reveal(id)}
        onLayout={e => { positions.current.set(id, e.nativeEvent.layout); if (selected) reveal(id); }}
        highlight={c.surface} style={[s.line, s.tab, selected && { backgroundColor: c.selection }]}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '600', color: selected ? c.primary : c.muted, maxWidth: 190 }}>
          {title + suffix}
        </Text>
        {unread && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.primary }}/>}
      </MacPressable>;
    })}
  </ScrollView>
  {panel?.approved && <Button label={panel.alerts ? 'Mute notifications' : 'Enable notifications'}
          disabled={!!app.pending} onPress={() => app.alerts(panel, !panel.alerts)}>
          <Glyph name={panel.alerts ? 'bell' : 'bell.slash'} color={c.muted}/>
        </Button>}
  {panel?.approved && <AppMenu bot={bot}/>}
  </View>;
}

function Page({ bot, view }: Props & { view: BotView }) {
  const c = useColors();
  const [confirm, setConfirm] = useState(false);
  const app = bot.app!;
  return <View style={{ flex: 1 }}>
  <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
    <View style={[s.content, { maxWidth: 660, alignSelf: 'center', width: '100%' }]}>
      {bot.group && view.blocks[0]?.type !== 'quickAdd' && <Text style={{ color: c.muted, fontSize: 12 }}>{view.botName}</Text>}
      {!view.approved && <Text style={{ color: c.text }}>Allow {view.botName} to add “{view.title}” to this conversation?</Text>}
      <Surface bot={bot} view={view}/>
      {!app.appOnly && view.canApprove && <View style={[s.line, { justifyContent: 'flex-end' }]}>
        {confirm && <Button label="Cancel" onPress={() => setConfirm(false)} />}
        <Button label={!view.approved ? 'Allow tab' : confirm ? 'Confirm removal' : 'Remove tab'}
          disabled={!!app.pending} danger={view.approved} onPress={() => {
            if (view.approved && !confirm) return setConfirm(true);
            void app.approve(view, !view.approved).catch(() => {});
          }} />
      </View>}
    </View>
  </ScrollView>
  <QuickAdd bot={app} view={view} kit={bot.kit} /></View>;
}

export function BotPanel({ bot, top }: Props & { top: number }) {
  const c = useColors();
  if (!bot.tabs) return null;
  const { panel } = bot;
  return <View style={{ position: 'absolute', left: 0, right: 0, top, bottom: panel ? 0 : undefined,
    backgroundColor: c.background, zIndex: 3 }}>
    <Tabs bot={bot}/>
    {panel && <Page key={panel.id} bot={bot} view={panel}/>}
    <AppError bot={bot}/>
  </View>;
}

type Keys = { keys: BotKeyboard; close: () => void };

export function KeyboardButton({ keys, close }: Keys) {
  const c = useColors();
  if (!keys.available) return null;
  return <Button label={keys.open ? 'Return to typing' : 'Open bot keyboard'} style={s.trigger}
    onPress={keys.open ? close : keys.toggle} disabled={keys.pending}>
    {keys.open ? <Text style={{ color: c.muted, fontSize: 11, fontWeight: '600' }}>ABC</Text>
      : <Glyph name="keyboard" color={c.muted} size={17}/>}
  </Button>;
}

export function BotKeys({ bot, keys, close, height, width }: Props & Keys & { height: number; width: number }) {
  const c = useColors();
  const view = keys.keyboard;
  if (!keys.open) return null;
  return <View style={[s.keys, { backgroundColor: c.panel, borderColor: c.line, maxWidth: width }]}>
    <ScrollView style={{ maxHeight: Math.min(300, height * .42) }} contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <View style={s.line}>
        <Text style={[s.author, { color: c.primary }]}>{view ? viewTitle(view, true) : 'Bot keyboards'}</Text>
        <Button label="Close keyboard" onPress={close} disabled={keys.pending}>
          <Glyph name="chevron.down" size={14} color={c.muted}/>
        </Button>
      </View>
      {view ? <Surface bot={bot} view={view}/> : bot.app!.keyboards.map(item =>
        <Button key={item.id} label={viewTitle(item, true)} onPress={() => keys.pick(item.id)}/>)}
    </ScrollView>
  </View>;
}

const s = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  author: { flex: 1, fontSize: 13, fontWeight: '600' },
  tab: { borderRadius: 15, paddingHorizontal: 11, height: 30, cursor: 'pointer' },
  card: { alignSelf: 'flex-start', width: '100%', maxWidth: 410, gap: 10, marginVertical: 5, borderRadius: 18,
    borderBottomLeftRadius: 5, padding: 14 },
  content: { padding: 14, gap: 10 },
  trigger: { position: 'absolute', bottom: 1, right: 2, width: 36, minHeight: 32, paddingHorizontal: 0 },
  keys: { alignSelf: 'center', width: '100%', borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
});

export function AppSettings({ peer, active }: { peer: Person; active?: boolean }) {
  const c = useColors();
  const { rows: choices, back } = useAppSettings(useChat(), peer, active);
  useBotBack(back);
  return <>{choices.map(choice => <View key={choice.key} style={{ gap: 10, padding: 12,
    backgroundColor: c.surface, borderRadius: 14, marginBottom: 12 }}>
    <View style={choice.review ? { gap: 10 } : s.line}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 14, fontWeight: '600' }}>{choice.title}</Text>
        {!!choice.publisher && <Text style={{ color: c.muted, fontSize: 12 }}>{choice.publisher}</Text>}
      </View>
      {choice.review && <Text style={{ color: c.text, fontSize: 13, lineHeight: 18 }}>{choice.message}</Text>}
      <View style={[s.line, { justifyContent: 'flex-end', flexWrap: 'wrap' }]}>
        {choice.review && <Button label="Cancel" onPress={choice.cancel}/>}
        <Button primary={choice.review} label={choice.label} disabled={choice.disabled} onPress={choice.submit}/>
      </View>
    </View>
    {!!choice.error && <Text accessibilityRole="alert" style={{ color: c.error }}>{choice.error}</Text>}
  </View>)}</>;
}

export function AppPage({ peer, destination, active, focused, obscured, forwarding, ref, details, sidebar, back,
  backLabel, initialPosition, jump, onJump }: ConversationProps) {
  const c = useColors();
  const chat = useChat();
  const mute = chatMuteMenu(chat, peer);
  const bellAnchor = useRef<View>(null);
  const { bot, view, bell, title } =
    useAppPage(chat, peer, destination, active && focused && !obscured && !forwarding);
  const app = bot.app;
  function showNotifications() {
    if (!view || !app || app.pending) return;
    const toggle = () => app.alerts(view, !view.alerts);
    if (!mute) return toggle();
    showMuteOptions(bellAnchor, mute, {
      label: view.alerts ? 'Mute tab notifications' : 'Enable tab notifications', run: toggle,
    });
  }
  React.useEffect(() => { if (jump && view) onJump(true); }, [jump, view, onJump]);
  React.useImperativeHandle(ref, () => ({
    position: () => initialPosition, selecting: false, switchBlocked: !!app?.pending,
    focus() {}, dismissSelection: () => false, finishQuality() {},
    dismissAction: () => !!app?.pending,
  }));
  return <View style={{ flex: 1, backgroundColor: c.background }}>
    <View style={[s.line, { paddingHorizontal: 10, height: 49, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line }]}>
      {back && <GlassButton toolbarButton label={backLabel || 'Back'}
        style={toolbarCircle} onPress={back} disabled={!!app?.pending}>
        <Glyph name="chevron.left" color={c.primary}/>
      </GlassButton>}
      <GlassButton toolbarButton label={peer.name + (peer.group ? ', group details' : ', profile')} onPress={details}
        style={[s.line, { flexShrink: 1, height: 36, paddingLeft: 4, paddingRight: 10 }]}>
        <Avatar person={peer} size={28}/>
        <View pointerEvents="none" style={{ flexShrink: 1 }}>
          <Text numberOfLines={1} style={{ color: c.text, fontSize: 13, fontWeight: '600' }}>{peer.name}</Text>
          {!!title && title !== peer.name && <Text numberOfLines={1} style={{ color: c.muted, fontSize: 11 }}>{title}</Text>}
        </View>
        <Glyph name="chevron.right" color={c.muted} size={11}/>
      </GlassButton>
      <View style={{ flex: 1 }}/>
      {view && app && <GlassButton toolbarButton ref={bellAnchor}
        label={notificationLabel(mute, view.alerts, bell)}
        style={toolbarCircle} disabled={!!app.pending}
        nativeID="pepper-chat-mute-bell" onAccessibilityTap={showNotifications} onPress={showNotifications}>
        <Glyph name={view.alerts && !mute?.muted ? 'bell' : 'bell.slash'} color={c.primary}/>
      </GlassButton>}
      {view && <AppMenu bot={bot} toolbar/>}
      <ToolbarActions sidebar={sidebar}/>
    </View>
    {!view ? <Text accessibilityRole="progressbar" style={{ color: c.muted, padding: 16 }}>Loading…</Text> : <>
      <Page bot={bot} view={view}/>
      <AppError bot={bot}/>
    </>}
  </View>;
}
