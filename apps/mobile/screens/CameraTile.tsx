import { requireNativeModule } from 'expo';
import { Camera, CameraView, type CameraMode, type CameraType, useCameraPermissions } from 'expo-camera';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { useVideoPlayer, type VideoThumbnail, VideoView } from 'expo-video';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { DraftMedia } from '../draftMedia';
import { releaseDraftSource, supportsDraftExport } from '../mobileMediaExport';
import { showAlert } from '../showAlert';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { CallAudio } from './CallAudio';
import type { PickEvent } from './PhotoTray';
import { NodeRouteMarker } from './Screen';
import { SymbolView } from './symbols';
import { cameraControl, mediaControl, useTheme } from './theme';

type Capture = { uri: string; video: boolean };
type LensState = 'starting' | 'ready' | 'failed';
type Props = { enabled: boolean; videos: boolean; onPick: (event: PickEvent) => void; onDone: () => void };
const actions = requireNativeModule<{
  prepareCameraCapture(uri: string, video: boolean): Promise<DraftMedia | null>;
}>('PepperActions');
const clipSeconds = 15;

function discard(uri: string) {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch { /* The native converter may already have removed the original. */ }
}

// A tablet may only have a front camera. Try it once if the default
// lens cannot open, even if the user tapped during preview warm-up.
function useLens(active: boolean, initial: CameraType = 'back') {
  const [facing, setFacing] = useState(initial);
  const [lens, setLens] = useState<LensState>('starting');
  if (!active && lens !== 'starting') setLens('starting');
  else if (active && lens === 'failed' && facing === 'back') {
    setFacing('front');
    setLens('starting');
  }
  return { facing, setFacing, lens, setLens };
}

// Expo unbinds every CameraX use case when a CameraView is destroyed.
// Wait for the replacement surface's native layout before binding its lens,
// including when returning from the modal, flipping or changing modes.
function Lens({ style, state, setState, ...props }: React.ComponentPropsWithRef<typeof CameraView> & {
  state: LensState; setState: (state: LensState) => void;
}) {
  const [laidOut, setLaidOut] = useState(false);
  useEffect(() => {
    if (!laidOut || state !== 'starting') return;
    // CameraX can remain pending without emitting an Expo mount error.
    const timer = setTimeout(() => setState('failed'), 7000);
    return () => clearTimeout(timer);
  }, [laidOut, state, setState]);
  return <View collapsable={false} style={style} onLayout={() => setLaidOut(true)}>
    {laidOut && <CameraView {...props} style={StyleSheet.absoluteFill}
      onCameraReady={() => setState('ready')} onMountError={() => setState('failed')} />}
  </View>;
}

// Android's embedded picker is an OS-owned surface. Keep the live view
// beside it so neither the shutter nor the grid steals the other's taps.
export function CameraTile({ enabled, videos, onPick, onDone }: Props) {
  const { color } = useTheme();
  const [permission, request, refresh] = useCameraPermissions({ get: false });
  const [active, setActive] = useState(false);
  const [open, setOpen] = useState(false);
  const { facing, lens, setLens } = useLens(enabled && active && !open);
  const asking = useRef(false);
  useFocusEffect(useCallback(() => {
    function update(state: string | null | undefined) {
      setActive(state === 'active');
      if (state === 'active') void refresh().catch(() => setLens('failed'));
    }
    update(AppState.currentState);
    const sub = AppState.addEventListener('change', update);
    return () => {
      sub.remove();
      setActive(false);
      setOpen(false);
    };
  }, [refresh, setLens]));

  async function enter() {
    if (asking.current || !enabled || !active) return;
    asking.current = true;
    try {
      if (permission?.granted || (await request()).granted) {
        setLens('starting');
        setOpen(true);
      } else {
        showAlert('Camera access is off', 'Allow camera access in Settings to take photos and videos.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Settings', onPress: () => void Linking.openSettings().catch(() => {}) },
        ]);
      }
    } catch { showAlert('Camera unavailable'); }
    finally { asking.current = false; }
  }

  const live = enabled && active && permission?.granted && !open && lens !== 'failed';
  const ready = live && lens === 'ready';
  return (
    <View style={[styles.tile, { backgroundColor: color.panel }]}>
      {live && <Lens key={facing} facing={facing} style={StyleSheet.absoluteFill} mute state={lens} setState={setLens} />}
      <Pressable accessibilityRole="button" accessibilityLabel="Camera" disabled={!enabled} testID="camera-tile"
        onPress={enter} style={[StyleSheet.absoluteFill, styles.center]}>
        <View style={[styles.glyph, ready && styles.liveGlyph]}>
          <SymbolView name="camera.fill" size={ready ? 18 : 28} tintColor={ready ? cameraControl.ink : color.primary} />
        </View>
      </Pressable>
      {open && enabled && <CaptureScreen active={active} videos={videos} initial={facing} close={() => setOpen(false)}
        accept={photo => {
          const id = 'capture-' + Date.now();
          onPick({ state: 'picking', id });
          onPick({ state: 'selected', id, photo });
          setOpen(false);
          onDone();
        }} />}
    </View>
  );
}

