import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { BotView } from '../../../mobile/botUi';
import { linkHost } from '../../../mobile/botBlock';
import { openLink } from '../../../mobile/links/MessageText';
import { BotBlocks } from '../../../mobile/screens/BotBlocks';
import { tabHeight, viewTitle } from '../../shared/botSurfaces';
import type { BotApp, BotKeyboard } from '../../shared/useBotApp';
import { Button, Glyph, MacPressable, useColors } from './ui';

type Props = { bot: BotApp };

export function Surface({ bot, view }: Props & { view: BotView }) {
  const c = useColors();
  const app = bot.app!;
  return <>
    {view.private && <View style={s.line}>
      <Glyph name="lock.fill" size={11} color={c.muted}/>
      <Text style={{ color: c.muted, fontSize: 12 }}>Only you</Text>
    </View>}
    {view.approved && <BotBlocks key={bot.key(view)} blocks={view.blocks}
      onLink={href => {
        const host = linkHost(href);
        if (host) openLink({ text: href, href, host, destination: href });
      }}
      pending={app.pending === view.id} disabled={!!app.pending}
      onAction={(id, fields) => app.invoke(view, id, fields)} />}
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
  return <View style={[s.line, { height: tabHeight, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, paddingLeft: 10 }]}>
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
      const title = viewTitle(tab, bot.group);
      const id = tab.id;
      const selected = panel?.id === id;
      const suffix = !tab.approved ? ' · Review' : '';
      return <MacPressable key={id} accessibilityRole="tab" accessibilityState={{ selected }}
        accessibilityLabel={title + suffix + (tab.unread ? ', unread' : '')}
        focusable={!app.pending} disabled={!!app.pending} onPress={() => choose(tab)}
        onFocus={() => reveal(id)}
        onLayout={e => { positions.current.set(id, e.nativeEvent.layout); if (selected) reveal(id); }}
        highlight={c.surface} style={[s.line, s.tab, selected && { backgroundColor: c.selection }]}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '600', color: selected ? c.primary : c.muted, maxWidth: 190 }}>
          {title + suffix}
        </Text>
        {tab.unread && <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.primary }}/>}
      </MacPressable>;
    })}
  </ScrollView>
  {panel?.approved && <Button label={panel.alerts ? 'Mute notifications' : 'Enable notifications'}
          disabled={!!app.pending} onPress={() => app.alerts(panel, !panel.alerts)}>
          <Glyph name={panel.alerts ? 'bell' : 'bell.slash'} color={c.muted}/>
        </Button>}
  </View>;
}

function Page({ bot, view }: Props & { view: BotView }) {
  const c = useColors();
  const [confirm, setConfirm] = useState(false);
  const app = bot.app!;
  return <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
    <View style={[s.content, { maxWidth: 660, alignSelf: 'center', width: '100%' }]}>
      {!view.approved && <Text style={{ color: c.text }}>Allow {view.botName} to add “{view.title}” to this conversation?</Text>}
      <Surface bot={bot} view={view}/>
      {view.canApprove && <View style={[s.line, { justifyContent: 'flex-end' }]}>
        {confirm && <Button label="Cancel" onPress={() => setConfirm(false)} />}
        <Button label={!view.approved ? 'Allow tab' : confirm ? 'Confirm removal' : 'Remove tab'}
          disabled={!!app.pending} danger={view.approved} onPress={() => {
            if (view.approved && !confirm) return setConfirm(true);
            void app.approve(view, !view.approved).catch(() => {});
          }} />
      </View>}
    </View>
  </ScrollView>;
}

export function BotPanel({ bot, top }: Props & { top: number }) {
  const c = useColors();
  if (!bot.tabs) return null;
  const { panel } = bot;
  return <View style={{ position: 'absolute', left: 0, right: 0, top, bottom: panel ? 0 : undefined,
    backgroundColor: c.background, zIndex: 3 }}>
    <Tabs bot={bot}/>
    {panel && <Page key={panel.id} bot={bot} view={panel}/>}
    {!!bot.app?.error && <Text accessibilityRole="alert" style={{ color: c.error, padding: 8 }}>{bot.app.error}</Text>}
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
