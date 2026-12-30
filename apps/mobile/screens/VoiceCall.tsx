import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colorsById } from '../appearance';
import { audioRouteLabel, type CallActions, type LiveCall } from '../calling';
import { callDuration } from '../callTimeline';
import { useChat } from '../chatContext';
import { CallLayer } from './CallMenu';
import { CallRoster } from './CallRoster';
import { CallVideo } from './CallVideo';
import { useScreen } from './Screen';
import { SharedCallScreen } from './SharedCallScreen';
import { type SFSymbol, SymbolView } from './symbols';
import { Avatar, ButtonFace, ControlSurface, noScrollIndicators, useLiquidGlass } from './ui';

type Props = { calls: CallActions; call: LiveCall };

function CallingPulse() {
  const reduced = useReducedMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    progress.set(withRepeat(withTiming(1, { duration: 1650, easing: Easing.out(Easing.quad) }), -1));
    return () => cancelAnimation(progress);
  }, [progress, reduced]);
  const style = useAnimatedStyle(() => {
    const t = progress.get();
    return { opacity: 0.36 * (1 - t), transform: [{ scale: 1 + 0.18 * t }] };
  });
  return reduced ? null : <Animated.View pointerEvents="none" aria-hidden style={[s.pulse, style]} />;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <Text style={s.elapsed} numberOfLines={1} maxFontSizeMultiplier={1.5}>{callDuration(now - since)}</Text>;
}

function status(call: LiveCall) {
  const kind = call.room ? 'group voice' : call.kind;
  switch (call.phase) {
    case 'incoming': return 'Incoming ' + kind + ' call';
    case 'calling': return 'Calling…';
    case 'ringing': return 'Ringing…';
    case 'connecting': return 'Connecting…';
    case 'reconnecting': return 'Reconnecting…';
    case 'failed': return call.failure || 'Call failed';
    case 'active': {
      if (call.room) return call.route === 'direct' ? 'Group voice call · Direct' : 'Group voice call';
      const video = call.visual;
      if (video?.screenCountdown) return `Screen picker in ${video.screenCountdown}…`;
      if (video?.pendingSource === 'screen') return 'Starting screen share…';
      if (video?.pendingSource === 'camera') return 'Starting camera…';
      if (video?.local === 'screen') return 'Sharing your screen';
      if (CallVideo && video?.ready) {
        if (video.remote === 'screen') return 'Viewing shared screen';
        if (video.local === 'camera' || video.remote === 'camera') return 'Video call';
      }
      return call.kind === 'video' && (!CallVideo || !video?.ready) ? 'Video unavailable · Voice call' : 'Voice call';
    }
  }
}

function AudioOutput({ calls, call, compact }: Props & { compact: boolean }) {
  const glass = useLiquidGlass();
  const route = call.audioRoute ?? 'other';
  const label = audioRouteLabel(route);
  const icon = route === 'receiver' ? 'phone' : route === 'wired' || route === 'bluetooth' ? 'headphones' : 'speaker.wave.2.fill';
  return <Pressable accessibilityRole="button" accessibilityLabel="Change audio output" accessibilityValue={{ text: label }}
    onPress={() => calls.chooseAudioRoute?.(call.id)} style={({ pressed }) => [!compact && s.shrink, !glass && pressed && s.pressed]}>
    <ButtonFace style={[s.output, compact ? s.small : s.outputLabel]} radius={24} dark fallback={ink.surface}>
      <SymbolView name={icon} tintColor={ink.text} size={21} />
      {!compact && <Text style={s.outputText} numberOfLines={1}>{label}</Text>}
    </ButtonFace>
  </Pressable>;
}

