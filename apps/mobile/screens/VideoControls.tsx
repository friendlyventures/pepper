import { useEventListener } from 'expo';
import type { VideoPlayer } from 'expo-video';
import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, Pressable as NativePressable, StyleSheet, Text, View } from 'react-native';
import { GestureDetector, Pressable as GesturePressable, usePanGesture } from 'react-native-gesture-handler';

import { colorsById } from '../appearance';
import { videoSeekStep, videoTime } from '../videoControls';
import { useScreen } from './Screen';
import { SymbolView } from './symbols';
import { ControlSurface } from './ui';
import { actionSize, cameraControl, mediaControl } from './theme';

// Android can terminate the first JS responder after the gallery's delayed
// single-tap reveal. Let the gallery's gesture handler own those taps too.
const Pressable = Platform.OS === 'android' ? GesturePressable : NativePressable;

type Props = {
  player: VideoPlayer; paused: boolean; silent: boolean; visible: boolean;
  onHover: (active: boolean) => void; onFocus: (active: boolean) => void;
  toggle: () => void; onScrub: (active: boolean) => void; pauseIdle: () => void; resumeIdle: () => void;
};

// Keep clock ticks local. The viewer owns playback intent, including whether
// to resume after a drag, going to the background or changing gallery pages.
export function VideoControls({ player, paused, silent, visible, toggle, onScrub, onFocus, onHover, pauseIdle, resumeIdle }: Props) {
  const { bottom, paddingLeft, paddingRight } = useScreen();
  const [time, setTime] = useState(() => player.currentTime);
  const [duration, setDuration] = useState(() => player.duration);
  const [muted, setMuted] = useState(() => player.muted);
  const [audio, setAudio] = useState(() => player.availableAudioTracks.length > 0);
  const width = useRef(0);
  const dragging = useRef(false);
  const sound = audio && !silent;
  const seekable = visible && Number.isFinite(duration) && duration > 0;
  const fraction = duration > 0 && Number.isFinite(time) ? Math.min(1, Math.max(0, time / duration)) : 0;

  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (!dragging.current) setTime(currentTime);
  });
  useEventListener(player, 'mutedChange', event => setMuted(event.muted));
  useEventListener(player, 'availableAudioTracksChange', event => setAudio(event.availableAudioTracks.length > 0));
  useEventListener(player, 'sourceLoad', event => {
    setDuration(event.duration);
    setAudio(event.availableAudioTracks.length > 0);
  });
  useLayoutEffect(() => {
    // A cached file may load between render and listener registration.
    const refresh = () => {
      setDuration(player.duration);
      setAudio(player.availableAudioTracks.length > 0);
      setMuted(player.muted);
      if (!dragging.current) setTime(player.currentTime);
    };
    const sub = player.addListener('statusChange', refresh);
    watchTime(player, visible);
    refresh();
    return () => {
      sub.remove();
      watchTime(player, false);
      if (dragging.current) setScrubMode(player, false);
      dragging.current = false;
    };
  }, [player, visible]);

  function seek(seconds: number) {
    if (!seekable || !Number.isFinite(seconds)) return;
    const target = Math.max(0, Math.min(duration, seconds));
    seekTo(player, target);
    setTime(target);
  }
  function track(x: number) {
    if (dragging.current && width.current > 0) seek(duration * x / width.current);
  }
  function begin(x: number) {
    pauseIdle();
    dragging.current = true;
    onScrub(true);
    setScrubMode(player, true);
    track(x);
  }
  function finish() {
    if (!dragging.current) return;
    dragging.current = false;
    setScrubMode(player, false);
    onScrub(false);
    resumeIdle();
  }
  const pan = usePanGesture({
    enabled: Platform.OS === 'android' && seekable, minDistance: 0, maxPointers: 1, runOnJS: true,
    onBegin: event => begin(event.x), onUpdate: event => track(event.x), onFinalize: () => finish(),
  });
  const buttons = {
    accessibilityRole: 'button' as const, onFocus: () => onFocus(true), onBlur: () => onFocus(false),
    style: ({ pressed }: { pressed: boolean }) => [s.button, pressed && s.pressed],
  };
  const elapsed = videoTime(time);
  const total = videoTime(duration > 0 ? duration : NaN);
  const seekBar = <View testID="video-seek" accessible accessibilityRole="adjustable" accessibilityLabel="Video position"
    accessibilityValue={{ text: elapsed + ' of ' + total }} accessibilityState={{ disabled: !seekable }}
    accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
    onAccessibilityAction={({ nativeEvent }) => {
      if (nativeEvent.actionName === 'increment') seek(time + videoSeekStep);
      if (nativeEvent.actionName === 'decrement') seek(time - videoSeekStep);
      resumeIdle();
    }}
    style={s.seek} onLayout={event => { width.current = event.nativeEvent.layout.width; }}
    {...(Platform.OS !== 'android' && {
      onStartShouldSetResponder: () => seekable,
      onResponderGrant: event => begin(event.nativeEvent.locationX),
      onResponderMove: event => track(event.nativeEvent.locationX),
      onResponderRelease: finish, onResponderTerminate: finish,
    })}>
    <View pointerEvents="none" style={s.track}>
      <View style={[s.fill, { width: `${fraction * 100}%` }]} />
      <View style={[s.thumb, { left: `${fraction * 100}%` }]} />
    </View>
  </View>;
  return <View pointerEvents="box-none" style={[s.dock, {
    bottom: Math.max(bottom + 8, 24), left: paddingLeft + 16, right: paddingRight + 16,
  }]}>
    {/* Pressable delays onPressOut until after Play, when its stale paused
        callback would cancel the new idle timer. Use the touch lifetime. */}
    <View style={s.bar} testID="video-controls"
      onTouchStart={pauseIdle} onTouchEnd={resumeIdle} onTouchCancel={resumeIdle}
      onPointerEnter={event => { if (event.nativeEvent.pointerType === 'mouse') onHover(true); }}
      onPointerLeave={event => { if (event.nativeEvent.pointerType === 'mouse') onHover(false); }}>
      {Platform.OS === 'ios' && <ControlSurface radius={26} dark fallback={colorsById.mocha.panel} />}
      <Pressable {...buttons} disabled={!visible} testID="video-play" accessibilityLabel={paused ? 'Play video' : 'Pause video'}
        onPress={toggle}>
        <SymbolView name={paused ? 'play.fill' : 'pause.fill'} size={20} tintColor={cameraControl.ink} />
      </Pressable>
      <Text style={s.clock} numberOfLines={1} maxFontSizeMultiplier={1.2} adjustsFontSizeToFit accessible={false}>{elapsed}</Text>
      {Platform.OS === 'android' ? <GestureDetector gesture={pan}>{seekBar}</GestureDetector> : seekBar}
      <Text style={s.clock} numberOfLines={1} maxFontSizeMultiplier={1.2} adjustsFontSizeToFit accessible={false}>{total}</Text>
      <Pressable {...buttons} testID="video-audio" disabled={!visible || !sound}
        accessibilityLabel={!sound ? 'No audio' : muted ? 'Unmute video' : 'Mute video'} onPress={() => {
          setSound(player, muted);
          resumeIdle();
        }}>
        <SymbolView name={sound && !muted ? 'speaker.wave.2.fill' : 'speaker.slash.fill'} size={20}
          tintColor={sound ? cameraControl.ink : mediaControl.ink + '80'} />
      </Pressable>
    </View>
  </View>;
}

