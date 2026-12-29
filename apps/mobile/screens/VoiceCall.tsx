import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colorsById } from '../appearance';
import { audioRouteLabel, type CallActions, type LiveCall } from '../calling';
import { useChat } from '../chatContext';
import { callDuration } from './CallHistory';
import { CallLayer } from './CallMenu';
import { CallRoster } from './CallRoster';
import { CallVideo } from './CallVideo';
import { useScreen } from './Screen';
import { SharedCallScreen } from './SharedCallScreen';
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
  const kind = call.room ? 'group voice' : call.kind;
  switch (call.phase) {
    case 'incoming': return 'Incoming ' + kind + ' call';
    case 'calling': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'active': {
      if (call.room) return call.route === 'direct' ? 'Group voice call · Direct' : 'Group voice call';
      const video = call.visual;
      if (video?.pendingSource === 'screen') return 'Starting screen share…';
      if (video?.local === 'screen') return 'Sharing your screen';
      if (video?.pendingSource === 'camera') return 'Starting camera…';
      if (CallVideo && video?.ready) {
        if (video.remote === 'screen') return 'Viewing shared screen';
        if (video.local === 'camera' || video.remote === 'camera') return 'Video call';
      }
      return call.kind === 'video' && (!CallVideo || !video?.ready) ? 'Video unavailable · Voice call' : 'Voice call';
    }
  }
}

function AudioOutput({ calls, call, compact }: Props & { compact: boolean }) {
  const route = call.audioRoute ?? 'other';
  const label = audioRouteLabel(route);
  const icon = route === 'receiver' ? 'phone' : route === 'wired' || route === 'bluetooth' ? 'headphones' : 'speaker.wave.2.fill';
  return <Pressable accessibilityRole="button" accessibilityLabel="Change audio output" accessibilityValue={{ text: label }}
    onPress={() => calls.chooseAudioRoute?.(call.id)} style={({ pressed }) => [s.output, compact ? s.small : s.outputLabel, pressed && s.pressed]}>
    <SymbolView name={icon} tintColor={ink.text} size={21} />
    {!compact && <Text style={s.outputText} numberOfLines={1}>{label}</Text>}
  </Pressable>;
}

function Controls({ calls, call, compact = false, rail = false }: Props & { compact?: boolean; rail?: boolean }) {
  const { id, kind, phase, muted, minimized, room } = call;
  const visual = room ? undefined : call.visual;
  const small = minimized || compact;
  const incoming = phase === 'incoming';
  const sharing = visual?.local === 'screen' || visual?.pendingSource === 'screen';
  const camera = visual?.local === 'camera' || visual?.pendingSource === 'camera';
  // A reconnect or a revoked capability must never strand a running capture.
  const canStart = !minimized && phase === 'active' && !!CallVideo && visual?.ready &&
    visual.local === 'off' && !visual.pending && !visual.pendingSource;
  function control(label: string, icon: SFSymbol, onPress: () => void, tone?: 'answer' | 'end' | 'muted') {
    return <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [s.control, !small && s.fullControl, pressed && s.pressed]}>
      <View style={[s.circle, small && s.small, tone && s[tone]]}>
        <SymbolView name={icon} tintColor={tone === 'muted' ? ink.background : ink.text} size={small ? 21 : 25} />
      </View>
      {!small && <Text style={s.caption}>{label}</Text>}
    </Pressable>;
  }
  return <View style={[s.buttons, !small && s.fullButtons, rail && s.railButtons]}>
    {!incoming && control(muted ? 'Unmute' : 'Mute', muted ? 'mic.slash' : 'mic',
      () => calls.mute(id, !muted), muted ? 'muted' : undefined)}
    {!incoming && calls.camera && (camera || (canStart && visual.camera)) &&
      control(visual?.pendingSource === 'camera' ? 'Cancel camera' : camera ? 'Turn camera off' : 'Turn camera on', camera ? 'video' : 'video.slash',
        () => calls.camera?.(id, !camera), camera ? 'muted' : undefined)}
    {!incoming && calls.screen && (sharing
      ? <Pressable accessibilityRole="button" accessibilityLabel="Stop sharing" onPress={() => calls.screen?.(id, false)}
          style={({ pressed }) => [s.stop, small && s.stopSmall, pressed && s.pressed]}>
          <Text style={s.stopText}>Stop sharing</Text>
        </Pressable>
      : canStart && visual.screen && visual.remote !== 'screen' &&
        control('Share screen', 'rectangle.on.rectangle', () => calls.screen?.(id, true)))}
    {control(incoming ? 'Decline' : room ? 'Leave' : 'End', 'phone.down.fill', () => calls.end(id), 'end')}
    {incoming && !minimized && <>
      {control(room ? 'Join' : kind === 'video' ? 'Audio only' : 'Answer', 'phone', () => calls.answer(id, 'voice'), 'answer')}
      {!room && kind === 'video' && CallVideo && calls.video === true &&
        control('Video', 'video', () => calls.answer(id, 'video'), 'answer')}
    </>}
  </View>;
}

