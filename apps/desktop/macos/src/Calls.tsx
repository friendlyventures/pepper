import React, { useContext, useLayoutEffect, useRef } from 'react';
import { DeviceEventEmitter, FlatList, NativeModules, StyleSheet, Text, TextInput, View } from 'react-native';
import type { CallActions } from '../../../mobile/calling';
import { callDate, callStripHeight, callVisual, privacyAction, recordLabel } from '../../shared/callDisplay';
import { CallVideo } from './CallVideo';
import { splitSidebar } from '../../shared/inboxLayout';
import { type CallDisplay, useCallHistory, useCallStatus } from '../../shared/useCalls';
import { CallButton } from './ChatToolbar';
import { Avatar, focusMacControl, Glyph, MacPressable, Note, s, TitleBarHeight, useColors } from './ui';
import { fitScreen } from '../../shared/presentation';
import { Presentation, screenKeys, type ScreenKey } from './Presentation';

export function CallPrivacy({ privacy, name }: { privacy: NonNullable<CallActions['privacy']>; name: string }) {
  useLayoutEffect(() => {
    const bridge = NativeModules.MacWindow;
    if (!bridge.showCallPrivacy) return privacy.cancel();
    let active = true;
    const context = privacyAction(privacy) + ' ' + name;
    bridge.showCallPrivacy(privacy.title, context + '\n\n' + privacy.message, (confirmed: boolean) => {
      if (!active) return;
      if (confirmed) privacy.continue();
      else privacy.cancel();
    });
    return () => {
      active = false;
      bridge.dismissCallPrivacy();
    };
  }, [privacy, name]);
  return null;
}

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

