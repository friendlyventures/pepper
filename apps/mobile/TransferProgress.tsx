import React, { useEffect, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import type { AlbumRow } from './albums';
import { AnimationVisible } from './animationVisibility';
import type { Message } from './model';
import { transferDescription, useDownload, useUpload, type DownloadState, type UploadState } from './useUpload';

export function pendingUpload(row: AlbumRow) {
  return !!(row.image || row.attachment) &&
    (row.status === 'queued' || !!row.album?.some(photo => photo.status === 'queued'));
}

const timing = { easing: Easing.linear, isInteraction: false, useNativeDriver: Platform.OS !== 'macos' };

// Each mask exposes one half of the track. Rotate the opposite semicircle
// into it so only transforms change, even during a rapid sequence of writes.
function Ring({ fraction }: { fraction?: number }) {
  const [value] = useState(() => new Animated.Value(fraction ?? 0));
  const [reduce, setReduce] = useState(true);
  const visible = React.useContext(AnimationVisible);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (reduce || !visible) {
      value.setValue(fraction ?? 0);
      return;
    }
    const animation = fraction === undefined
      ? Animated.loop(Animated.timing(value, { ...timing, toValue: 1, duration: 1500 }))
      : Animated.timing(value, { ...timing, toValue: fraction, duration: 200 });
    animation.start();
    return () => animation.stop();
  }, [fraction, reduce, value, visible]);

  if (fraction === undefined) {
    const rotate = value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
    return <Animated.View style={[s.circle, s.spin, { transform: [{ rotate }] }]} />;
  }
  return <>{[0, 1].map(side => {
    const rotate = value.interpolate({ inputRange: [side / 2, (side + 1) / 2],
      outputRange: ['0deg', '180deg'], extrapolate: 'clamp' });
    return <View key={side} style={[s.half, { left: side ? 0 : 9 }]}>
      <Animated.View style={[s.icon, { left: side ? 0 : -9, transform: [{ rotate }] }]}>
        <View style={[s.half, { left: side ? 9 : 0 }]}>
          <View style={[s.circle, { left: side ? -9 : 0 }]} />
        </View>
      </Animated.View>
    </View>;
  })}</>;
}

function Progress({ state, width, height, upload = false }: {
  state: UploadState | DownloadState; width: number; height?: number; upload?: boolean;
}) {
  const { label, phase, fraction } = state;
  const description = transferDescription(state);
  const queued = phase === 'queued';
  const measured = phase === 'uploading' || phase === 'downloading' ? fraction : undefined;
  const percent = measured === undefined ? undefined : Math.round(measured * 100);
  // Keep transfer position distinct from the viewer's page number. A medium
  // album can fit "86% · 3 of 6" but not the entire spoken label.
  const position = 'position' in state ? state.position : undefined;
  const fullWidth = position ? (percent === undefined ? 160 : 210) : 150;
  const text = width >= fullWidth ? label :
    position && width >= 130 && percent !== undefined ? percent + '% · ' + position :
    width >= 94 && queued ? 'Queued' :
    width >= 76 && percent !== undefined ? percent + '%' : undefined;
  const action = 'cancel' in state ? state : undefined;
  // Keep tiny thumbnails and short panoramas compact. The spoken
  // description still includes the route when only the ring fits.
  const route = width >= 120 && (height === undefined || height >= 58) && state.route;
  const style = [s.pill, { maxWidth: Math.max(26, width) }, upload && s.upload, !!text && s.withText];
  const content = <>
    <View style={s.icon}>
      <View style={[s.circle, s.track]} />
      {!queued && <Ring key={measured === undefined ? 'spin' : 'progress'} fraction={measured} />}
      {action?.cancel ? <View style={s.cross}><View style={s.stroke} /><View style={[s.stroke, s.horizontal]} /></View> :
        <View style={[s.arrow, !upload && s.down]}><View style={s.stem} /><View style={s.tip} /></View>}
    </View>
    {!!text && <View style={s.details}>
      <Text style={s.label} numberOfLines={1} maxFontSizeMultiplier={1.15}
        adjustsFontSizeToFit minimumFontScale={0.85}>{text}</Text>
      {!!route && <Text style={[s.label, s.route]} numberOfLines={1} maxFontSizeMultiplier={1.15}
        adjustsFontSizeToFit minimumFontScale={0.8}>{route}</Text>}
    </View>}
  </>;
  // Never let a press that began on one upload end on the next album member.
  if (action?.cancel) return <Pressable key={action.submissionId} testID="cancel-upload"
    accessibilityRole="button" accessibilityLabel={'Cancel upload, ' + description} focusable
    hitSlop={Platform.OS === 'macos' ? 2 : 10} onPress={action.cancel}
    style={({ pressed }) => [style, Platform.OS === 'macos' && s.pointer, pressed && s.pressed]}>
    {content}
  </Pressable>;
  return <View pointerEvents="none" accessible accessibilityRole="progressbar" accessibilityLabel={description}
    style={style}>{content}</View>;
}