// A sibling above the navigator reserves real height for the strip. The
// transcript measures its smaller viewport, so covered messages stay unread.
export function CallStrip({ call, calls }: Props) {
  const { contacts } = useChat();
  const { top } = useSafeAreaInsets();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const name = contacts.find(person => person.id === call.peer && !person.deleted)?.name ?? (call.room ? 'Unavailable group' : 'Unavailable contact');
  return <View style={[s.bar, { paddingTop: top + 4, paddingLeft: paddingLeft + 12, paddingRight: paddingRight + 8 }]}>
    <Pressable testID="return-to-call" accessibilityRole="button" accessibilityLabel={'Return to call with ' + name}
      accessibilityValue={{ text: status(call) }} onPress={() => calls.minimize(call.id, false)}
      style={({ pressed }) => [s.returnCall, fold && { maxWidth: fold.start - 20 }, pressed && s.pressed]}>
      <Text style={s.name} numberOfLines={1}>{name}</Text>
      {!call.room && call.phase === 'active' && call.visual?.local === 'camera' ? <Text style={s.note}>Camera on</Text> :
        call.phase === 'active' && call.connectedAt !== undefined ? <Elapsed since={call.connectedAt} /> :
          <Text style={s.note} numberOfLines={1}>{status(call)}</Text>}
    </Pressable>
    <Controls calls={calls} call={call} />
  </View>;
}

function Preview({ calls, call, compact = false }: Props & { compact?: boolean }) {
  if (!CallVideo) return null;
  return <View style={[s.preview, compact && s.compactPreview]}>
    <CallVideo style={StyleSheet.absoluteFill} pointerEvents="none" callId={call.id} local contentFit="cover"
      accessible accessibilityRole="image" accessibilityLabel="Your camera" />
    {calls.flipCamera && !call.visual?.pending && !call.visual?.pendingSource &&
      <Pressable accessibilityRole="button" accessibilityLabel="Flip camera" onPress={() => calls.flipCamera?.(call.id)}
        style={({ pressed }) => [s.circle, s.small, compact && s.flip, pressed && s.pressed]}>
        <SymbolView name="arrow.triangle.2.circlepath.camera" size={compact ? 18 : 22} tintColor={ink.text} />
      </Pressable>}
  </View>;
}