function VideoReview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  const claimed = useContext(CallAudio);
  useLayoutEffect(() => onPrepareCallAudio(() => player.pause()), [player]);
  const [poster, setPoster] = useState<VideoThumbnail>();
  const [started, setStarted] = useState(false);
  // A paused Android player in a modal can stay black until playback starts.
  // Render a memory-only first frame over the player until the first tap.
  useEffect(() => {
    let active = true;
    const load = () => {
      if (player.status !== 'readyToPlay') return;
      sub.remove();
      void player.generateThumbnailsAsync([0], { maxWidth: 1280, maxHeight: 1280 })
        .then(([frame]) => { if (active) setPoster(frame); }).catch(() => {});
    };
    const sub = player.addListener('statusChange', load);
    load();
    return () => { active = false; sub.remove(); };
  }, [player]);
  return <View style={styles.preview}>
    <VideoView style={StyleSheet.absoluteFill} player={player} surfaceType="textureView" contentFit="contain"
      nativeControls={started && !claimed} />
    {!started && <Pressable accessibilityRole="button" accessibilityLabel="Play video" disabled={claimed}
      style={[StyleSheet.absoluteFill, styles.center]} onPress={() => { setStarted(true); player.play(); }}>
      {poster && <Image style={StyleSheet.absoluteFill} source={poster} cachePolicy="none" contentFit="contain" />}
      {!claimed && <View style={styles.play}><SymbolView name="play.fill" size={30} tintColor={cameraControl.ink} /></View>}
    </Pressable>}
  </View>;
}

