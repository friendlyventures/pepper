import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { avatarUri } from '../avatarUri';
import { colorsById } from '../appearance';
import { audioRouteLabel, localCapture, videoSetup, waitingForPicture, type CallActions, type LiveCall } from '../calling';
import { callDuration } from '../callTimeline';
import { useChat } from '../chatContext';
import { CallLayer } from './CallMenu';
import { CallRoster } from './CallRoster';
import { cameraFit, type Corner } from '../callPreview';
import { CameraPreview, HeaderPreview } from './CameraPreview';
import { CallVideo } from './CallVideo';
import { useScreen } from './Screen';
import { SharedCallScreen } from './SharedCallScreen';
import { type SFSymbol, SymbolView } from './symbols';
import { Avatar, ButtonFace, noScrollIndicators, useLiquidGlass } from './ui';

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
      if (call.room) return 'Group voice call';
      const video = call.visual;
      if (video?.pendingSource === 'screen') return 'Starting screen share…';
      if (video?.pendingSource === 'camera') return 'Starting camera…';
      if (video?.cameraFailed && video.local === 'off') return 'Camera unavailable';
      if (video?.local === 'screen') return 'Sharing your screen';
      if (CallVideo && video?.ready) {
        const waiting = waitingForPicture(video);
        if (waiting && video.remote === 'camera') return waiting;
        if (video.remote === 'screen') return waiting ? 'Screen share' : 'Viewing shared screen';
        if (video.local === 'camera' || video.remote === 'camera') return 'Video call';
      }
      return call.kind === 'video' && (!CallVideo || !video?.ready) ? 'Video unavailable · Voice call' : 'Voice call';
    }
  }
}

// Keep native video and preview geometry stable while the chrome fades.
// Only unobstructed, connected video gets this timer. Assistive technology
// and active capture warnings keep the controls available indefinitely.
function useVideoControls(enabled: boolean) {
  const { vertical } = useScreen();
  const [reader, setReader] = useState(true);
  const [hidden, setHidden] = useState(false);
  const [touching, setTouching] = useState(false);
  const [focused, setFocused] = useState(false);
  const { top, bottom } = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const alpha = useSharedValue(1);
  const hideable = enabled && !reader && !focused;
  const visible = !hideable || !hidden;
  useEffect(() => {
    let current = true;
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', value => {
      current = false;
      setReader(value);
    });
    void AccessibilityInfo.isScreenReaderEnabled().then(value => { if (current) setReader(value); });
    return () => { current = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!hideable || reduced || hidden || touching) return;
    const timer = setTimeout(() => setHidden(true), 5000);
    return () => clearTimeout(timer);
  }, [hideable, reduced, hidden, touching]);
  useEffect(() => {
    const to = visible ? 1 : 0;
    alpha.set(reduced ? to : withTiming(to, { duration: visible ? 180 : 240 }));
  }, [alpha, reduced, visible]);
  // Duo's system clock sits beside the picture, below the top safe area.
  const fade = useAnimatedStyle(() => ({ opacity: vertical ? 1 : alpha.get() }));
  // Moving the glass intact avoids UIKit abruptly dropping its backdrop
  // if the opacity of a UIVisualEffectView ancestor falls below 1.
  const header = useAnimatedStyle(() => ({ transform: [{ translateY: (alpha.get() - 1) * (top + 172) }] }));
  const dock = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - alpha.get()) * (bottom + 98) }] }));
  if (!hideable && hidden) setHidden(false);
  return {
    hideable, visible, fade, header, dock,
    toggle: () => setHidden(value => !value),
    events: {
      onFocusCapture: () => setFocused(true),
      onBlurCapture: () => setFocused(false),
      onTouchStart: () => setTouching(true),
      onTouchEnd: () => setTouching(false),
      onTouchCancel: () => setTouching(false),
    },
  };
}

