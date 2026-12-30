import React, { useContext, useLayoutEffect, useRef } from 'react';
import { Animated, DeviceEventEmitter, Easing, FlatList, Image, NativeModules, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { avatarUri } from '../../../mobile/avatarUri';
import type { CallActions } from '../../../mobile/calling';
import { callDate, callStripHeight, connectedCallBar, recordLabel } from '../../shared/callDisplay';
import { CallVideo } from './CallVideo';
import { splitSidebar } from '../../shared/inboxLayout';
import { type CallDisplay, useCallHistory, useCallPresentation, useCallStatus } from '../../shared/useCalls';
import { GlassBezel, GlassButton } from './Glass';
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

export function CallHistory({ calls, split, select }: {
  calls: CallActions; split: boolean; select: (peer: string) => void;
}) {
  const c = useColors();
  const top = useContext(TitleBarHeight);
  const { rows, missed, filter } = useCallHistory(calls);
  const back = usePanelFocus(true);
  return <View accessibilityViewIsModal={!split} style={[StyleSheet.absoluteFill, split && splitSidebar,
    { top, backgroundColor: c.panel, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: c.line }]}>
    <View style={[s.row, { padding: 10 }]}>
      <MacPressable ref={back} accessibilityRole="button" accessibilityLabel="Back to chats" focusable
        onPress={() => calls.closeHistory()} highlight={c.surface} style={[styles.round, s.center]}>
        <Glyph name="chevron.left" size={16} color={c.primary}/>
      </MacPressable>
      <Text accessibilityRole="header" style={[s.title, { fontSize: 18, color: c.text }]}>Calls</Text>
    </View>
    <View style={[s.row, { backgroundColor: c.surface, marginHorizontal: 12, marginBottom: 8, padding: 3, borderRadius: 17 }]}>
      {[false, true].map(value => {
        const label = value ? 'Missed' : 'All';
        return <MacPressable key={label} accessibilityRole="button" accessibilityLabel={label} focusable
          accessibilityState={{ selected: value === missed }} onPress={() => filter(value)}
          style={[s.fill, s.center, { height: 27, borderRadius: 15, backgroundColor: value === missed ? c.background : undefined }]}>
          <Text style={{ fontSize: 13, color: value === missed ? c.text : c.muted, fontWeight: value === missed ? '600' : '400' }}>{label}</Text>
        </MacPressable>;
      })}
    </View>
    <FlatList key={String(missed)} style={s.fill} data={rows} keyExtractor={item => item.row.id}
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
    waiting, stageTitle, stageStatus, subtitle, visual, width, height, saved } = useCallStatus(props, !!CallVideo);
  const { remote, preview, startCamera, startScreen, cameraOn, sharing, stopCameraLabel, stopScreenLabel } = visual;
  const top = useContext(TitleBarHeight);
  const strip = call.minimized;
  const [compact, setCompact] = React.useState(false);
  const first = usePanelFocus(!strip);
  const [laidOut, setLaidOut] = React.useState(false);
  useCallPresentation(props, props.visible && laidOut);
  const screen = remote === 'screen';
  // The native full-screen media panel sits above the React Native window.
  // Mirror call controls there without activating a different window.
  const { id, muted } = call;
  const viewerAction = React.useEffectEvent((event: { id: string; action: string }) => {
    if (event?.id !== id || calls.current?.id !== id) return;
    switch (event.action) {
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
    });
  }, [id, name, status, incoming, canMute, muted, sharing, cameraOn, ended]);
  function control(label: string, symbol: string, press: () => void, color?: string, active = false, caption = label) {
    const tint = active ? '#201e23' : 'white';
    const backgroundColor = active ? 'white' : color;
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press} focusable enableFocusRing mouseDownCanMoveWindow={false}
      style={[s.center, strip ? styles.round : [styles.action, canMute && { width: 54 }, caption === 'Stop video' && { minWidth: 64 }]]}>
      {({ pressed }) => <>
        <View style={[s.center, strip ? styles.round : styles.disc, { backgroundColor },
          !!backgroundColor && pressed && { opacity: 0.7 }]}>
          {!backgroundColor && <GlassBezel dark pressed={pressed} radius={strip ? 18 : 26} />}
          <Glyph name={symbol} size={strip ? 17 : 22} color={tint}/>
        </View>
        {!strip && <Text numberOfLines={1} style={styles.caption}>{caption}</Text>}
      </>}
    </Pressable>;
  }
  const controls = <>
    {canMute && control(call.muted ? 'Unmute' : 'Mute', call.muted ? 'mic.slash' : 'mic',
      () => calls.mute(call.id, !call.muted), undefined, call.muted)}
    {cameraOn && control(stopCameraLabel, 'video.slash.fill', () => calls.camera?.(id, false), undefined, true,
      stopCameraLabel === 'Cancel camera' ? 'Cancel' : 'Stop video')}
    {sharing && <MacPressable accessibilityRole="button" accessibilityLabel={stopScreenLabel} focusable
      onPress={() => calls.screen?.(id, false)} style={[s.center, strip ? styles.stripStop : styles.stop]}>
      {!strip && <View style={[s.center, styles.disc, { backgroundColor: '#ffd18d' }]}>
        <Glyph name="stop.fill" size={20} color="#201e23"/>
      </View>}
      <Text numberOfLines={1} style={[styles.caption, strip && { color: '#201e23' }]}>{stopScreenLabel}</Text>
    </MacPressable>}
    {CallVideo && !strip && startCamera &&
      control(sharing ? 'Switch to camera' : 'Turn on camera', 'video.fill', () => calls.camera?.(id, true), undefined, false, 'Camera')}
    {CallVideo && !strip && startScreen &&
      control('Share screen', 'rectangle.on.rectangle', () => calls.screen?.(id, true), undefined, false, 'Share')}
    {visual.flip &&
      control('Switch camera', 'camera.rotate.fill', () => calls.flipCamera?.(id), undefined, false, 'Flip')}
    {!ended && control(leave, 'phone.down.fill', () => calls.end(call.id), '#db382e', false, leave === 'End call' ? 'End' : leave)}
    {incoming && !strip && <>
      {control(answer, 'phone.fill', () => calls.answer(call.id, 'voice'), '#14754a')}
      {video && control('Video', 'video.fill', () => calls.answer(call.id, 'video'), '#14754a')}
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
  const showing = !!CallVideo && remote !== 'off';
  const backdrop = !showing && !roster.length && peer?.photo;
  // Keep the presentation unobscured. Only float over moving camera footage.
  const floating = remote === 'camera';
  const local = CallVideo && preview && <View style={floating ? styles.preview : styles.smallPreview}>
    <CallVideo style={s.fill} local callId={id} contentFit="cover"
      accessibilityLabel="Your camera preview"/>
  </View>;
  return <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, { top, padding: 8, backgroundColor: '#19171d', overflow: 'hidden' }]}
    onLayout={event => setCompact(event.nativeEvent.layout.height < 450)}
    keyDownEvents={screen ? screenKeys : []} onKeyDown={event => {
      const e = event.nativeEvent;
      // Escape is consumed by AppKit and routed through PepperCommand.
      if (!screen || e.key === 'Escape' || e.ctrlKey || e.altKey || e.metaKey ||
          (e.shiftKey && e.key !== '+' && e.key !== '=')) return;
      if (screenKey.current?.(e.key)) event.stopPropagation();
    }}>
    {!!backdrop && <Image accessible={false} source={{ uri: avatarUri(backdrop) }}
      blurRadius={36} style={styles.backdrop}/>}
    <View style={[s.row, { paddingBottom: 6 }]}>
      <GlassButton dark ref={first} label={ended ? 'Close' : 'Minimize call'}
        onPress={dismiss} style={styles.round}>
        <Glyph name={ended ? 'xmark' : 'chevron.down'} color="white" size={16}/>
      </GlassButton>
      <View style={[s.fill, s.center, { paddingRight: output || (!floating && local) ? 0 : 44 }]}>
        {showing && <Text numberOfLines={1} style={styles.name}>{stageTitle}</Text>}
        {!incoming && !failed && <Text numberOfLines={1} style={styles.status}>{stageStatus}</Text>}
      </View>
      {!floating && local}
      {output && <GlassButton dark radius={19} label={'Audio output, ' + output.label}
        onPress={output.open} style={styles.output}>
        <Glyph name={output.headphones ? 'headphones' : 'speaker.wave.2.fill'} color="white" size={14}/>
        <Text numberOfLines={1} style={styles.status}>{output.label}</Text>
      </GlassButton>}
    </View>
    {screen ? <Presentation callId={id} name={name} width={width} height={height} screenKey={screenKey} saved={saved}/>
    : showing && CallVideo ? <View style={[s.fill, { backgroundColor: 'black', overflow: 'hidden' }]}>
      <CallVideo callId={id} local={false} contentFit="cover"
        style={s.fill} accessibilityLabel={name + ' camera'}/>
      {floating && local}
    </View> : <View style={[s.center, s.fill, { gap: compact ? 5 : 10, padding: compact ? 4 : 12 }]}>
      {peer && !roster.length && <View>
        {waiting && props.visible && !props.reduced && <WaitingHalo/>}
        <Avatar person={peer} size={compact ? 80 : 156}/>
      </View>}
      <Text numberOfLines={roster.length || compact ? 1 : 2} style={[styles.name, { fontSize: compact ? 20 : 28, textAlign: 'center' }]}>{name}</Text>
      {roster.length ? roster.map(member =>
        <View key={member.person.id} style={[s.row, { width: '100%', maxWidth: 340 }]}>
          <Avatar person={member.person} size={30}/>
          <Text numberOfLines={1} style={[s.fill, styles.name]}>{member.name}</Text>
          <Text style={styles.status}>{member.status}</Text>
        </View>) : failed ? <Text accessibilityRole="alert" style={{ fontSize: 15, color: 'white' }}>{status}</Text>
          : !ended && <Text style={{ fontSize: 15, color: 'white' }}>{subtitle}</Text>}
    </View>}
    <View onLayout={({ nativeEvent: { layout } }) => setLaidOut(layout.width > 0 && layout.height > 0)}
      style={[s.row, { paddingVertical: compact ? 3 : 12, gap: incoming ? 18 : 6, justifyContent: 'center' },
        canMute && connectedCallBar]}>{controls}</View>
  </View>;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, right: 0, height: callStripHeight, paddingHorizontal: 10,
    backgroundColor: '#1b191f', justifyContent: 'center' },
  name: { color: 'white', fontSize: 13, fontWeight: '600' },
  status: { color: 'white', fontSize: 12, fontVariant: ['tabular-nums'] },
  round: { width: 36, height: 36, borderRadius: 18, cursor: 'pointer' },
  output: { width: 86, height: 38 },
  backdrop: { pointerEvents: 'none', position: 'absolute', width: '120%', height: '120%', top: '-10%', left: '-10%', opacity: 0.36 },
  action: { width: 68, minWidth: 54, flexShrink: 1, gap: 6, cursor: 'pointer' },
  disc: { width: 52, height: 52, borderRadius: 26 },
  caption: { fontSize: 12, fontWeight: '500', color: 'white' },
  stop: { width: 94, gap: 6, cursor: 'pointer' },
  stripStop: { width: 94, height: 36, borderRadius: 18, backgroundColor: '#ffd18d', cursor: 'pointer' },
  preview: { position: 'absolute', right: 12, bottom: 12, width: '25%', maxWidth: 160, aspectRatio: 4 / 3,
    borderRadius: 12, overflow: 'hidden', backgroundColor: '#1b191f' },
  smallPreview: { width: 48, height: 36, borderRadius: 8, overflow: 'hidden', backgroundColor: 'black' },
});
