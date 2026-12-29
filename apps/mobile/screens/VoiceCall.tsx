import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { colorsById } from '../appearance';
import type { CallActions, LiveCall } from '../calling';
import { useChat } from '../chatContext';
import { callDuration } from './CallHistory';
import { CallLayer } from './CallMenu';
import { useScreen } from './Screen';
import { type SFSymbol, SymbolView } from './symbols';
import { Avatar, noScrollIndicators } from './ui';

type Props = { calls: CallActions; call: LiveCall };

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={s.elapsed}>{callDuration(now - since)}</Text>;
}

function status(call: LiveCall) {
  const kind = call.kind === 'voice' ? 'voice' : 'video';
  switch (call.phase) {
    case 'incoming': return 'Incoming ' + kind + ' call';
    case 'calling': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'active': return call.kind === 'video' ? 'Video call' : 'Voice call';
  }
}

function Controls({ calls, call }: Props) {
  const { id, kind, phase, muted, minimized } = call;
  const incoming = phase === 'incoming';
  function control(label: string, icon: SFSymbol, onPress: () => void, tone?: 'answer' | 'end' | 'muted') {
    return <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [s.control, !minimized && s.fullControl, pressed && s.pressed]}>
      <View style={[s.circle, minimized && s.small, tone && s[tone]]}>
        <SymbolView name={icon} tintColor={tone === 'muted' ? ink.background : ink.text} size={minimized ? 21 : 25} />
      </View>
      {!minimized && <Text style={s.caption}>{label}</Text>}
    </Pressable>;
  }
  return <View style={[s.buttons, !minimized && s.fullButtons]}>
    {!incoming && control(muted ? 'Unmute' : 'Mute', muted ? 'mic.slash' : 'mic',
      () => calls.mute(id, !muted), muted ? 'muted' : undefined)}
    {control(incoming ? 'Decline' : 'End', 'phone.down.fill', () => calls.end(id), 'end')}
    {incoming && !minimized && <>
      {control(kind === 'video' ? 'Audio only' : 'Answer', 'phone', () => calls.answer(id, 'voice'), 'answer')}
      {kind === 'video' && calls.video === true &&
        control('Video', 'video', () => calls.answer(id, 'video'), 'answer')}
    </>}
  </View>;
}

// A sibling above the navigator reserves real height for the strip. The
// transcript measures its smaller viewport, so covered messages stay unread.
export function CallStrip({ call, calls }: Props) {
  const { contacts } = useChat();
  const { paddingTop, paddingLeft, paddingRight, fold } = useScreen();
  const name = contacts.find(person => person.id === call.peer)?.name ?? 'Unavailable contact';
  return <View style={[s.bar, { paddingTop: paddingTop + 4, paddingLeft: paddingLeft + 12, paddingRight: paddingRight + 8 }]}>
    <Pressable testID="return-to-call" accessibilityRole="button" accessibilityLabel={'Return to call with ' + name}
      accessibilityValue={{ text: status(call) }} onPress={() => calls.minimize(call.id, false)}
      style={({ pressed }) => [s.flex, fold && { maxWidth: fold.start - 20 }, pressed && s.pressed]}>
      <Text style={s.name} numberOfLines={1}>{name}</Text>
      {call.phase === 'active' && call.connectedAt !== undefined ? <Elapsed since={call.connectedAt} /> :
        <Text style={s.note} numberOfLines={1}>{status(call)}</Text>}
    </Pressable>
    <Controls calls={calls} call={call} />
  </View>;
}

export function VoiceCall({ call, calls }: Props) {
  const { contacts, setBusy } = useChat();
  const { paddingTop, paddingLeft, paddingRight, bottom, fold } = useScreen();
  const [details, setDetails] = useState(false);
  const peer = contacts.find(person => person.id === call.peer && !person.deleted);
  const name = peer?.name ?? 'Unavailable contact';
  const minimize = () => calls.minimize(call.id, true);
  // Block automatic updates on this device through ringing, minimization
  // and recovery. Release on teardown without navigating the chat stack.
  useEffect(() => {
    setBusy(true, 'automatic');
    return () => setBusy(false, 'automatic');
  }, [setBusy]);
  if (call.minimized) return null;
  const path = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via ' + name + '’s node' }[call.route];
  return <CallLayer full close={details ? () => setDetails(false) : minimize}>
    <View testID="live-call" style={[s.screen, { paddingTop, paddingLeft, paddingRight, paddingBottom: bottom }]}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={s.content} keyboardShouldPersistTaps="always"
        style={[s.flex, fold && { width: fold.start }]} contentInsetAdjustmentBehavior="never">
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="Minimize call" onPress={minimize}
            style={({ pressed }) => [s.small, s.circle, pressed && s.pressed]}>
            <SymbolView name="chevron.down" tintColor={ink.text} size={20} />
          </Pressable>
          {!!path && <Pressable accessibilityRole="button" accessibilityLabel="Connection details"
            accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)}
            style={({ pressed }) => [s.small, s.circle, pressed && s.pressed]}>
            <SymbolView name="info.circle" tintColor={ink.text} size={22} />
          </Pressable>}
        </View>
        {path && details && <Text style={s.detail}>{path}</Text>}
        <View style={s.identity}>
          {peer && <Avatar person={peer} size={144} />}
          <Text style={s.title} accessibilityRole="header">{name}</Text>
          <Text style={s.status} accessibilityLiveRegion="polite">{status(call)}</Text>
          {call.phase === 'active' && call.connectedAt !== undefined && <Elapsed since={call.connectedAt} />}
        </View>
        <Controls calls={calls} call={call} />
      </ScrollView>
    </View>
  </CallLayer>;
}

const ink = colorsById.ember;
const s = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: ink.background },
  content: { flexGrow: 1, padding: 12 },
  header: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  identity: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 24 },
  title: { fontSize: 29, color: ink.text, fontWeight: '700', textAlign: 'center', marginTop: 10 },
  status: { fontSize: 18, color: ink.muted, textAlign: 'center' },
  elapsed: { fontVariant: ['tabular-nums'], color: ink.text, fontSize: 15 },
  bar: { backgroundColor: ink.panel, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingBottom: 4, gap: 10 },
  name: { color: ink.text, fontSize: 16, fontWeight: '600' },
  note: { color: ink.muted, fontSize: 14 },
  detail: { fontSize: 16, color: ink.text, textAlign: 'center', padding: 12 },
  buttons: { flexDirection: 'row', gap: 8 },
  fullButtons: { flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'center', paddingBottom: 12 },
  control: { alignItems: 'center', justifyContent: 'center', gap: 7 },
  fullControl: { width: 94, maxWidth: '100%' },
  circle: { width: 60, height: 60, borderRadius: 30, backgroundColor: ink.surface, alignItems: 'center', justifyContent: 'center' },
  small: { width: 48, height: 48 },
  muted: { backgroundColor: ink.text },
  end: { backgroundColor: colorsById.cayenne.primary },
  answer: { backgroundColor: colorsById.cayenne.online },
  caption: { color: ink.text, textAlign: 'center', fontSize: 15, fontWeight: '500' },
  pressed: { opacity: 0.6 },
});