function Controls({ calls, call, compact = false, rail = false, dockWidth }: Props & {
  compact?: boolean; rail?: boolean; dockWidth?: number;
}) {
  const glass = useLiquidGlass();
  const { id, kind, phase, muted, minimized, room } = call;
  const visual = room ? undefined : call.visual;
  const small = minimized || compact;
  // In a 240dp pane the dock has 216dp left: three 48dp targets, a 60dp
  // Stop action and three 4dp gaps. Keep the full label for screen readers.
  const tight = dockWidth !== undefined && dockWidth < 284;
  const incoming = phase === 'incoming';
  const cancelling = visual?.pendingSource === 'screen' && visual.local !== 'screen';
  const stopLabel = cancelling ? 'Cancel sharing' : 'Stop sharing';
  const source = visual?.pendingSource ?? visual?.local;
  const sharing = source === 'screen';
  const camera = source === 'camera';
  const startingCamera = visual?.pendingSource === 'camera';
  // A reconnect or a revoked capability must never strand a running capture.
  const canStart = !minimized && phase === 'active' && !!CallVideo && visual?.ready &&
    !visual.pending && !visual.pendingSource;
  function control(label: string, icon: SFSymbol, onPress: () => void, tone?: 'answer' | 'end' | 'muted', caption = label) {
    const tint = tone && tones[tone];
    const slot = dockWidth !== undefined && tone === 'end' ? s.endSlot : s.fullControl;
    return <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress}
      style={({ pressed }) => [s.control, !small && slot, !glass && pressed && s.pressed]}>
      <ButtonFace style={[s.circle, small && s.small]} radius={small ? 24 : 30} dark tint={tint} fallback={tint ?? ink.surface}>
        <SymbolView name={icon} tintColor={tone === 'muted' ? ink.background : ink.text} size={small ? 21 : 25} />
      </ButtonFace>
      {!small && <Text style={s.caption} maxFontSizeMultiplier={1.5} numberOfLines={incoming ? 2 : 1}
        adjustsFontSizeToFit>{caption}</Text>}
    </Pressable>;
  }
  return <View style={[s.buttons, !small && s.fullButtons, rail && s.railButtons,
    dockWidth !== undefined && s.dockButtons, dockWidth !== undefined && small && s.compactDock, tight && s.tightButtons]}>
    {!incoming && control(muted ? 'Unmute' : 'Mute', muted ? 'mic.slash' : 'mic',
      () => calls.mute(id, !muted), muted ? 'muted' : undefined)}
    {!incoming && calls.camera && (camera || (canStart && calls.video && visual.camera)) &&
      control(startingCamera ? 'Cancel camera' : camera ? 'Turn camera off' : sharing ? 'Switch to camera' : 'Turn camera on',
        startingCamera ? 'xmark' : camera || sharing ? 'video' : 'video.slash',
        () => calls.camera?.(id, !camera), camera ? 'muted' : undefined,
        startingCamera ? 'Cancel' : 'Camera')}
    {!incoming && calls.screen && (sharing
      ? <Pressable accessibilityRole="button" accessibilityLabel={stopLabel} onPress={() => calls.screen?.(id, false)}
          style={({ pressed }) => !glass && pressed && s.pressed}>
          <ButtonFace style={[s.stop, dockWidth !== undefined && dockWidth < 336 && s.narrowStop,
            small && s.stopSmall, tight && s.tightStop]} radius={small ? 16 : 20} dark tint={ink.primary} fallback={ink.primary}>
            <Text style={s.stopText} maxFontSizeMultiplier={1.3} numberOfLines={tight ? 1 : 2} adjustsFontSizeToFit>
              {tight ? (cancelling ? 'Cancel' : 'Stop') : stopLabel}
            </Text>
          </ButtonFace>
        </Pressable>
      : canStart && visual.screen && visual.remote !== 'screen' &&
        control(camera ? 'Switch to screen sharing' : 'Share screen', 'rectangle.on.rectangle',
          () => calls.screen?.(id, true), undefined, 'Share'))}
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
  const { width, fontScale } = useWindowDimensions();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const name = contacts.find(person => person.id === call.peer && !person.deleted)?.name ?? (call.room ? 'Unavailable group' : 'Unavailable contact');
  const capture = !call.room && call.visual;
  const sharing = capture && (capture.pendingSource ?? capture.local) === 'screen';
  // The sharing row needs two 48pt buttons, the 84pt Stop/Cancel action,
  // 46pt in gaps and padding, and room for two lines of status.
  const stacked = !fold && width - paddingLeft - paddingRight < (sharing ? 226 + 80 * fontScale : 300);
  const label = capture && call.phase === 'active' && !capture.pendingSource && capture.local === 'camera' ? 'Camera on' : status(call);
  const insets = { paddingTop: top + 4, paddingLeft: paddingLeft + 12, paddingRight: paddingRight + 8 };
  const pane = fold && { maxWidth: fold.start - 20 };
  if (call.phase === 'failed') return <View testID="failed-call-strip" style={[s.bar, insets]}>
    <View accessible accessibilityLiveRegion="polite" style={[s.returnCall, pane]}>
      <Text style={s.name} numberOfLines={1}>{name}</Text>
      <Text style={s.note} numberOfLines={2}>{label}</Text>
    </View>
    <Pressable accessibilityRole="button" onPress={() => calls.end(call.id)}
      style={({ pressed }) => [s.dismiss, pressed && s.pressed]}>
      <Text style={s.caption} maxFontSizeMultiplier={1.5}>Close</Text>
    </Pressable>
  </View>;
  return <View style={[s.bar, stacked && s.stacked, insets]}>
    <Pressable testID="return-to-call" accessibilityRole="button" accessibilityLabel={'Return to call with ' + name}
      accessibilityValue={{ text: label }} onPress={() => calls.minimize(call.id, false)}
      style={({ pressed }) => [stacked ? s.returnStacked : s.returnCall, pane, pressed && s.pressed]}>
      <Text style={s.name} numberOfLines={1}>{name}</Text>
      {call.phase === 'active' && call.connectedAt !== undefined && (!capture || (!capture.pendingSource && capture.local === 'off'))
        ? <Elapsed since={call.connectedAt} /> : <Text style={s.note} numberOfLines={2}>{label}</Text>}
    </Pressable>
    <Controls calls={calls} call={call} />
  </View>;
}