export function VoiceCall(props: CallDisplay & { screenKey: ScreenKey }) {
  const { calls, call, dismiss, screenKey } = props;
  const { peer, name, status, incoming, video, canMute, ended, roster, answer, leave, notice, output } = useCallStatus(props, !!CallVideo);
  const { remote, preview, startCamera, startScreen, cameraOn, sharing } = callVisual(call, calls);
  const top = useContext(TitleBarHeight);
  const strip = call.minimized;
  const first = usePanelFocus(!strip);
  // Only keep the viewport while the same presentation is minimized. The
  // native surface and its input handlers are detached along with the panel.
  const screen = !!CallVideo && remote === 'screen';
  const { remoteWidth: width = 0, remoteHeight: height = 0 } = call.visual ?? {};
  const orientation = screen && width && height ? (width > height ? 'wide' : 'tall') : undefined;
  const saved = React.useMemo(() => ({ current: fitScreen }), [call.id, orientation]);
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
      id, name, status, incoming, canMute, muted, sharing, cameraOn, connectionNotice: notice ?? '',
    });
  }, [id, name, status, incoming, canMute, muted, sharing, cameraOn, ended, notice]);
  function control(label: string, symbol: string, press: () => void, color: string, active = false, caption = label) {
    const tint = active ? '#201e23' : 'white';
    return <MacPressable accessibilityRole="button" accessibilityLabel={label} onPress={press} focusable
      style={[s.center, strip ? styles.round : styles.action, { backgroundColor: active ? 'white' : color }]}>
      <Glyph name={symbol} size={17} color={tint}/>
      {!strip && <Text numberOfLines={1} style={{ fontSize: 12, color: tint }}>{caption}</Text>}
    </MacPressable>;
  }
  const controls = <>
    {canMute && control(call.muted ? 'Unmute' : 'Mute', call.muted ? 'mic.slash' : 'mic',
      () => calls.mute(call.id, !call.muted), '#ffffff1f', call.muted)}
    {cameraOn && control('Turn off camera', 'video.slash.fill', () => calls.camera?.(id, false), '#ffffff1f', true, 'Stop video')}
    {sharing && <MacPressable accessibilityRole="button" accessibilityLabel="Stop sharing" focusable
      onPress={() => calls.screen?.(id, false)} style={[s.center, strip ? styles.stripStop : styles.stop]}>
      {!strip && <Glyph name="stop.fill" size={16} color="#201e23"/>}
      <Text style={{ color: '#201e23', fontSize: 12, fontWeight: '600' }}>Stop sharing</Text>
    </MacPressable>}
    {CallVideo && !strip && startCamera &&
      control('Turn on camera', 'video.fill', () => calls.camera?.(id, true), '#ffffff1f', false, 'Camera')}
    {CallVideo && !strip && startScreen &&
      control('Share screen', 'rectangle.on.rectangle', () => calls.screen?.(id, true), '#ffffff1f', false, 'Share')}
    {CallVideo && !strip && preview && calls.flipCamera &&
      control('Switch camera', 'camera.rotate.fill', () => calls.flipCamera?.(id), '#ffffff1f', false, 'Flip')}
    {!ended && control(leave, 'phone.down.fill', () => calls.end(call.id), '#c73428')}
    {incoming && !strip && <>
      {control(answer, 'phone.fill', () => calls.answer(call.id, 'voice'), '#14754a')}
      {video && control('Video', 'video.fill', () => calls.answer(call.id, 'video'), '#14754a')}
    </>}
  </>;
  if (strip) return <View style={[s.row, styles.strip, { top }]}>
    <MacPressable focusable accessibilityRole="button" accessibilityLabel={'Return to call with ' + name}
      style={[s.fill, s.row, { maxWidth: 460 }]} onPress={() => calls.minimize(call.id, false)}>
      <Glyph name="phone" size={18} color="white"/>
      <View style={s.fill}>
        <Text numberOfLines={1} style={styles.name}>{name}</Text>
        <Text numberOfLines={1} style={styles.status}>{status}</Text>
      </View>
    </MacPressable>
    {controls}
  </View>;
  const showing = !!CallVideo && remote !== 'off';
  const subtitle = sharing ? (call.visual?.pending ? 'Preparing to share…' : 'Sharing your screen')
    : preview ? 'Camera on' : call.phase !== 'active' && call.kind === 'video' ? 'Video call' : 'Voice call';
  // Keep the presentation unobscured. Only float over moving camera footage.
  const floating = remote === 'camera';
  const local = CallVideo && preview && <View style={floating ? styles.preview : styles.smallPreview}>
    <CallVideo style={s.fill} local callId={id} contentFit="cover" pointerEvents="none"
      accessibilityLabel="Your camera preview"/>
  </View>;
  return <View accessibilityViewIsModal style={[StyleSheet.absoluteFill, { top, padding: 8, backgroundColor: '#1b191f' }]}
    keyDownEvents={screen ? screenKeys : []} onKeyDown={event => {
      const e = event.nativeEvent;
      // Escape is consumed by AppKit and routed through PepperCommand.
      if (!screen || e.key === 'Escape' || e.ctrlKey || e.altKey || e.metaKey ||
          (e.shiftKey && e.key !== '+' && e.key !== '=')) return;
      if (screenKey.current?.(e.key)) event.stopPropagation();
    }}>
    <View style={[s.row, { paddingBottom: 6 }]}>
      <MacPressable focusable accessibilityRole="button" ref={first} accessibilityLabel={ended ? 'Close' : 'Minimize call'}
        onPress={dismiss} style={[styles.round, s.center]}>
        <Glyph name="chevron.down" color="white" size={16}/>
      </MacPressable>
      <View style={[s.fill, s.center, { paddingRight: output || (!floating && local) ? 0 : 44 }]}>
        {showing && <Text numberOfLines={1} style={styles.name}>{remote === 'screen' ? name + ' is sharing' : name}</Text>}
        <Text numberOfLines={1} style={styles.status}>{status}</Text>
      </View>
      {!floating && local}
      {output && <MacPressable focusable accessibilityRole="button" accessibilityLabel={'Audio output, ' + output.label}
        onPress={output.open} style={[styles.output, s.center]}>
        <Glyph name={output.headphones ? 'headphones' : 'speaker.wave.2.fill'} color="white" size={14}/>
        <Text numberOfLines={1} style={styles.status}>{output.label}</Text>
      </MacPressable>}
    </View>
    {screen ? <Presentation callId={id} name={name} width={width} height={height} screenKey={screenKey} saved={saved}/>
    : showing && CallVideo ? <View style={[s.fill, { backgroundColor: 'black', overflow: 'hidden' }]}>
      <CallVideo callId={id} local={false} contentFit="cover"
        style={s.fill} pointerEvents="none" accessibilityLabel={name + ' camera'}/>
      {floating && local}
    </View> : <View style={[s.center, s.fill, { backgroundColor: '#493439', borderRadius: 14, gap: 10, padding: 12 }]}>
      {peer && !roster.length && <Avatar person={peer} size={notice ? 56 : 88}/>}
      <Text numberOfLines={roster.length || notice ? 1 : 2} style={[styles.name, { fontSize: 22, textAlign: 'center' }]}>{name}</Text>
      {roster.length ? roster.map(member =>
        <View key={member.person.id} style={[s.row, { width: '100%', maxWidth: 340 }]}>
          <Avatar person={member.person} size={30}/>
          <Text numberOfLines={1} style={[s.fill, styles.name]}>{member.name}</Text>
          <Text style={styles.status}>{member.status}</Text>
        </View>) : !ended && <Text style={styles.status}>{subtitle}</Text>}
    </View>}
    {notice && <Text style={styles.notice}>{notice}</Text>}
    <View style={[s.row, { paddingTop: 10, gap: 6, justifyContent: 'center' }]}>{controls}</View>
  </View>;
}

const styles = StyleSheet.create({
  strip: { position: 'absolute', left: 0, right: 0, height: callStripHeight, paddingHorizontal: 10,
    backgroundColor: '#1b191f', justifyContent: 'center' },
  name: { color: 'white', fontSize: 13, fontWeight: '600' },
  status: { color: 'white', fontSize: 12, fontVariant: ['tabular-nums'] },
  notice: { color: 'white', fontSize: 12, textAlign: 'center', alignSelf: 'center', maxWidth: 420, marginTop: 8 },
  round: { width: 36, height: 36, borderRadius: 18, cursor: 'pointer' },
  output: { width: 86, height: 38, borderRadius: 19, backgroundColor: '#ffffff1f', cursor: 'pointer' },
  action: { width: 68, height: 60, gap: 6, borderRadius: 30, cursor: 'pointer' },
  stop: { width: 94, height: 60, gap: 6, borderRadius: 30, backgroundColor: '#ffd18d', cursor: 'pointer' },
  stripStop: { width: 94, height: 36, borderRadius: 18, backgroundColor: '#ffd18d', cursor: 'pointer' },
  preview: { position: 'absolute', right: 12, bottom: 12, width: '25%', maxWidth: 160, aspectRatio: 4 / 3,
    borderRadius: 12, overflow: 'hidden', backgroundColor: '#1b191f' },
  smallPreview: { width: 48, height: 36, borderRadius: 8, overflow: 'hidden', backgroundColor: 'black' },
});