export function VoiceCall({ call, calls }: Props) {
  const { contacts, setBusy } = useChat();
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const [details, setDetails] = useState(false);
  const peer = contacts.find(person => person.id === call.peer && !person.deleted);
  const name = peer?.name ?? (call.room ? 'Unavailable group' : 'Unavailable contact');
  const minimize = () => calls.minimize(call.id, true);
  // Block automatic updates on this device through ringing, minimization
  // and recovery. Release on teardown without navigating the chat stack.
  useEffect(() => {
    setBusy(true, 'automatic');
    return () => setBusy(false, 'automatic');
  }, [setBusy]);
  if (call.minimized) return null;
  const live = !call.room && CallVideo && call.phase === 'active' && call.visual?.ready ? call.visual : null;
  const remote = live?.remote === 'camera';
  const presentation = live?.remote === 'screen';
  const preview = live?.local === 'camera';
  const compact = remote || presentation || preview || height - top - bottom < 460;
  const identity = <>
    <Text style={compact ? s.name : s.title} accessibilityRole="header" numberOfLines={2}>{name}</Text>
    <Text style={compact ? s.note : s.status} accessibilityLiveRegion="polite">{status(call)}</Text>
    {call.phase === 'active' && call.connectedAt !== undefined && <Elapsed since={call.connectedAt} />}
  </>;
  const path = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via ' + name + '’s node' }[call.route];
  const minimizeButton = <Pressable accessibilityRole="button" accessibilityLabel="Minimize call" onPress={minimize}
    style={({ pressed }) => [s.circle, s.small, pressed && s.pressed]}>
    <SymbolView name="chevron.down" tintColor={ink.text} size={20} />
  </Pressable>;
  const infoButton = !!path && <Pressable accessibilityRole="button" accessibilityLabel="Connection details"
    accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)}
    style={({ pressed }) => [s.circle, s.small, pressed && s.pressed]}>
    <SymbolView name="info.circle" tintColor={ink.text} size={22} />
  </Pressable>;
  const pane = [s.flex, fold && { width: fold.start }];
  // In phone landscape the short edge limits the fitted screen. Keep its
  // full height and move controls into the spare space on either side.
  const available = height - top - bottom;
  const paneWidth = fold?.start ?? width - paddingLeft - paddingRight;
  const rail = available >= 280 && available < 500 && paneWidth > height * 1.25;
  // Keep the output picker out of the bottom tray so it never displaces
  // End or Stop sharing on a narrow pane. The device owns the route list.
  const output = call.phase === 'active' && calls.chooseAudioRoute &&
    <AudioOutput calls={calls} call={call} compact={compact || rail || paneWidth < 320} />;
  const stacked = compact && paneWidth < 320 && !!output && !!infoButton;
  const tools = stacked
    ? <View style={s.stacked}>{output}{infoButton}</View>
    : <>{output}{infoButton}</>;
  return <CallLayer full close={details ? () => setDetails(false) : minimize}>
    <View testID="live-call" style={[s.screen, { paddingTop: top, paddingLeft, paddingRight, paddingBottom: bottom }]}>
      {remote && CallVideo && <CallVideo style={fold
        ? { position: 'absolute', top: 0, bottom: 0, left: paddingLeft, width: fold.start } : StyleSheet.absoluteFill}
        pointerEvents="none" callId={call.id} local={false} contentFit="cover" />}
      {call.room ? <View style={[pane, s.room, rail && s.landscape]}>
        <View style={[s.roomHeader, rail && s.roomRail]}>
          {minimizeButton}
          {output}
        </View>
        <ScrollView {...noScrollIndicators} style={s.flex} contentContainerStyle={s.identity}
          keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
          {identity}
          <CallRoster group={peer} call={call} />
        </ScrollView>
        <View style={rail && s.roomActions}>
          <Controls calls={calls} call={call} />
        </View>
      </View> : presentation ? <View style={[pane, rail && s.landscape]}>
        <View style={[s.sharingHeader, rail && s.sharingRail]}>
          {minimizeButton}
          <View style={[s.flex, rail && s.railInfo]}>
            {!rail && <Text style={s.name} accessibilityRole="header" numberOfLines={1}>{name}</Text>}
            {(!rail || details) && <Text style={[s.note, rail && s.railNote]} numberOfLines={rail ? 4 : 1}>
              {details && path ? path : status(call)}
            </Text>}
          </View>
          {preview && !fold && <Preview calls={calls} call={call} compact />}
          {tools}
        </View>
        <SharedCallScreen key={call.id} id={call.id} name={name} visual={live} rail={rail}>
          <Controls calls={calls} call={call} compact rail={rail} />
        </SharedCallScreen>
      </View> : <ScrollView {...noScrollIndicators} contentContainerStyle={s.content} keyboardShouldPersistTaps="always"
        style={pane} contentInsetAdjustmentBehavior="never">
        <View style={s.header}>
          {minimizeButton}
          {compact && <View style={s.badge}>{identity}</View>}
          {tools}
        </View>
        {path && details && <Text style={s.detail}>{path}</Text>}
        <View style={[s.stage, stacked && remote && s.tightStage, preview && !fold && !remote && width > height && s.sideBySide]}>
          {preview && !fold && <Preview calls={calls} call={call} />}
          {!remote && <View style={s.identity}>
            {peer && <Avatar person={peer} size={compact ? 88 : 144} />}
            {!compact && identity}
          </View>}
        </View>
        {call.phase === 'incoming' && !call.room && calls.connectionNotice &&
          <Text style={s.detail}>{calls.connectionNotice}</Text>}
        <View style={remote && s.tray}><Controls calls={calls} call={call} /></View>
      </ScrollView>}
      {preview && fold && <View style={[s.secondPane, { left: paddingLeft + fold.start + fold.gap, top, right: paddingRight }]}>
        <Preview calls={calls} call={call} />
      </View>}
    </View>
  </CallLayer>;
}