function Preview({ calls, call, compact = false, paired = false }: Props & { compact?: boolean; paired?: boolean }) {
  const glass = useLiquidGlass();
  if (!CallVideo) return null;
  return <View style={[s.preview, paired && s.pairedPreview, compact && s.compactPreview]}>
    <CallVideo style={StyleSheet.absoluteFill} pointerEvents="none" callId={call.id} local contentFit="cover"
      accessible accessibilityRole="image" accessibilityLabel="Your camera" />
    {calls.video && call.visual?.camera && calls.flipCamera && !call.visual.pending && !call.visual.pendingSource &&
      <Pressable accessibilityRole="button" accessibilityLabel="Flip camera" onPress={() => calls.flipCamera?.(call.id)}
        style={({ pressed }) => [compact && s.flipTarget, (compact || !glass) && pressed && s.pressed]}>
        {compact ? <View style={s.flipBadge}>
          <SymbolView name="arrow.triangle.2.circlepath.camera" size={15} tintColor={ink.text} />
        </View> : <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
          <SymbolView name="arrow.triangle.2.circlepath.camera" size={22} tintColor={ink.text} />
        </ButtonFace>}
      </Pressable>}
  </View>;
}

export function VoiceCall({ call, calls }: Props) {
  const glass = useLiquidGlass();
  const { contacts, setBusy } = useChat();
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const [details, setDetails] = useState(false);
  const reported = useRef<string | undefined>(undefined);
  const fitScreen = useRef<(() => boolean) | null>(null);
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
  const pane = [s.flex, fold && { width: fold.start }];
  const insets = { paddingTop: top, paddingLeft, paddingRight, paddingBottom: bottom };
  if (call.phase === 'failed') {
    const close = () => calls.end(call.id);
    return <CallLayer full close={close}>
      <View testID="failed-call" style={[s.screen, insets]}>
        <View style={[pane, s.content]}>
          <ScrollView {...noScrollIndicators} style={s.flex} contentContainerStyle={s.identity}
            keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never">
            {peer && <Avatar person={peer} size={88} />}
            <Text style={s.title} accessibilityRole="header" numberOfLines={2}>{name}</Text>
            <Text style={s.status} accessibilityLiveRegion="polite">{status(call)}</Text>
          </ScrollView>
          <Pressable accessibilityRole="button" onPress={close}
            style={({ pressed }) => [s.close, !glass && pressed && s.pressed]}>
            <ButtonFace style={s.closeFace} radius={24} dark fallback={ink.surface}>
              <Text style={s.caption}>Close</Text>
            </ButtonFace>
          </Pressable>
        </View>
      </View>
    </CallLayer>;
  }
  const live = !call.room && CallVideo && call.phase === 'active' && call.visual?.ready ? call.visual : null;
  const remote = live?.remote === 'camera';
  const presentation = live?.remote === 'screen';
  const preview = live?.local === 'camera';
  const available = height - top - bottom;
  const short = available < 460;
  const shortPreview = short && preview && !fold && width - paddingLeft - paddingRight >= 390;
  const paired = preview && !remote && !fold && !shortPreview;
  const paneWidth = fold?.start ?? width - paddingLeft - paddingRight;
  const dock = call.phase !== 'incoming' && !call.room;
  const smallButtons = dock && (short || paneWidth < 320);
  const compact = remote || presentation || preview || short;
  const identity = <>
    <Text style={compact ? [s.name, s.center] : s.title} accessibilityRole="header"
      maxFontSizeMultiplier={compact ? 1.6 : undefined} numberOfLines={short ? 1 : 2}>{name}</Text>
    <Text style={compact ? [s.note, s.center] : s.status} maxFontSizeMultiplier={compact ? 1.6 : undefined}
      numberOfLines={compact ? (short ? 2 : 3) : undefined}
      accessibilityLiveRegion="polite">{status(call)}</Text>
    {call.phase === 'active' && call.connectedAt !== undefined && <Elapsed since={call.connectedAt} />}
  </>;
  const path = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via ' + name + '’s node' }[call.route];
  const minimizeButton = <Pressable accessibilityRole="button" accessibilityLabel="Minimize call" onPress={minimize}
    style={({ pressed }) => !glass && pressed && s.pressed}>
    <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
      <SymbolView name="chevron.down" tintColor={ink.text} size={20} />
    </ButtonFace>
  </Pressable>;
  const infoButton = !!path && <Pressable accessibilityRole="button" accessibilityLabel="Connection details"
    accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)}
    style={({ pressed }) => !glass && pressed && s.pressed}>
    <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
      <SymbolView name="info.circle" tintColor={ink.text} size={22} />
    </ButtonFace>
  </Pressable>;
  // In phone landscape the short edge limits the fitted screen. Keep its
  // full height and move controls into the spare space on either side.
  const rail = available >= 280 && available < 500 && paneWidth > height * 1.25;
  // Keep the output picker out of the bottom tray so it never displaces
  // End or Stop sharing on a narrow pane. The device owns the route list.
  const output = call.phase === 'active' && calls.chooseAudioRoute &&
    <AudioOutput calls={calls} call={call} compact={compact || rail || paneWidth < 320} />;
  const stacked = compact && paneWidth < (presentation && preview && !fold ? 390 : 320) && !!output && !!infoButton;
  const tools = stacked
    ? <View style={s.stacked}>{output}{infoButton}</View>
    : <>{output}{infoButton}</>;
  function back() {
    if (details) setDetails(false);
    else if (!fitScreen.current?.()) minimize();
  }
  const present = calls.presented;
  const onPresented = call.phase === 'incoming' && !call.room && peer && present ? () => {
    if (reported.current === call.id) return;
    reported.current = call.id;
    present(call.id);
  } : undefined;
  return <CallLayer full close={back} onPresented={onPresented}>
    <View testID="live-call" style={[s.screen, insets]}>
      {remote && CallVideo && <CallVideo accessible accessibilityRole="image" accessibilityLabel={name + '’s camera'} style={fold
        ? { position: 'absolute', top: 0, bottom: 0, left: paddingLeft, width: fold.start } : StyleSheet.absoluteFill}
        pointerEvents="none" callId={call.id} local={false} contentFit="cover" />}
      {remote && top > 0 && <View pointerEvents="none" style={[s.statusBackdrop, { height: top }]} />}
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
            {(!rail || details) && <Text style={[s.note, rail && s.railNote]} numberOfLines={rail ? 4 : 2}>
              {details && path ? path : status(call)}
            </Text>}
          </View>
          {preview && !fold && <Preview calls={calls} call={call} compact />}
          {tools}
        </View>
        <SharedCallScreen key={call.id} id={call.id} name={name} visual={live} rail={rail} fitScreen={fitScreen}>
          <Controls calls={calls} call={call} compact rail={rail} />
        </SharedCallScreen>
      </View> : <View style={[pane, s.content]}>
        {/* Keep End and capture cancellation outside the scrolling stage. */}
        <View style={s.header}>
          {minimizeButton}
          {compact && <View style={s.badge}>
            <ControlSurface radius={20} dark fallback={Platform.OS === 'ios' ? ink.panel : ink.panel + 'EB'} />
            {identity}
          </View>}
          {shortPreview && <Preview calls={calls} call={call} compact />}
          {tools}
        </View>
        <ScrollView {...noScrollIndicators} style={s.flex} keyboardShouldPersistTaps="always"
          contentContainerStyle={s.stageContent} contentInsetAdjustmentBehavior="never">
          {path && details && <Text style={s.detail}>{path}</Text>}
          <View style={[s.stage, paired && s.pairedStage]}>
            {preview && !fold && !shortPreview && <Preview calls={calls} call={call} paired={paired && !short} />}
            {!remote && <View style={[s.identity, paired && s.pairedIdentity]}>
              {peer && <View>
                {(call.phase === 'calling' || call.phase === 'ringing') && <CallingPulse />}
                <Avatar person={peer} size={compact ? 88 : 144} />
              </View>}
              {!compact && identity}
            </View>}
          </View>
        </ScrollView>
        <View style={[dock && s.dock, dock && paneWidth < 284 && s.tightDock, smallButtons && s.controls, remote && s.tray]}>
          <Controls calls={calls} call={call} compact={smallButtons} dockWidth={dock ? paneWidth : undefined} />
        </View>
      </View>}
      {preview && fold && <View style={[s.secondPane, { left: paddingLeft + fold.start + fold.gap, top, right: paddingRight }]}>
        <Preview calls={calls} call={call} />
      </View>}
    </View>
  </CallLayer>;
}