function CaptureScreen({ active, videos, initial, close, accept }: {
  active: boolean; videos: boolean; initial: CameraType; close: () => void; accept: (media: DraftMedia) => void;
}) {
  const camera = useRef<CameraView>(null);
  const { facing, setFacing, lens, setLens } = useLens(active, initial);
  const [mode, setMode] = useState<CameraMode>('picture');
  const ready = lens === 'ready';
  const [review, setReview] = useState<Capture>();
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(true);
  const current = useRef<Capture | undefined>(undefined);
  const mounted = useRef(true);
  const safe = useSafeAreaInsets();
  const video = mode === 'video';
  const askingMic = useRef(false);
  useLayoutEffect(() => onPrepareCallAudio(() => {
    if (askingMic.current || (video && !review)) throw new Error('Close the camera before starting a call.');
  }), [video, review]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (current.current) discard(current.current.uri);
    };
  }, []);

  function retake() {
    if (busy || !review) return;
    if (!videos) setMode('picture');
    discard(review.uri);
    current.current = undefined;
    setReview(undefined);
    setLens('starting');
  }

  async function switchMode(next: CameraMode) {
    if (next === mode || busy) return;
    if (next === 'video') {
      if (!videos) return;
      askingMic.current = true;
      setBusy(true);
      try { setMuted(!(await Camera.requestMicrophonePermissionsAsync()).granted); }
      catch { setMuted(true); }
      finally { askingMic.current = false; setBusy(false); }
    }
    setLens('starting');
    setMode(next);
  }

  async function shoot() {
    const currentLens = camera.current;
    if (!currentLens || !ready) return;
    if (busy) {
      if (video) currentLens.stopRecording();
      return;
    }
    if (video && !videos) return;
    setBusy(true);
    setElapsed(0);
    try {
      const result = video ? await currentLens.recordAsync({ maxDuration: clipSeconds, progressUpdateInterval: 0.25 })
        : await currentLens.takePictureAsync({ quality: 0.92 });
      if (!result?.uri) throw new Error();
      if (camera.current !== currentLens || AppState.currentState !== 'active') {
        discard(result.uri);
        return;
      }
      current.current = { uri: result.uri, video };
      setReview(current.current);
    } catch {
      if (camera.current === currentLens) showAlert(video ? 'Couldn’t record video' : 'Couldn’t take photo', 'Please try again.');
    } finally { if (mounted.current) setBusy(false); }
  }

  async function useCapture() {
    if (!review || busy) return;
    setBusy(true);
    const photo = await actions.prepareCameraCapture(review.uri, review.video).catch(() => null);
    discard(review.uri);
    if (!mounted.current) {
      releaseDraftSource(photo?.source);
      return;
    }
    current.current = undefined;
    if (photo) accept(photo);
    else {
      setReview(undefined);
      setLens('starting');
      setBusy(false);
      showAlert('Couldn’t prepare attachment', 'Try capturing it again.');
    }
  }

  const recording = busy && video && !review;
  return (
    <Modal animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <View style={[styles.screen, { paddingTop: safe.top, paddingBottom: Math.max(12, safe.bottom) }]}>
        <View style={styles.bar}>
          <Pressable accessibilityRole="button" accessibilityLabel="Close camera" style={styles.button} onPress={close}>
            <SymbolView name="xmark" tintColor={cameraControl.ink} size={24} />
          </Pressable>
          {video && !review && <Text style={styles.label}>{muted ? 'Muted  ·  ' : ''}
            {recording ? '0:' + String(Math.floor(elapsed)).padStart(2, '0') + ' / ' : ''}0:{clipSeconds}</Text>}
          <View style={styles.button} />
        </View>
        {review ? review.video ? <VideoReview uri={review.uri} /> :
          <Image style={styles.preview} contentFit="contain" source={review.uri} cachePolicy="none" />
          : lens === 'failed' ? <View style={[styles.preview, styles.center]}>
            <Text style={styles.label} accessibilityRole="alert">Camera unavailable</Text>
            <Pressable accessibilityRole="button" style={styles.button} onPress={() => setLens('starting')}>
              <Text style={styles.label}>Try again</Text>
            </Pressable>
          </View>
          : active ? <Lens key={mode + facing} style={styles.preview} ref={camera} facing={facing} mode={mode}
            ratio={video ? '16:9' : '4:3'} videoQuality={supportsDraftExport ? '1080p' : '720p'}
            videoBitrate={supportsDraftExport ? 6_000_000 : 1_800_000} mute={!video || muted || !videos}
            onRecordingProgress={event => setElapsed(event.duration)}
            state={lens} setState={setLens} /> : <View style={styles.preview} />}
        {review ? <View style={[styles.bar, styles.controls]}>
          <Pressable accessibilityRole="button" disabled={busy} onPress={retake} style={styles.button}>
            <Text style={styles.label}>Retake</Text>
          </Pressable>
          {busy ? <ActivityIndicator color={cameraControl.ink} /> :
            <Pressable accessibilityRole="button" style={styles.button} onPress={useCapture}>
              <Text style={styles.label}>{review.video ? 'Use video' : 'Use photo'}</Text>
            </Pressable>}
        </View> : <>
          {videos && <View style={styles.modes}>
            {(['picture', 'video'] as const).map(item =>
              <Pressable key={item} accessibilityRole="button" accessibilityState={{ selected: mode === item }}
                disabled={busy} style={styles.button} onPress={() => switchMode(item)}>
                <Text style={[styles.label, mode !== item && styles.inactive]}>{item === 'picture' ? 'Photo' : 'Video'}</Text>
              </Pressable>)}
          </View>}
          <View style={[styles.bar, styles.controls]}>
            <View style={styles.button} />
            <Pressable accessibilityRole="button" disabled={!ready || (busy && !video)}
              accessibilityLabel={recording ? 'Stop recording' : video ? 'Record video' : 'Take photo'}
              onPress={shoot} style={[styles.shutter, !ready && styles.inactive]}>
              {busy && !video ? <ActivityIndicator color={cameraControl.ink} /> :
                <View style={[styles.inner, video && styles.red, recording && styles.stop]} />}
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} accessibilityLabel="Flip camera" style={styles.button}
              onPress={() => { setLens('starting'); setFacing(facing === 'back' ? 'front' : 'back'); }}>
              <SymbolView name="arrow.triangle.2.circlepath.camera" tintColor={cameraControl.ink} size={26} />
            </Pressable>
          </View>
        </>}
      </View>
      <NodeRouteMarker />
    </Modal>
  );
}

const styles = StyleSheet.create({
  tile: { flex: 1, borderRadius: 16, overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center' },
  glyph: { padding: 6, borderRadius: 20 },
  liveGlyph: { position: 'absolute', bottom: 8, left: 8, backgroundColor: mediaControl.fill },
  screen: { flex: 1, backgroundColor: cameraControl.backdrop },
  preview: { flex: 1, width: '100%' },
  play: { backgroundColor: mediaControl.fill, borderRadius: 28, padding: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14 },
  modes: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 16 },
  controls: { minHeight: 100, paddingHorizontal: 24 },
  button: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  label: { color: cameraControl.ink, fontWeight: '600', fontSize: 16, fontVariant: ['tabular-nums'] },
  inactive: { opacity: 0.5 },
  shutter: { borderRadius: 40, width: 76, height: 76, borderWidth: 3, borderColor: cameraControl.ink, alignItems: 'center', justifyContent: 'center' },
  inner: { width: 62, height: 62, borderRadius: 31, backgroundColor: cameraControl.ink },
  red: { backgroundColor: cameraControl.recording },
  stop: { width: 30, height: 30, borderRadius: 6 },
});