function AudioOutput({ calls, call, compact }: Props & { compact: boolean }) {
  const glass = useLiquidGlass();
  const route = call.audioRoute ?? 'other';
  const external = route === 'wired' || route === 'bluetooth';
  const label = external ? audioRouteLabel(route) : 'Speaker';
  const selected = route === 'speaker';
  const icon = external ? 'headphones' : 'speaker.wave.2.fill';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityValue={{ text: audioRouteLabel(route) }}
    accessibilityState={{ selected }} testID="call-output"
    onPress={() => calls.chooseAudioRoute?.(call.id)} style={({ pressed }) => [!compact && s.shrink, !glass && pressed && s.pressed]}>
    <ButtonFace style={[s.output, compact ? s.small : s.outputLabel]} radius={24} dark tint={selected ? tones.muted : undefined} fallback={selected ? tones.muted : ink.surface}>
      <SymbolView name={icon} tintColor={selected ? ink.background : ink.text} size={21} />
      {!compact && <Text style={[s.outputText, selected && s.outputSelected]} numberOfLines={1}>{label}</Text>}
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
  const speakerSlot = dockWidth !== undefined && dockWidth >= 320;
  const narrow = speakerSlot && dockWidth < 380;
  const accessory = call.audioRoute === 'wired' || call.audioRoute === 'bluetooth';
  const incoming = phase === 'incoming';
  const cancelling = visual?.pendingSource === 'screen' && visual.local !== 'screen';
  const stopLabel = cancelling ? 'Cancel sharing' : 'Stop sharing';
  const { sharing, cameraOn: camera, cameraLabel, shareLabel } = localCapture(visual);
  const retry = visual?.cameraFailed && !camera && !visual.pendingSource;
  const setup = !!CallVideo && videoSetup(call);
  const startingCamera = visual?.pendingSource === 'camera';
  // A reconnect or a revoked capability must never strand a running capture.
  const canStart = !minimized && phase === 'active' && !!CallVideo && visual?.ready &&
    !visual.pending && !visual.pendingSource;
  const little = small || narrow;
  function control(label: string, icon: SFSymbol, onPress: (() => void) | undefined, tone?: 'answer' | 'end' | 'muted', output = false) {
    const tint = tone && tones[tone];
    const size = little ? 48 : incoming ? 64 : 56;
    return <Pressable accessibilityLabel={label} accessibilityRole="button" disabled={!onPress}
      testID={output ? 'call-output' : undefined} accessibilityValue={output ? { text: audioRouteLabel(call.audioRoute) } : undefined}
      accessibilityState={output ? { selected: call.audioRoute === 'speaker' } : undefined} onPress={onPress}
      style={({ pressed }) => [s.control, !onPress && s.disabled, !small && dockWidth === undefined && s.fullControl, !glass && pressed && s.pressed]}>
      <ButtonFace style={[s.circle, { width: size, height: size }]} radius={size / 2} disabled={!onPress} dark tint={tint} fallback={tint ?? ink.surface}>
        <SymbolView name={icon} tintColor={tone === 'muted' ? ink.background : ink.text} size={little ? 21 : 25} />
      </ButtonFace>
      {incoming && !small && <Text style={s.caption} maxFontSizeMultiplier={1.5} numberOfLines={2}
        adjustsFontSizeToFit>{label}</Text>}
    </Pressable>;
  }
  return <View style={[s.buttons, !small && s.fullButtons, rail && s.railButtons,
    dockWidth !== undefined && s.dockButtons, (tight || narrow) && s.tightButtons]}>
    {!incoming && control(muted ? 'Unmute' : 'Mute', muted ? 'mic.slash' : 'mic',
      () => calls.mute(id, !muted), muted ? 'muted' : undefined)}
    {speakerSlot && (setup || calls.chooseAudioRoute) && control(
      accessory ? audioRouteLabel(call.audioRoute) : 'Speaker', accessory ? 'headphones' : 'speaker.wave.2.fill',
      calls.chooseAudioRoute ? () => calls.chooseAudioRoute?.(id) : undefined, call.audioRoute === 'speaker' ? 'muted' : undefined, true)}
    {setup && !(camera && calls.camera) && control('Camera', 'video.slash', undefined)}
    {!incoming && calls.camera && (camera || (canStart && calls.video && visual.camera)) &&
      control(startingCamera ? 'Cancel camera' : camera ? 'Turn camera off' : cameraLabel,
        retry ? 'arrow.clockwise' : startingCamera ? 'xmark' : camera ? 'video' : 'video.slash',
        () => calls.camera?.(id, !camera), camera ? 'muted' : undefined)}
    {setup && !sharing && control('Share screen', 'rectangle.on.rectangle', undefined)}
    {!incoming && calls.screen && (sharing
      ? <Pressable accessibilityRole="button" accessibilityLabel={stopLabel} onPress={() => calls.screen?.(id, false)}
          style={({ pressed }) => !glass && pressed && s.pressed}>
          <ButtonFace style={[s.stop, dockWidth !== undefined && dockWidth < 336 && s.narrowStop,
            small && s.stopSmall, (tight || narrow) && s.tightStop]} radius={small ? 16 : 20} dark tint={ink.primary} fallback={ink.primary}>
            <Text style={s.stopText} maxFontSizeMultiplier={1.3} numberOfLines={tight || narrow ? 1 : 2} adjustsFontSizeToFit>
              {tight || narrow ? (cancelling ? 'Cancel' : 'Stop') : stopLabel}
            </Text>
          </ButtonFace>
        </Pressable>
      : canStart && visual.screen && visual.remote !== 'screen' &&
        control(shareLabel, 'rectangle.on.rectangle',
          () => calls.screen?.(id, true)))}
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
  const capture = call.room ? undefined : call.visual;
  const { sharing, cameraOn } = localCapture(capture);
  // Leave room for both Stop controls when a video call is also sharing.
  const row = sharing ? 226 + (cameraOn ? 56 : 0) + 80 * fontScale : 300;
  const stacked = !fold && width - paddingLeft - paddingRight < row;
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

export function VoiceCall({ call, calls }: Props) {
  const glass = useLiquidGlass();
  const { contacts, setBusy } = useChat();
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const [corner, setCorner] = useState<Corner>('bottomRight');
  const [details, setDetails] = useState(false);
  const [fill, setFill] = useState<boolean>();
  const live = !call.room && CallVideo && call.phase === 'active' && call.visual?.ready ? call.visual : null;
  const remote = live?.remote === 'camera';
  const picture = remote && !waitingForPicture(live);
  const hud = useVideoControls(!!picture && !call.minimized && !details && !call.muted &&
    !live.pending && !live.pendingSource && !live.cameraFailed && live.local !== 'screen');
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
  const presentation = live?.remote === 'screen';
  const preview = localCapture(live ?? undefined).preview;
  const available = height - top - bottom;
  const short = available < 460;
  const flip = calls.video && live?.camera && calls.flipCamera && !live.pending && !live.pendingSource
    ? () => calls.flipCamera?.(call.id) : undefined;
  const local = preview && <CameraPreview id={call.id} short={short} corner={corner} move={setCorner} flip={flip} />;
  const paneWidth = fold?.start ?? width - paddingLeft - paddingRight;
  const dock = call.phase !== 'incoming' && !call.room;
  const smallButtons = dock && (short || paneWidth < 320);
  const setup = !!CallVideo && videoSetup(call);
  const compact = setup || remote || presentation || preview || short;
  const path = call.route && { direct: 'Direct call', localHome: 'Via your node', peerHome: 'Via ' + name + '’s node' }[call.route];
  const canvas = { width: fold?.start ?? width, height };
  const fillFrame = fill ?? (cameraFit(canvas, live?.remoteWidth, live?.remoteHeight) === 'cover');
  const note = status(call);
  const showNote = call.connectedAt === undefined || call.phase !== 'active' || !!call.room ||
    !!live?.pendingSource || live?.local === 'screen' || live?.cameraFailed || !!waitingForPicture(live ?? undefined) ||
    (call.kind === 'video' && !live);
  const identity = <>
    <Text style={compact ? [s.headline, remote && s.shadow] : s.title} accessibilityRole="header"
      maxFontSizeMultiplier={compact ? 1.6 : undefined} numberOfLines={short ? 1 : 2}>{name}</Text>
    {showNote && <Text style={compact ? [s.subtitle, remote && s.shadow] : s.status} maxFontSizeMultiplier={compact ? 1.6 : undefined}
      numberOfLines={compact ? (short ? 2 : 3) : undefined}
      accessibilityLiveRegion="polite">{note}</Text>}
    {call.phase === 'active' && call.connectedAt !== undefined && <View style={s.timer}>
      {!!path && <SymbolView name={call.route === 'direct' ? 'link' : 'server.rack'} size={14} tintColor={ink.text} />}
      <Elapsed since={call.connectedAt} />
    </View>}
  </>;
  const minimizeButton = <Pressable accessibilityRole="button" accessibilityLabel="Minimize call" onPress={minimize}
    style={({ pressed }) => !glass && pressed && s.pressed}>
    <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
      <SymbolView name="chevron.down" tintColor={ink.text} size={20} />
    </ButtonFace>
  </Pressable>;
  const infoButton = !!path && (!compact || presentation) && <Pressable accessibilityRole="button" accessibilityLabel="Connection details" accessibilityValue={{ text: path }}
    accessibilityState={{ expanded: details }} onPress={() => setDetails(!details)}
    style={({ pressed }) => !glass && pressed && s.pressed}>
    <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
      <SymbolView name="info.circle" tintColor={ink.text} size={22} />
    </ButtonFace>
  </Pressable>;
  const pip = (picture || presentation) && calls.pictureInPicture &&
    <Pressable accessibilityRole="button" accessibilityLabel="Start Picture in Picture"
      testID="call-picture-in-picture" onPress={() => calls.pictureInPicture?.(call.id)}
      style={({ pressed }) => !glass && pressed && s.pressed}>
      <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
        <SymbolView name="pip.enter" tintColor={ink.text} size={22} />
      </ButtonFace>
    </Pressable>;
  // Allow space for the preview and connection details below the two
  // window controls on short landscape screens.
  const railHeight = presentation && pip ? (preview && !fold ? 340 : 288) : 280;
  const rail = available >= railHeight && available < 500 && paneWidth > height * 1.25;
  // Keep Speaker beside Mute through a camera upgrade. In narrow panes,
  // group calls and the screen viewer it stays in the header to protect End.
  const output = (call.room || presentation || paneWidth < 320) && call.phase === 'active' && calls.chooseAudioRoute &&
    <AudioOutput calls={calls} call={call} compact={compact || rail || paneWidth < 320} />;
  // Keep the name centered as output and route controls become available.
  const sideWidth = compact ? (pip && paneWidth >= 360 ? 104 : 48) : undefined;
  const fitButton = picture && <Pressable accessibilityRole="button"
    accessibilityLabel={fillFrame ? 'Fit video' : 'Fill screen with video'}
    onPress={() => setFill(!fillFrame)} style={({ pressed }) => !glass && pressed && s.pressed}>
    <ButtonFace style={[s.circle, s.small]} radius={24} dark fallback={ink.surface}>
      <SymbolView name={fillFrame ? 'arrow.down.right.and.arrow.up.left' : 'arrow.up.left.and.arrow.down.right'}
        tintColor={ink.text} size={18} />
    </ButtonFace>
  </Pressable>;
  // System-answered calls can omit route details. The opposite pair of
  // buttons still needs to stack so the screen title has room.
  const stacked = compact && (!presentation || paneWidth < (preview && !fold ? 390 : 320));
  const tools = stacked && !!output && (!!infoButton || !!fitButton)
    ? <View style={s.stacked}>{output}{infoButton}{fitButton}</View>
    : <>{output}{infoButton}{fitButton}</>;
  function back() {
    if (!hud.visible) hud.toggle();
    else if (details) setDetails(false);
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
      {!remote && !presentation && (setup || preview) && !peer?.deleted && !!peer?.photo &&
        <Image accessible={false} pointerEvents="none" source={{ uri: avatarUri(peer.photo) }}
          blurRadius={36} style={[StyleSheet.absoluteFill, s.backdrop]} />}
      {remote && CallVideo && <View style={fold
        ? { position: 'absolute', top: 0, bottom: 0, left: paddingLeft, width: fold.start } : StyleSheet.absoluteFill}>
        <CallVideo accessible accessibilityRole="image" accessibilityLabel={name + '’s camera'} style={StyleSheet.absoluteFill}
          pointerEvents="none" callId={call.id} local={false} contentFit={fillFrame ? 'cover' : 'contain'} />
        {top > 0 && <View pointerEvents="none" style={[s.shade, { height: top + 48 }]} />}
        <Animated.View pointerEvents="none" style={[s.shade, hud.fade, { height: top + 188 }]} />
        {hud.hideable && <Pressable style={StyleSheet.absoluteFill} onPress={hud.toggle}
          accessibilityRole="button" accessibilityLabel={hud.visible ? 'Hide call controls' : 'Show call controls'} />}
      </View>}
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
          <View style={rail || stacked ? s.stacked : s.buttons}>
            {minimizeButton}
            {pip}
          </View>
          <View style={[s.flex, rail && s.railInfo]}>
            {!rail && <Text style={s.name} accessibilityRole="header" numberOfLines={1}>{name}</Text>}
            {(!rail || details) && <Text style={[s.note, rail && s.railNote]} numberOfLines={rail ? 4 : 2}>
              {details && path ? path : status(call)}
            </Text>}
          </View>
          {preview && !fold && <HeaderPreview id={call.id} flip={flip} />}
          {tools}
        </View>
        <SharedCallScreen key={call.id} id={call.id} name={name} visual={live} rail={rail} fitScreen={fitScreen}>
          <Controls calls={calls} call={call} compact rail={rail} />
        </SharedCallScreen>
      </View> : <View style={[pane, s.content]} pointerEvents="box-none" {...hud.events}>
        <Animated.View style={[s.header, hud.header]} pointerEvents={hud.visible ? 'box-none' : 'none'} aria-hidden={!hud.visible}>
          <View style={[sideWidth === 104 ? s.buttons : s.stacked, { width: sideWidth, alignItems: 'flex-start' }]}>
            {minimizeButton}
            {pip}
          </View>
          {compact && (path
            ? <Pressable accessibilityRole="button" accessibilityLabel={name + ', connection details'}
              accessibilityValue={{ text: path }} accessibilityState={{ expanded: details }}
              style={({ pressed }) => [s.badge, pressed && s.pressed]} onPress={() => setDetails(!details)}>
              {identity}
            </Pressable>
            : <View style={s.badge}>{identity}</View>)}
          <View style={[s.headerTools, { width: sideWidth }]}>{tools}</View>
        </Animated.View>
        {path && details && <Text numberOfLines={2} style={s.detail}>{path}</Text>}
        <View style={s.flex} pointerEvents="box-none">
          {(!remote || waitingForPicture(live ?? undefined)) && <ScrollView {...noScrollIndicators} style={s.flex} keyboardShouldPersistTaps="always"
            contentContainerStyle={s.identity} contentInsetAdjustmentBehavior="never">
            {peer && <View>
              {(call.phase === 'calling' || call.phase === 'ringing') && <CallingPulse />}
              <Avatar person={peer} size={compact ? 88 : 144} />
            </View>}
            {!compact && identity}
          </ScrollView>}
          {!fold && local}
        </View>
        {/* Reserve space for End and capture cancellation even when controls fade. */}
        <Animated.View style={[dock && s.dock, hud.dock]} pointerEvents={hud.visible ? 'auto' : 'none'} aria-hidden={!hud.visible}>
          <Controls calls={calls} call={call} compact={smallButtons} dockWidth={dock ? paneWidth : undefined} />
        </Animated.View>
      </View>}
      {preview && fold && <View style={[s.secondPane, { left: paddingLeft + fold.start + fold.gap, top, bottom, right: paddingRight }]}>
        {local}
      </View>}
    </View>
  </CallLayer>;
}

const ink = colorsById.ember;
const tones = { muted: ink.text, end: colorsById.cayenne.primary, answer: colorsById.cayenne.online };
const s = StyleSheet.create({
  flex: { flex: 1 },
  screen: { flex: 1, backgroundColor: ink.background },
  shade: { position: 'absolute', top: 0, left: 0, right: 0,
    backgroundImage: `linear-gradient(to bottom, ${ink.background}AC, ${ink.background}96 48%, ${ink.background}00)` },
  headline: { fontSize: 20, color: ink.text, fontWeight: '600', textAlign: 'center' },
  subtitle: { fontSize: 15, color: ink.text, textAlign: 'center' },
  shadow: { textShadowRadius: 5, textShadowColor: ink.background + '99', textShadowOffset: { width: 0, height: 1 } },
  timer: { alignItems: 'center', flexDirection: 'row', gap: 5 },
  pulse: { ...StyleSheet.absoluteFill, borderRadius: 72, backgroundColor: ink.primary },
  content: { paddingHorizontal: 12, paddingTop: 12 },
  close: { alignSelf: 'center', marginVertical: 12 },
  closeFace: { minWidth: 140, minHeight: 48, padding: 12, justifyContent: 'center', alignItems: 'center' },
  dismiss: { minHeight: 48, paddingHorizontal: 12, justifyContent: 'center' },
  room: { paddingHorizontal: 12, paddingTop: 8, gap: 8 },
  roomHeader: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  roomRail: { flexDirection: 'column', justifyContent: 'flex-start' },
  roomActions: { width: 94, justifyContent: 'center' },
  output: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  outputLabel: { flexShrink: 1, gap: 8, paddingHorizontal: 14 },
  outputSelected: { color: ink.background },
  outputText: { flexShrink: 1, fontSize: 15, fontWeight: '500', color: ink.text },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  headerTools: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  badge: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 48, gap: 2 },
  sharingHeader: { flexDirection: 'row', alignItems: 'center', padding: 6, gap: 8 },
  landscape: { flexDirection: 'row' },
  sharingRail: { flexDirection: 'column', width: 60 },
  railInfo: { justifyContent: 'center', alignSelf: 'stretch' },
  railNote: { fontSize: 13, textAlign: 'center' },
  secondPane: { position: 'absolute', marginHorizontal: 12 },
  dock: { alignSelf: 'center', width: '100%', maxWidth: 386, paddingBottom: 12 },
  backdrop: { opacity: 0.32 },
  disabled: { opacity: 0.45 },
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
  dockButtons: { width: '100%', flexWrap: 'nowrap', alignItems: 'center', justifyContent: 'space-evenly', paddingBottom: 0 },
  tightButtons: { gap: 4 },
  control: { alignItems: 'center', justifyContent: 'center', gap: 7 },
  fullControl: { flexBasis: 48, flexGrow: 1, maxWidth: 94 },
  circle: { maxWidth: '100%', alignItems: 'center', justifyContent: 'center' },
  small: { width: 48, height: 48 },
  stop: { width: 100, minHeight: 56, padding: 6, justifyContent: 'center' },
  stopSmall: { width: 84, minHeight: 48 },
  narrowStop: { width: 84 },
  tightStop: { width: 60 },
  stopText: { fontSize: 15, fontWeight: '600', color: ink.onPrimary, textAlign: 'center' },
  caption: { color: ink.text, textAlign: 'center', fontSize: 15, fontWeight: '500' },
  pressed: { opacity: 0.6 },
});