const ink = colorsById.ember;
const tones = { muted: ink.text, end: colorsById.cayenne.primary, answer: colorsById.cayenne.online };
const s = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: ink.background },
  statusBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: ink.background + '99' },
  center: { textAlign: 'center' },
  pulse: { ...StyleSheet.absoluteFill, borderRadius: 72, backgroundColor: ink.primary },
  content: { paddingHorizontal: 12, paddingTop: 12 },
  close: { alignSelf: 'center', marginVertical: 12 },
  closeFace: { minWidth: 140, minHeight: 48, padding: 12, justifyContent: 'center', alignItems: 'center' },
  dismiss: { minHeight: 48, paddingHorizontal: 12, justifyContent: 'center' },
  stageContent: { flexGrow: 1 },
  controls: { alignItems: 'center', paddingBottom: 12 },
  room: { paddingHorizontal: 12, paddingTop: 8, gap: 8 },
  roomHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  roomRail: { flexDirection: 'column', justifyContent: 'flex-start' },
  roomActions: { width: 94, justifyContent: 'center' },
  output: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  outputLabel: { flexShrink: 1, gap: 8, paddingHorizontal: 14 },
  outputText: { flexShrink: 1, fontSize: 15, fontWeight: '500', color: ink.text },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  badge: { flexShrink: 1, alignItems: 'center', paddingVertical: 6, paddingHorizontal: 10, borderRadius: 20 },
  stage: { flexGrow: 1, paddingVertical: 12, gap: 12 },
  pairedStage: { flexDirection: 'row-reverse', justifyContent: 'center', alignItems: 'center' },
  pairedIdentity: { flexGrow: 0 },
  sharingHeader: { flexDirection: 'row', alignItems: 'center', padding: 6, gap: 8 },
  landscape: { flexDirection: 'row' },
  sharingRail: { flexDirection: 'column', width: 60 },
  railInfo: { justifyContent: 'center', alignSelf: 'stretch' },
  railNote: { fontSize: 13, textAlign: 'center' },
  preview: { width: 102, height: 136, alignSelf: 'flex-end', justifyContent: 'flex-end', alignItems: 'center',
    borderRadius: 20, overflow: 'hidden', padding: 4, backgroundColor: ink.surface },
  compactPreview: { alignSelf: 'center', width: 48, height: 48, borderRadius: 12, padding: 0 },
  pairedPreview: { alignSelf: 'center', width: 144, height: 192 },
  flipTarget: { width: 48, height: 48, justifyContent: 'flex-end', alignItems: 'flex-end' },
  flipBadge: { width: 23, height: 23, borderRadius: 12, backgroundColor: ink.background + 'CC', alignItems: 'center', justifyContent: 'center' },
  secondPane: { position: 'absolute', padding: 12 },
  dock: { alignSelf: 'center', width: '100%', maxWidth: 416, paddingHorizontal: 4 },
  tightDock: { paddingHorizontal: 0 },
  tray: { paddingTop: 12, backgroundColor: Platform.OS === 'ios' ? ink.panel : ink.panel + 'EB', borderRadius: 28 },
  identity: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 12 },
  title: { fontSize: 29, color: ink.text, fontWeight: '700', textAlign: 'center', marginTop: 10 },
  status: { fontSize: 18, color: ink.muted, textAlign: 'center' },
  elapsed: { fontVariant: ['tabular-nums'], color: ink.text, fontSize: 15 },
  bar: { backgroundColor: ink.panel, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingBottom: 4, gap: 10 },
  stacked: { flexDirection: 'column', gap: 4 },
  returnStacked: { maxWidth: '100%', minHeight: 48, justifyContent: 'center', alignItems: 'center' },
  returnCall: { flex: 1, minHeight: 48, justifyContent: 'center' },
  name: { color: ink.text, fontSize: 16, fontWeight: '600' },
  note: { color: ink.muted, fontSize: 14 },
  detail: { fontSize: 16, color: ink.text, textAlign: 'center', padding: 12, backgroundColor: ink.panel, borderRadius: 18, marginTop: 8 },
  buttons: { flexDirection: 'row', gap: 8 },
  railButtons: { flexDirection: 'column', alignItems: 'center' },
  fullButtons: { width: '100%', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'center', paddingBottom: 12 },
  dockButtons: { width: '100%', flexWrap: 'nowrap', justifyContent: 'space-between' },
  compactDock: { alignItems: 'flex-end' },
  tightButtons: { gap: 4 },
  endSlot: { width: 60 },
  control: { alignItems: 'center', justifyContent: 'center', gap: 7 },
  fullControl: { flexBasis: 48, flexGrow: 1, maxWidth: 94 },
  circle: { width: 60, maxWidth: '100%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  small: { width: 48, height: 48 },
  stop: { width: 100, minHeight: 56, padding: 6, justifyContent: 'center' },
  stopSmall: { width: 84, minHeight: 48 },
  narrowStop: { width: 84 },
  tightStop: { width: 60 },
  stopText: { fontSize: 15, fontWeight: '600', color: ink.onPrimary, textAlign: 'center' },
  caption: { color: ink.text, textAlign: 'center', fontSize: 15, fontWeight: '500' },
  pressed: { opacity: 0.6 },
});
