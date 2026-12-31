import React, { useContext, useLayoutEffect, useRef } from 'react';
import { Animated, DeviceEventEmitter, Easing, FlatList, Image, NativeModules, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { cameraFit } from '../../../mobile/callPreview';
import { avatarUri } from '../../../mobile/avatarUri';
import type { CallActions } from '../../../mobile/calling';
import { callDate, callStripHeight, recordLabel } from '../../shared/callDisplay';
import { callWindowGrace, callWindowSize } from '../../shared/callWindow';
import { CameraStage } from './CameraStage';
import { CallWindowButtons } from './CallWindowButtons';
import { CallVideo } from './CallVideo';
import { PaneSlide } from './PaneStack';
import { chatSlideCurve, chatSlideDuration } from '../../shared/chatSlide';
import { splitSidebar } from '../../shared/inboxLayout';
import { type CallDisplay, type HistoryPosition, useCallHistory, useHistorySlide, useCallPresentation, useCallStatus } from '../../shared/useCalls';
import { GlassButton } from './Glass';
import { CallButton } from './ChatToolbar';
import { Avatar, focusMacControl, Glyph, MacPressable, Note, s, TitleBarHeight, useColors } from './ui';
import { Presentation, screenKeys, type ScreenKey } from './Presentation';

function usePanelFocus(visible: boolean) {
  const first = useRef<View>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    const prior = TextInput.State.currentlyFocusedInput();
    focusMacControl(first.current);
    return () => prior?.focus();
  }, [visible]);
  return first;
}

type HistoryProps = {
  position: HistoryPosition; reduced: boolean; fromMenu: boolean;
  calls: CallActions; select: (peer: string) => void;
};

export function CallHistory({ split, width, ...props }: HistoryProps & { split: boolean; width: number }) {
  const { calls, reduced } = props;
  // Inbox already places the entire sidebar below a minimized call.
  const top = useContext(TitleBarHeight);
  const { open, moving, reverse, id, settle } = useHistorySlide(!!calls.historyOpen, reduced);
  if (!open && !moving) return null;
  return <View accessibilityViewIsModal={open && !split} accessibilityElementsHidden={!open}
    pointerEvents={open ? 'auto' : 'none'}
    style={[StyleSheet.absoluteFill, split && splitSidebar, { top, overflow: 'hidden' }]}>
    <PaneSlide style={s.fill} motion={moving ? {
      id, pop: !open, front: true, compact: false, reverse, travel: width,
      duration: chatSlideDuration, curve: chatSlideCurve,
    } : { id: 0 }} onSettled={e => settle(e.nativeEvent.id)}>
      <HistoryList {...props} />
    </PaneSlide>
  </View>;
}