function watchTime(player: VideoPlayer, active: boolean) {
  player.timeUpdateEventInterval = active ? 0.1 : 0;
}

function setSound(player: VideoPlayer, enabled: boolean) {
  player.muted = !enabled;
  player.audioMixingMode = enabled ? 'auto' : 'mixWithOthers';
}

function seekTo(player: VideoPlayer, seconds: number) {
  player.currentTime = seconds;
}

// Expo coalesces seeks on iOS and optimizes the decoder on Android. Android
// suppresses playback until this mode is turned off, even on cancellation.
function setScrubMode(player: VideoPlayer, active: boolean) {
  player.scrubbingModeOptions = { scrubbingModeEnabled: active };
}

const s = StyleSheet.create({
  dock: { position: 'absolute', alignItems: 'center' },
  bar: { width: '100%', maxWidth: 640, flexDirection: 'row', alignItems: 'center', height: 52,
    borderRadius: 26, paddingHorizontal: 4, ...(Platform.OS !== 'ios' && {
      backgroundColor: mediaControl.fill, borderColor: mediaControl.ink + '29', borderWidth: StyleSheet.hairlineWidth,
    }) },
  button: { width: actionSize, height: actionSize, justifyContent: 'center', alignItems: 'center' },
  pressed: { opacity: 0.55 },
  clock: { fontSize: 13, fontWeight: '500', fontVariant: ['tabular-nums'], color: cameraControl.ink, flexShrink: 1 },
  seek: { flex: 1, minWidth: 56, height: actionSize, justifyContent: 'center', marginHorizontal: 12 },
  track: { height: 4, borderRadius: 2, backgroundColor: mediaControl.ink + '52', justifyContent: 'center' },
  fill: { height: 4, borderRadius: 2, backgroundColor: cameraControl.ink },
  thumb: { position: 'absolute', marginLeft: -6, width: 12, height: 12, borderRadius: 6, backgroundColor: cameraControl.ink },
});