const ink = colorsById.ember;
const s = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: ink.background },
  content: { flexGrow: 1, padding: 12 },
  room: { paddingHorizontal: 12, paddingTop: 8, gap: 8 },
  roomHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  roomRail: { flexDirection: 'column', justifyContent: 'flex-start' },
  stacked: { gap: 8 },
  roomActions: { width: 94, justifyContent: 'center' },
  output: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    borderRadius: 24, backgroundColor: ink.surface },
  outputLabel: { flexShrink: 1, gap: 8, paddingHorizontal: 14 },
  outputText: { flexShrink: 1, fontSize: 15, fontWeight: '500', color: ink.text },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  badge: { flexShrink: 1, alignItems: 'center', paddingVertical: 6, paddingHorizontal: 14, borderRadius: 20, backgroundColor: ink.panel + 'EB' },
  stage: { flexGrow: 1, paddingVertical: 12, gap: 12 },
  tightStage: { paddingVertical: 4 },
  sideBySide: { flexDirection: 'row-reverse' },
  sharingHeader: { flexDirection: 'row', alignItems: 'center', padding: 6, gap: 8 },
  landscape: { flexDirection: 'row' },
  sharingRail: { flexDirection: 'column', width: 60 },
  railInfo: { justifyContent: 'center', alignSelf: 'stretch' },
  railNote: { fontSize: 13, textAlign: 'center' },
  preview: { width: 102, height: 136, alignSelf: 'flex-end', justifyContent: 'flex-end', alignItems: 'center',
    borderRadius: 20, overflow: 'hidden', padding: 4, backgroundColor: ink.surface },
  compactPreview: { alignSelf: 'center', width: 48, height: 48, borderRadius: 12, padding: 0 },
  flip: { backgroundColor: ink.background + '66' },
  secondPane: { position: 'absolute', padding: 12 },
  tray: { alignSelf: 'center', width: '100%', maxWidth: 416, paddingTop: 12, paddingHorizontal: 8,
    backgroundColor: ink.panel + 'EB', borderRadius: 28 },
  identity: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 12 },
  title: { fontSize: 29, color: ink.text, fontWeight: '700', textAlign: 'center', marginTop: 10 },
  status: { fontSize: 18, color: ink.muted, textAlign: 'center' },
  elapsed: { fontVariant: ['tabular-nums'], color: ink.text, fontSize: 15 },
  bar: { backgroundColor: ink.panel, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingBottom: 4, gap: 10 },
  returnCall: { flex: 1, minHeight: 48, justifyContent: 'center' },
  name: { color: ink.text, fontSize: 16, fontWeight: '600' },
  note: { color: ink.muted, fontSize: 14 },
  detail: { fontSize: 16, color: ink.text, textAlign: 'center', padding: 12, backgroundColor: ink.panel, borderRadius: 18, marginTop: 8 },
  buttons: { flexDirection: 'row', gap: 8 },
  railButtons: { flexDirection: 'column', alignItems: 'center' },
  fullButtons: { flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'center', paddingBottom: 12 },
  control: { alignItems: 'center', justifyContent: 'center', gap: 7 },
  fullControl: { flexBasis: 48, flexGrow: 1, maxWidth: 94 },
  circle: { width: 60, maxWidth: '100%', aspectRatio: 1, borderRadius: 30, backgroundColor: ink.surface, alignItems: 'center', justifyContent: 'center' },
  small: { width: 48, height: 48 },
  stop: { width: 100, minHeight: 56, borderRadius: 20, padding: 6, justifyContent: 'center', backgroundColor: ink.primary },
  stopSmall: { width: 84, minHeight: 48, borderRadius: 16 },
  stopText: { fontSize: 15, fontWeight: '600', color: ink.onPrimary, textAlign: 'center' },
  muted: { backgroundColor: ink.text },
  end: { backgroundColor: colorsById.cayenne.primary },
  answer: { backgroundColor: colorsById.cayenne.online },
  caption: { color: ink.text, textAlign: 'center', fontSize: 15, fontWeight: '500' },
  pressed: { opacity: 0.6 },
});