export function HistoryList({ calls, fromMenu, select, position: session, reduced }: HistoryProps) {
  const c = useColors();
  const { rows, missed, filter, position } = useCallHistory(calls, session);
  const back = usePanelFocus(!!calls.historyOpen);
  const list = useRef<FlatList<(typeof rows)[number]>>(null);
  const [indicator] = React.useState(() => new Animated.Value(Number(missed)));
  const [opacity] = React.useState(() => new Animated.Value(1));
  const restored = useRef<typeof position | null>(null);
  const { height } = useWindowDimensions();
  useLayoutEffect(() => {
    if (reduced) {
      opacity.setValue(1);
      indicator.setValue(Number(missed));
      return;
    }
    opacity.setValue(0.66);
    const timing = { easing: Easing.out(Easing.cubic), useNativeDriver: false, isInteraction: false };
    const motion = Animated.parallel([
      Animated.timing(indicator, { ...timing, toValue: Number(missed), duration: 190 }),
      Animated.timing(opacity, { ...timing, toValue: 1, duration: 145 }),
    ]);
    motion.start();
    return () => motion.stop();
  }, [missed, reduced, indicator, opacity]);
  return <View style={[s.fill, { backgroundColor: c.panel, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: c.line }]}>
    <View style={[s.row, { padding: 10 }]}>
      <MacPressable ref={back} accessibilityRole="button" accessibilityLabel={fromMenu ? 'Back to menu' : 'Back to chats'} focusable
        onPress={() => calls.closeHistory()} highlight={c.surface} style={[styles.round, s.center]}>
        <Glyph name="chevron.left" size={16} color={c.primary}/>
      </MacPressable>
      <Text accessibilityRole="header" style={[s.title, s.fill, { fontSize: 17, color: c.text, textAlign: 'center' }]}>Calls</Text>
      <View style={{ width: 36 }} />
    </View>
    <View style={[s.row, { backgroundColor: c.surface, marginHorizontal: 12, marginBottom: 8, padding: 3, borderRadius: 17 }]}>
      <View style={[s.row, s.fill]}>
        <Animated.View pointerEvents="none" style={{ position: 'absolute', width: '50%', height: 27,
          backgroundColor: c.background, borderRadius: 15,
          left: indicator.interpolate({ inputRange: [0, 1], outputRange: ['0%', '50%'] }) }} />
        {[false, true].map(value => {
          const label = value ? 'Missed' : 'All';
          return <MacPressable key={label} accessibilityRole="button" accessibilityLabel={label} focusable
            accessibilityState={{ selected: value === missed }} onPress={() => filter(value)}
            style={[s.fill, s.center, { height: 27, borderRadius: 15 }]}>
            <Text style={{ fontSize: 13, color: value === missed ? c.text : c.muted, fontWeight: value === missed ? '600' : '400' }}>{label}</Text>
          </MacPressable>;
        })}
      </View>
    </View>
    <Animated.View style={[s.fill, { opacity }]}>
      <FlatList ref={list} key={String(missed)} style={s.fill} data={rows}
        // The first virtualized batch must extend past the saved viewport.
        // AppKit otherwise clamps a deep offset to the first ten rows.
        initialNumToRender={Math.max(10, Math.ceil((position.y + height) / 60))}
        onLayout={() => {
          if (restored.current === position) return;
          restored.current = position;
          if (position.y) list.current?.scrollToOffset({ offset: position.y, animated: false });
        }}
        scrollEventThrottle={16} onScroll={({ nativeEvent: e }) => {
          position.y = Math.max(0, Math.min(e.contentOffset.y, e.contentSize.height - e.layoutMeasurement.height));
        }} keyExtractor={item => item.row.id}
        keyboardShouldPersistTaps="handled" ListEmptyComponent={<View style={s.page}>
          <Note>{missed ? 'No missed calls' : 'No recent calls'}</Note>
        </View>}
        renderItem={({ item: { row, peer } }) => {
          const name = peer?.name ?? 'Unknown contact';
          const label = recordLabel(row);
          return <View style={[s.row, { paddingHorizontal: 6, minHeight: 60, gap: 6 }]}>
            <MacPressable accessibilityRole="button" disabled={!peer} focusable={!!peer} highlight={c.surface}
              accessibilityLabel={[name, label, new Date(row.startedAt).toLocaleString()].join(', ')}
              onPress={() => {
                if (!peer) return;
                calls.closeHistory();
                select(peer.id);
              }} style={[s.row, s.fill, { padding: 6, borderRadius: 12 }]}>
              {peer ? <Avatar person={peer} size={38}/> : <Glyph name="phone" size={22} color={c.muted}/>}
              <View style={[s.fill, { gap: 3 }]}>
                <View style={s.row}>
                  <Text numberOfLines={1} style={[s.fill, { color: c.text, fontSize: 13, fontWeight: '600' }]}>{name}</Text>
                  <Text style={{ color: c.muted, fontSize: 12 }}>{callDate(row.startedAt)}</Text>
                </View>
                <Text style={{ color: row.outcome === 'missed' ? c.error : c.muted, fontSize: 12 }}>{label}</Text>
              </View>
            </MacPressable>
            {peer && <CallButton peer={peer}/>}
          </View>;
        }}/>
    </Animated.View>
  </View>;
}