// Subscribe below the media player and the transcript's layout/gesture work.
export function UploadBadge({ row, size }: { row: AlbumRow; size: { width: number; height: number } }) {
  const state = useUpload(row);
  // Leave the play glyph clear even with the enlarged mobile hit target.
  const short = row.image?.kind === 'video' && size.height < 134;
  const sidePlay = !row.body && size.height < 130 && size.width >= (Platform.OS === 'macos' ? 94 : 84);
  const width = row.album ? size.width - 72 : short ? (sidePlay ? size.width - 68 : size.width / 2 - 44) : size.width - 16;
  return state && <Progress state={state} upload width={width} height={size.height} />;
}

// Grid thumbnails omit width to request only the ring.
export function DownloadProgress({ message, width, immediate = false }: { message: Message; width?: number; immediate?: boolean }) {
  const state = useDownload(message);
  const [visible, setVisible] = useState(immediate);
  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => setVisible(true), 160);
    return () => clearTimeout(timer);
  }, [visible]);
  if ((!visible && !immediate) || message.status === 'queued') return null;
  return state ? <Progress state={state} width={width ? width - 16 : 26} /> :
    <View style={s.pill}><ActivityIndicator color="white" accessibilityLabel="Loading media" /></View>;
}

export function useAttachmentProgress(message: Message) {
  const upload = useUpload(message);
  const download = useDownload(message);
  const state = upload ?? download;
  return {
    label: state?.route ? state.label + '\n' + state.route : state?.label,
    cancel: upload?.cancel && <Progress state={upload} width={26} />,
  };
}

const s = StyleSheet.create({
  pill: { flexDirection: 'row', gap: 6, alignItems: 'center', padding: 4, backgroundColor: '#12131AC2', borderRadius: 14 },
  upload: { position: 'absolute', top: 8, left: 8 },
  pressed: { opacity: 0.65 },
  pointer: { cursor: 'pointer' },
  cross: { width: 10, height: 10, transform: [{ rotate: '45deg' }], justifyContent: 'center', alignItems: 'center' },
  stroke: { position: 'absolute', width: 2, height: 10, borderRadius: 1, backgroundColor: 'white' },
  horizontal: { transform: [{ rotate: '90deg' }] },
  withText: { paddingRight: 9 },
  details: { flexShrink: 1 },
  label: { color: 'white', fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  route: { fontSize: 11, fontWeight: '500', opacity: 0.88 },
  icon: { width: 18, height: 18, justifyContent: 'center', alignItems: 'center' },
  half: { position: 'absolute', width: 9, height: 18, overflow: 'hidden', top: 0 },
  circle: { position: 'absolute', width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: 'white' },
  track: { opacity: 0.35 },
  spin: { borderColor: 'transparent', borderTopColor: 'white' },
  arrow: { width: 8, height: 8, alignItems: 'center' },
  down: { transform: [{ rotate: '180deg' }] },
  stem: { width: 2, height: 8, backgroundColor: 'white', borderRadius: 1 },
  tip: { position: 'absolute', top: 1, width: 6, height: 6, borderLeftWidth: 2, borderTopWidth: 2,
    borderColor: 'white', transform: [{ rotate: '45deg' }] },
});