// Animate the halo independently so the portrait, status and controls stay still.
function WaitingHalo() {
  const [pulse] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    const motion = Animated.loop(Animated.timing(pulse, {
      toValue: 1, duration: 1800, easing: Easing.linear, useNativeDriver: false, isInteraction: false,
    }));
    motion.start();
    return () => motion.stop();
  }, [pulse]);
  return <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, {
    backgroundColor: '#ffd6b7', borderRadius: 100,
    opacity: pulse.interpolate({ inputRange: [0, 0.22, 1], outputRange: [0, 0.32, 0] }),
    transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.18] }) }],
  }]}/>;
}

export function VoiceCall(props: CallDisplay & { screenKey: ScreenKey; visible: boolean; reduced: boolean }) {
  const { calls, call, dismiss, screenKey } = props;
  const { peer, name, status, incoming, video, canMute, ended, failed, roster, answer, leave, output,
    waiting, routeLabel, stageStatus, subtitle, visual, width, height, saved, corner } = useCallStatus(props, !!CallVideo);
  const { remote, preview, startCamera, startScreen, cameraOn, sharing, stopCameraLabel, stopScreenLabel } = visual;
  const top = useContext(TitleBarHeight);
  const strip = call.minimized;
  const [stage, resize] = React.useState({ width: 0, height: 0 });
  const compact = stage.height - top < 450;
  const first = usePanelFocus(!strip);
  const [laidOut, setLaidOut] = React.useState(false);
  useCallPresentation(props, props.visible && laidOut);
  const screen = remote === 'screen';
  // The native full-screen media panel sits above the React Native window.
  // Mirror call controls there without activating a different window.
  const { id, muted } = call;
  const request = useRef({ ticket: 0, fullScreen: false });
  function detach(fullScreen: boolean) {
    request.current = { ticket: request.current.ticket + 1, fullScreen };
    calls.minimize(id, true);
  }
  const viewerAction = React.useEffectEvent((event: { id: string; action: string }) => {
    if (event?.id !== id || calls.current?.id !== id) return;
    switch (event.action) {
      case 'return': if (strip) calls.minimize(id, false); break;
      case 'answer': if (incoming) calls.answer(id, 'voice'); break;
      case 'decline': if (incoming) calls.end(id); break;
      case 'end': if (!incoming) calls.end(id); break;
      case 'mute': if (canMute && !muted) calls.mute(id, true); break;
      case 'unmute': if (canMute && muted) calls.mute(id, false); break;
      case 'stopSharing': if (sharing) calls.screen?.(id, false); break;
      case 'cameraOff': if (cameraOn) calls.camera?.(id, false); break;
    }
  });
  useLayoutEffect(() => {
    if (ended) return;
    const sub = DeviceEventEmitter.addListener('PepperViewerCall', event => viewerAction(event));
    return () => {
      sub.remove();
      NativeModules.MacWindow.setViewerCall?.({});
    };
  }, [ended]);
  useLayoutEffect(() => {
    if (!ended) NativeModules.MacWindow.setViewerCall?.({
      id, name, status, incoming, canMute, muted, sharing, cameraOn,
      expanded: !strip,
      windowRequest: strip && call.phase === 'active' && call.visual?.ready ? request.current.ticket : 0,
      fullScreen: request.current.fullScreen, windowSize: callWindowSize(width, height), windowGrace: callWindowGrace,
      remote, width, height,
    });
  }, [id, name, status, incoming, canMute, muted, sharing, cameraOn, ended,
    call.phase, call.visual?.ready, strip, remote, width, height]);
  const showing = !!CallVideo && (remote !== 'off' || preview);
  const camera = showing && !screen;
  const [fit, setFit] = React.useState<'contain' | 'cover'>();
  useLayoutEffect(() => setFit(undefined), [remote]);
  const fill = (fit ?? cameraFit(stage, remote === 'camera' ? width : undefined, height)) === 'cover';
  const fitLabel = fill ? 'Fit entire video' : 'Fill window with video';
  const [hidden, hide] = React.useState(false);
  const immersive = camera && remote === 'camera' && !!width && !!height && !strip && !sharing && !call.visual?.pending && !call.visual?.cameraFailed &&
    call.phase === 'active';
  const [opacity] = React.useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    if (!immersive) hide(false);
    const toValue = immersive && hidden ? 0 : 1;
    if (props.reduced) return opacity.setValue(toValue);
    const motion = Animated.timing(opacity, {
      toValue, duration: 160, easing: Easing.out(Easing.quad), useNativeDriver: false,
    });
    motion.start();
    return () => motion.stop();
  }, [hidden, immersive, opacity, props.reduced]);

  function control(label: string, symbol: string, press: (() => void) | undefined, color?: string, active = false) {
    const backgroundColor = active ? 'white' : color;
    const size = strip ? styles.round : styles.disc;
    const icon = <Glyph name={symbol} size={strip ? 17 : 20} color={active ? '#201e23' : 'white'}/>;
    if (!backgroundColor) return <GlassButton dark label={label} {...{ tooltip: label }} disabled={!press}
      onPress={press} radius={strip ? 18 : 22} style={size}>{icon}</GlassButton>;
    const caption = incoming && !strip;
    return <Pressable accessibilityRole="button" accessibilityLabel={label} {...{ tooltip: label }}
      onPress={press} disabled={!press} focusable={!!press} enableFocusRing mouseDownCanMoveWindow={false}
      style={({ pressed }) => [s.center, caption ? styles.answer : size, pressed && { opacity: 0.75 }]}>
      <View style={[s.center, size, { backgroundColor }]}>{icon}</View>
      {caption && <Text numberOfLines={1} style={styles.caption}>{symbol === 'video.fill' ? 'Video' : label}</Text>}
    </Pressable>;
  }
  const retry = !!call.visual?.cameraFailed;
  const controls = <>
    {canMute && control(call.muted ? 'Unmute' : 'Mute', call.muted ? 'mic.slash.fill' : 'mic.fill',
      () => calls.mute(call.id, !call.muted), undefined, call.muted)}
    {output && control('Audio output, ' + output.label, output.headphones ? 'headphones' : 'speaker.wave.2.fill', output.open)}
    {visual.setup && !cameraOn && control('Camera', 'video.slash.fill', undefined)}
    {cameraOn && control(stopCameraLabel, call.visual?.pendingSource === 'camera' ? 'xmark' : 'video.fill', () => calls.camera?.(id, false), undefined, true)}
    {CallVideo && !strip && startCamera &&
      control(visual.cameraLabel,
        retry ? 'arrow.clockwise' : 'video.slash.fill', () => calls.camera?.(id, true))}
    {visual.setup && !sharing && control('Share screen', 'rectangle.on.rectangle', undefined)}
    {sharing && <MacPressable accessibilityRole="button" accessibilityLabel={stopScreenLabel} focusable
      {...{ tooltip: stopScreenLabel }} onPress={() => calls.screen?.(id, false)}
      style={[s.center, strip ? styles.stripStop : [styles.disc, { backgroundColor: '#ffd18d' }]]}>
      {strip ? <Text numberOfLines={1} style={styles.stopText}>{stopScreenLabel}</Text>
        : <Glyph name={call.visual?.pendingSource === 'screen' ? 'xmark' : 'stop.fill'} size={17} color="#201e23"/>}
    </MacPressable>}
    {CallVideo && !strip && startScreen &&
      control(visual.shareLabel, 'rectangle.on.rectangle', () => calls.screen?.(id, true))}
    {visual.flip && control('Switch camera', 'camera.rotate.fill', () => calls.flipCamera?.(id))}
    {!ended && control(leave, 'phone.down.fill', () => calls.end(call.id), '#e33833')}
    {incoming && !strip && <>
      {control(answer, 'phone.fill', () => calls.answer(call.id, 'voice'), '#14754a')}
      {video && control('Answer with video', 'video.fill', () => calls.answer(call.id, 'video'), '#14754a')}
    </>}
  </>;
  if (strip) return <View style={[s.row, styles.strip, { top }]}>
    {failed ? <>
      <Text style={[s.fill, styles.name]} numberOfLines={1} accessibilityRole="alert">{status} · {name}</Text>
      {control('Close', 'xmark', dismiss)}
    </> : <MacPressable focusable accessibilityRole="button" accessibilityLabel={'Return to call with ' + name}
      style={[s.fill, s.row, { maxWidth: 460 }]} onPress={() => calls.minimize(call.id, false)}>
      <Glyph name="phone" size={18} color="white"/>
      <View style={s.fill}>
        <Text numberOfLines={1} style={styles.name}>{name}</Text>
        <Text numberOfLines={1} style={styles.status}>{status}</Text>
      </View>
    </MacPressable>}
    {controls}
  </View>;
  const backdrop = !showing && !roster.length && peer?.photo;
  const minimize = ended ? 'Close' : 'Minimize call';
  const showWindowButtons = remote !== 'off' && !call.visual?.pending;
  const side = camera || showWindowButtons ? 78 : 36;
  return <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, styles.stage]}
    onLayout={({ nativeEvent: { layout } }) => resize({ width: layout.width, height: layout.height })}
    keyDownEvents={screen ? screenKeys : []} onKeyDown={event => {
      const e = event.nativeEvent;
      // Escape is consumed by AppKit and routed through PepperCommand.
      if (!screen || e.key === 'Escape' || e.ctrlKey || e.altKey || e.metaKey ||
          (e.shiftKey && e.key !== '+' && e.key !== '=')) return;
      if (screenKey.current?.(e.key)) event.stopPropagation();
    }}>
    {!!backdrop && <Image accessible={false} source={{ uri: avatarUri(backdrop) }}
      blurRadius={36} style={styles.backdrop}/>}
    {camera && <CameraStage callId={id} name={name} remote={remote === 'camera'} local={preview}
      corner={corner} top={top} fill={fill} hidden={hidden} toggle={immersive ? () => hide(!hidden) : undefined}/>}
    <Animated.View style={[StyleSheet.absoluteFill, { paddingTop: top, opacity }]}
      onFocus={() => hide(false)} accessibilityElementsHidden={hidden} pointerEvents={hidden ? 'none' : 'box-none'}>
      {camera && <>
        <View pointerEvents="none" style={[styles.shade, { top: 0, height: top + 94,
          experimental_backgroundImage: 'linear-gradient(to bottom, #00000090, #00000000)' }]}/>
        <View pointerEvents="none" style={[styles.shade, { bottom: 0, height: 112,
          experimental_backgroundImage: 'linear-gradient(to top, #00000070, #00000000)' }]}/>
      </>}
      <View style={[s.row, styles.header]}>
        <View style={[s.row, { width: side, gap: 6 }]}>
          <GlassButton dark ref={first} label={minimize} {...{ tooltip: minimize }} onPress={dismiss} style={styles.round}>
            <Glyph name={ended ? 'xmark' : 'chevron.down'} color="white" size={16}/>
          </GlassButton>
          {camera && <GlassButton dark label={fitLabel} {...{ tooltip: fitLabel }} style={styles.round}
            onPress={() => setFit(fill ? 'contain' : 'cover')}>
            <Glyph name={fill ? 'rectangle.arrowtriangle.2.inward' : 'rectangle.arrowtriangle.2.outward'} color="white" size={16}/>
          </GlassButton>}
        </View>
        <View style={[s.fill, s.center, { gap: 2 }]}>
          {(showing || visual.setup) && <Text numberOfLines={1} style={[styles.name, styles.title]}>{name}</Text>}
          {!incoming && !failed && <View style={[s.row, { gap: 4 }]} accessible accessibilityLabel={routeLabel ? stageStatus + ', ' + routeLabel : status}
            {...{ tooltip: routeLabel }}>
            {routeLabel && <Glyph name={call.route === 'direct' ? 'link' : 'house.fill'} color="white" size={11}/>}
            <Text numberOfLines={2} style={[styles.status, styles.detail]}>{stageStatus}</Text>
          </View>}
        </View>
        <View style={[s.row, { width: side, gap: 6, justifyContent: 'flex-end' }]}>
          {showWindowButtons && <CallWindowButtons open={detach}/>}
        </View>
      </View>
      {screen ? <Presentation callId={id} name={name} width={width} height={height} screenKey={screenKey} saved={saved}
        camera={visual.remoteCamera} preview={preview} corner={corner}/>
      : camera ? <View pointerEvents="none" style={s.fill}/>
      : <View style={[s.center, s.fill, { gap: compact ? 5 : 10, padding: compact ? 4 : 12 }]}>
        {peer && !roster.length && <View>
          {waiting && props.visible && !props.reduced && <WaitingHalo/>}
          <Avatar person={peer} size={compact ? 80 : 156}/>
        </View>}
        {!visual.setup && <Text numberOfLines={roster.length || compact ? 1 : 2} style={[styles.name, { fontSize: compact ? 20 : 28, textAlign: 'center' }]}>{name}</Text>}
        {roster.length ? roster.map(member =>
          <View key={member.person.id} style={[s.row, { width: '100%', maxWidth: 340 }]}>
            <Avatar person={member.person} size={30}/>
            <Text numberOfLines={1} style={[s.fill, styles.name]}>{member.name}</Text>
            <Text style={styles.status}>{member.status}</Text>
          </View>) : failed ? <Text accessibilityRole="alert" style={{ fontSize: 15, color: 'white' }}>{status}</Text>
            : !ended && !visual.setup && <Text style={{ fontSize: 15, color: 'white' }}>{subtitle}</Text>}
      </View>}
      <View onLayout={({ nativeEvent: { layout } }) => setLaidOut(layout.width > 0 && layout.height > 0)}
        style={[s.row, styles.dock, incoming && { gap: 18 }]}>
        {controls}
      </View>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, right: 0, height: callStripHeight, paddingHorizontal: 10,
    backgroundColor: '#1b191f', justifyContent: 'center' },
  name: { color: 'white', fontSize: 13, fontWeight: '600' },
  status: { color: 'white', fontSize: 12, fontVariant: ['tabular-nums'] },
  round: { width: 36, height: 36, borderRadius: 18, cursor: 'pointer' },
  stage: { backgroundColor: '#19171d', overflow: 'hidden' },
  shade: { position: 'absolute', left: 0, right: 0 },
  title: { fontSize: 15, textShadowColor: '#0008', textShadowRadius: 4 },
  detail: { flexShrink: 1, textAlign: 'center', textShadowColor: '#0008', textShadowRadius: 3 },
  header: { paddingHorizontal: 12, paddingVertical: 8, gap: 6 },
  dock: { maxWidth: 320, alignSelf: 'center', justifyContent: 'center', gap: 8, paddingVertical: 14 },
  backdrop: { pointerEvents: 'none', position: 'absolute', width: '120%', height: '120%', top: '-10%', left: '-10%', opacity: 0.36 },
  disc: { width: 44, height: 44, borderRadius: 22, cursor: 'pointer' },
  answer: { width: 72, gap: 6, cursor: 'pointer' },
  caption: { fontSize: 12, fontWeight: '500', color: 'white' },
  stopText: { fontSize: 12, fontWeight: '500', color: '#201e23' },
  stripStop: { width: 94, height: 36, borderRadius: 18, backgroundColor: '#ffd18d', cursor: 'pointer' },
});
