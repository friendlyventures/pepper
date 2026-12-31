import { useEventListener } from 'expo';
import type { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { useFocusEffect } from 'expo-router';
import { createVideoPlayer, useVideoPlayer, VideoView, type VideoPlayer, type VideoThumbnail } from 'expo-video';
import { createContext, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { useChat } from '../chatContext';
import { onPrepareCallAudio } from '../prepareCallAudio';
import { DeletingClip } from './MessageDust';
import { CallAudio } from './CallAudio';
import { hdrPlaybackClip } from '../hdrPlayback';
import { canPreloadMedia, galleryKey } from '../mediaGallery';
import { VideoBadge, useVideoBadge } from './VideoBadge';
import { motionVideoBase64 } from '../motionPhoto';
import { useMediaSource } from '../useMediaSource';
import { deferredVideo } from '../receivedVideo';
import { cachedClip, playClip, type ClipLease } from '../clipReplay';
import { removeClip, temporaryClip } from '../receivedVideoFile';
import { MediaCopyActions, type MediaCorners, MessagePhoto, type PhotoJoins, type PreviewCache, photoSize, useMediaAnchor } from '../MessagePhoto';
import type { Message } from '../model';
import { SymbolView } from './symbols';
import { MotionBadge } from './MotionBadge';
import { DownloadProgress } from '../TransferProgress';
import { mediaControl, useTheme } from './theme';

export const ClipPosters = createContext<PreviewCache<VideoThumbnail> | null>(null);
export const ClipVisibility = createContext<ReadonlySet<string>>(new Set());

export function TranscriptMedia(props: PhotoJoins & { message: Message; corners: MediaCorners; width: number; fillWidth?: boolean }) {
  const { image } = props.message;
  const key = galleryKey(props.message);
  // Expo Image refits the same URI when the split view grows, keeping
  // the old frame while it loads more pixels.
  if (!image?.kind) return (
    <MessagePhoto key={key} {...props} renderImage={(uri, failed, thumbnail, preview) => (
      <View collapsable={false} ref={thumbnail} style={StyleSheet.absoluteFill}>
        <Image source={uri} contentFit="cover" cachePolicy="memory" style={StyleSheet.absoluteFill}
          placeholder={preview && 'data:image/jpeg;base64,' + preview} placeholderContentFit="cover"
          accessible={false} onError={failed} />
        {!!image?.motionSize && <MotionBadge />}
      </View>
    )} />
  );
  return <Clip key={key} identity={key} corners={props.corners} message={props.message} gif={image.kind === 'gif'}
    size={photoSize(image, props.width, props.fillWidth)} />;
}

// A panorama can be only 44pt tall. Dock play opposite the reactions.
export function shortVideo(message: Message, size: { width: number; height: number }) {
  return message.image?.kind === 'video' && !message.body && size.height < 130 && size.width >= 84;
}

function Clip({ identity, corners, message, gif, size }: {
  identity: string; corners: MediaCorners; message: Message; gif: boolean; size: { width: number; height: number };
}) {
  const { color } = useTheme();
  const poster = useContext(ClipPosters)?.get(identity);
  const visible = useContext(ClipVisibility).has(identity);
  const { viewer, thumbnail, hidden } = useMediaAnchor(message, corners);
  const expanded = viewer?.origin === thumbnail;
  const copyActions = useContext(MediaCopyActions);
  const compact = shortVideo(message, size) || (size.height < 110 && size.width >= 84);
  const [focused, setFocused] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [failed, setFailed] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => sub.remove();
  }, []);

  const badge = useVideoBadge(message, visible && foreground && focused && !viewer?.viewing);

  // Only visible clips get native players, temporary files or a place in
  // the media download queue, even when FlatList keeps other rows mounted.
  return (
    <View ref={thumbnail} collapsable={false} style={[s.clip, size, { backgroundColor: color.panel, opacity: hidden ? 0 : 1 }]}>
      {deferredVideo(message) ?
        <Pressable accessibilityRole="button" accessibilityLabel={badge ? `Play video, ${badge}` : 'Play video'}
          {...copyActions} testID="message-video" style={s.player} onPress={() => viewer?.present({ message, thumbnail, corners })}>
          {poster ? <Poster frame={poster} /> : visible && foreground && focused && !viewer?.viewing &&
            <DeferredPoster message={message} />}
          <View style={[s.play, compact && s.shortPlay]}>
            <SymbolView name="play.fill" tintColor={mediaControl.ink} size={compact ? 15 : 22} />
          </View>
        </Pressable>
        : failed ? <Pressable accessibilityRole="button" onPress={() => setFailed(false)}>
        <Text style={{ color: color.primary }}>Retry</Text>
      </Pressable>
        : expanded || (visible && foreground && focused) ?
          <LocalClip message={message} width={size.width} poster={poster} fail={() => setFailed(true)}>
            {uri => <Playback uri={uri} identity={identity} gif={gif} compact={compact} badge={badge} viewing={!!viewer?.viewing}
              fail={() => setFailed(true)} open={startTime => viewer?.present({ message, thumbnail, corners, uri, startTime })} />}
          </LocalClip> : poster && <Poster frame={poster} blurred />}
      {!failed && <VideoBadge label={badge} compact={compact} />}
    </View>
  );
}

const prefix = 'data:video/mp4;base64,';

function LocalClip({ message, width, poster, fail, children }: {
  message: Message; width?: number; poster?: VideoThumbnail; fail: () => void; children: (uri: string) => React.ReactNode;
}) {
  const { loadImage } = useChat();
  const uri = useTemporaryClip(async active => {
    const data = await loadImage?.(message, active);
    return data?.startsWith(prefix) ? data.slice(prefix.length) : undefined;
  }, fail);
  return uri ? children(uri) : <>
    {poster && <Poster frame={poster} blurred />}
    <DownloadProgress message={message} width={width} />
  </>;
}

function useTemporaryClip(read: (active: () => boolean) => Promise<string | undefined> | string, fail: () => void,
  previewUri?: string, replay?: () => ClipLease | undefined) {
  const borrow = useEffectEvent(() => replay?.());
  const [uri, setUri] = useState<string>();
  const load = useEffectEvent(read);
  const report = useEffectEvent(fail);
  useEffect(() => {
    // The draft owns this private video until it is removed or sent.
    if (previewUri) return;
    let active = true;
    let file: File | undefined;
    const lease = borrow();
    const remove = () => lease ? lease.release() : removeClip(file);
    void (async () => {
      if (lease) {
        if (active) setUri(lease.file.uri);
        return;
      }
      const data = await load(() => active);
      if (!active) return;
      if (!data) throw new Error('Missing video');
      file = temporaryClip();
      await file.write(data, { encoding: 'base64' });
      if (active) setUri(file.uri);
      else remove();
    })().catch(() => {
      if (active) report();
      else remove();
    });
    return () => { active = false; remove(); };
  }, [previewUri]);
  return previewUri ?? uri;
}

export function DraftGif({ data, poster }: { data: string; poster: string }) {
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const animate = !reduced && !failed;
  return <>
    {animate && <DraftLoop data={data} fail={() => setFailed(true)} onReady={() => setReady(true)} />}
    {(!animate || !ready) && <Image source={poster} style={StyleSheet.absoluteFill} contentFit="cover" />}
  </>;
}

function DraftLoop({ data, fail, onReady }: { data: string; fail: () => void; onReady: () => void }) {
  const uri = useTemporaryClip(() => data, fail);
  return uri ? <ClipSurface uri={uri} gif playing contentFit="cover" onEnd={() => {}} onReady={onReady} fail={fail} /> : null;
}

function Poster({ frame, blurred = false, contain }: { frame: VideoThumbnail; blurred?: boolean; contain?: boolean }) {
  return <Image source={frame} style={StyleSheet.absoluteFill} contentFit={contain ? 'contain' : 'cover'}
    blurRadius={blurred ? 8 : 0} pointerEvents="none" />;
}

// Only visible grid cells mount this component. Keep the tile's own press
// target and lightbox anchor while reusing transcript playback for GIFs.
export function ClipThumbnail({ message, focused, viewing }: {
  message: Message; focused: boolean; viewing: boolean;
}) {
  const reduced = useReducedMotion();
  const [failure, setFailure] = useState<'data' | 'player'>();
  const identity = galleryKey(message);
  const poster = useContext(ClipPosters)?.get(identity);
  const { color } = useTheme();
  if (deferredVideo(message)) return poster ? <Poster frame={poster} /> :
    focused && !viewing && <DeferredPoster message={message} />;
  if (failure === 'data') return <SymbolView name="video" size={24} tintColor={color.muted} />;
  if (message.image?.kind !== 'gif' || reduced || failure === 'player') return <ClipStill message={message} />;
  if (!focused) return poster && <Poster frame={poster} />;
  return <LocalClip message={message} poster={poster} fail={() => setFailure('data')}>
    {uri => <Playback uri={uri} identity={identity} gif compact={false} viewing={viewing}
      fail={() => setFailure('player')} />}
  </LocalClip>;
}

// A single keyframe uses the same native poster decoder as small videos.
// A fully cached replay is preferable, including when the device is offline.
function DeferredPoster({ message, contain }: { message: Message; contain?: boolean }) {
  const cache = useContext(ClipPosters);
  const { connection, conservePrefetch } = useChat();
  const key = galleryKey(message);
  const [frame, setFrame] = useState<VideoThumbnail>();
  if (frame) return <Poster frame={frame} contain={contain} />;
  const attempt = [connection, conservePrefetch, message.status === 'queued'].join(':');
  return <PreviewFrame key={attempt} message={message} onFrame={still => {
    if (still) {
      cache?.put(key, still);
      setFrame(still);
    }
  }} />;
}

function PreviewFrame({ message, onFrame }: {
  message: Message;
  onFrame: (frame: VideoThumbnail | null) => void;
}) {
  const { loadVideo, loadVideoPreview, videoDurations } = useChat();
  const replay = useRef<string>(undefined);
  const uri = useTemporaryClip(async active => {
    const data = await loadVideoPreview?.(message, active);
    return data?.startsWith(prefix) ? data.slice(prefix.length) : undefined;
  }, () => onFrame(null), undefined, () => {
    const lease = cachedClip(message, loadVideo);
    replay.current = lease?.file.uri;
    return lease;
  });
  return uri ? <ExtractPoster uri={uri} onFrame={(frame, seconds) => {
    // Sparse previews are single-frame movies. Only a full replay has a real clock.
    if (seconds && replay.current === uri) videoDurations?.set(message, seconds);
    onFrame(frame);
  }} quiet /> : null;
}

function ClipStill({ message }: { message: Message }) {
  const { color } = useTheme();
  const cache = useContext(ClipPosters);
  const key = galleryKey(message);
  const cached = cache?.get(key);
  const [frame, setFrame] = useState<VideoThumbnail | null | undefined>(() =>
    cached && Math.max(cached.width, cached.height) > 48 ? cached : undefined);
  if (frame === null) return <SymbolView name="video" size={24} tintColor={color.muted} />;
  if (frame) return <Poster frame={frame} />;
  return <LocalClip message={message} poster={cached} fail={() => setFrame(null)}>
    {uri => <ExtractPoster uri={uri} poster={cached} onFrame={still => {
      if (still) cache?.put(key, still);
      setFrame(still);
    }} />}
  </LocalClip>;
}

// Downloads and file writes can overlap. Only queue decoding, so a slow
// network request can't block another tile and no base64 payloads wait here.
let extraction = Promise.resolve();
function ExtractPoster({ uri, poster, onFrame, quiet }: {
  quiet?: boolean;
  uri: string; poster?: VideoThumbnail; onFrame: (frame: VideoThumbnail | null, seconds?: number) => void;
}) {
  const ready = useEffectEvent(onFrame);
  useEffect(() => {
    let active = true;
    let cancelWait: (() => void) | undefined;
    extraction = extraction.then(async () => {
      if (!active) return;
      const player = createVideoPlayer(null);
      try {
        await player.replaceAsync(uri);
        if (!active) return;
        // Expo iOS resolves replaceAsync before the main queue installs the
        // AVPlayerItem. Asking for an image then silently returns no frames.
        if (Platform.OS === 'ios') {
          const loaded = await new Promise<boolean>(resolve => {
            function check(status: VideoPlayer['status']) {
              if (status !== 'readyToPlay' && status !== 'error') return;
              clearTimeout(timeout);
              sub.remove();
              cancelWait = undefined;
              resolve(status === 'readyToPlay');
            }
            const sub = player.addListener('statusChange', event => check(event.status));
            cancelWait = () => check('error');
            const timeout = setTimeout(cancelWait, 5000);
            check(player.status);
          });
          if (!active) return;
          if (!loaded) return ready(null);
        }
        const [still] = await player.generateThumbnailsAsync([0], { maxWidth: 320, maxHeight: 320 });
        if (active) ready(still ?? null, player.duration);
      } finally { player.release(); }
    }).catch(() => { if (active) ready(null); });
    return () => { active = false; cancelWait?.(); };
  }, [uri]);
  return poster ? <Poster frame={poster} /> : !quiet && <ActivityIndicator color={mediaControl.ink} />;
}

// Cache a native frame, never a running player. Keep the paused Android
// poster sharp because TextureView can lose its frame during list updates.
function usePoster(player: VideoPlayer, identity: string | undefined, ready: boolean, sharp: boolean) {
  const cache = useContext(ClipPosters);
  const [frame, setFrame] = useState(() => identity ? cache?.get(identity) : undefined);
  useEffect(() => {
    if (!identity || !ready || frame || !cache) return;
    let active = true;
    // Some native shared-image paths skip blur transforms. A tiny frame
    // also gives a soft preview there, without another image conversion.
    const size = sharp ? 512 : 48;
    void player.generateThumbnailsAsync([0], { maxWidth: size, maxHeight: size }).then(([first]) => {
      if (active && first) {
        cache.put(identity, first);
        setFrame(first);
      }
    }).catch(() => { /* The video surface remains available. */ });
    return () => { active = false; };
  }, [cache, frame, identity, player, ready, sharp]);
  return frame;
}

function useClipPlayer(uri: string, loop: boolean, startTime = 0, previewMuted = false) {
  return useVideoPlayer(uri, player => {
    if (startTime > 0) player.currentTime = startTime;
    player.loop = loop;
    player.muted = loop || previewMuted;
    player.audioMixingMode = loop || previewMuted ? 'mixWithOthers' : 'auto';
  });
}

// The native player pauses on background even when the same gallery page
// stays mounted. Only the surface that wants playback may resume it.
function useClipPlayback(player: VideoPlayer, shouldPlay: boolean) {
  const claimed = useContext(CallAudio);
  useLayoutEffect(() => {
    if (shouldPlay) return onPrepareCallAudio(() => player.pause());
  }, [player, shouldPlay]);
  useEffect(() => {
    if (claimed || !shouldPlay) {
      player.pause();
      return;
    }
    const sync = (state: typeof AppState.currentState) => {
      if (state === 'active') player.play();
      else player.pause();
    };
    const subscription = AppState.addEventListener('change', sync);
    sync(AppState.currentState);
    return () => subscription.remove();
  }, [player, shouldPlay, claimed]);
}

function useClipStatus(player: VideoPlayer) {
  // A local clip can finish loading or fail between render and listener
  // registration. Recheck the native snapshot after subscribing.
  const subscribe = useCallback((changed: () => void) => {
    const sub = player.addListener('statusChange', changed);
    return () => sub.remove();
  }, [player]);
  return useSyncExternalStore(subscribe, () => player.status);
}

function Playback({ uri, identity, gif, compact, badge, viewing, open, fail }: {
  uri: string; identity: string; gif: boolean; compact: boolean; badge?: string; viewing: boolean; open?: (startTime: number) => void; fail: () => void;
}) {
  const reduced = useReducedMotion();
  const player = useClipPlayer(uri, gif);
  const copyActions = useContext(MediaCopyActions);
  const status = useClipStatus(player);
  // TextureView pixels are missing from Android's software snapshots.
  // Hold the existing poster in front while deletion is being confirmed.
  const deleting = useContext(DeletingClip);
  const sharp = Platform.OS === 'android' && (!gif || reduced || deleting);
  const poster = usePoster(player, identity, status === 'readyToPlay', sharp);
  const [rendered, setRendered] = useState(false);
  useEffect(() => { if (status === 'error') fail(); }, [status, fail]);
  useClipPlayback(player, gif && !reduced && !viewing);

  const surface = (
    <>
      <VideoView style={StyleSheet.absoluteFill} player={player} nativeControls={false} allowsVideoFrameAnalysis={false}
        pointerEvents="none" onFirstFrameRender={() => setRendered(true)} contentFit="cover" surfaceType="textureView" />
      {poster && (!rendered || sharp) && <Poster frame={poster} blurred={!sharp} />}
      {!poster && status !== 'readyToPlay' ? <ActivityIndicator color={mediaControl.ink} style={s.loading} /> : !gif &&
        <View style={[s.play, compact && s.shortPlay]}><SymbolView name="play.fill" tintColor={mediaControl.ink} size={compact ? 15 : 22} /></View>}
    </>
  );
  if (!open) return surface;
  return <Pressable accessibilityRole="button" accessibilityLabel={gif ? 'Open GIF' : badge ? `Play video, ${badge}` : 'Play video'} {...copyActions}
    testID="message-video" onPress={() => open(player.currentTime)} style={s.player}>{surface}</Pressable>;
}

export function DraftClip({ image, poster, previewUri, previewMuted, ...playback }: ClipPage & {
  image: import('../model').ChatImage; poster: string; previewUri?: string; previewMuted?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const uri = useTemporaryClip(() => image.jpeg, () => setFailed(true), previewUri);
  return <>
    {uri && !failed && <ClipSurface {...playback} uri={uri} gif={image.kind === 'gif'} previewMuted={previewMuted}
      fail={() => setFailed(true)} onReady={() => { setReady(true); playback.onReady(); }} />}
    {(!ready || failed) && <Image style={StyleSheet.absoluteFill} source={poster} contentFit="contain"
      onLoad={playback.onReady} pointerEvents="none" />}
  </>;
}

export type MotionPlayback = {
  sound: boolean;
  onAudio: () => void;
  onEnd: () => void;
  fail: () => void;
};

// Mounted by an explicit viewer action only. Keep the original still visible
// until the first frame, then restore it by unmounting the temporary movie.
export function MotionClip({ source, length, playback, onFrame }: {
  source: string; length: number; playback: MotionPlayback; onFrame: () => void;
}) {
  const uri = useTemporaryClip(async () => {
    const prefix = 'data:image/jpeg;base64,';
    if (!source.startsWith(prefix)) return;
    return motionVideoBase64(source.slice(prefix.length), length);
  }, playback.fail);
  return uri ? <MotionSurface uri={uri} {...playback} onFrame={onFrame} /> : null;
}

function MotionSurface({ uri, sound, onAudio, onEnd, fail, onFrame }: MotionPlayback & { uri: string; onFrame: () => void }) {
  const player = useClipPlayer(uri, false, 0, !sound);
  const status = useClipStatus(player);
  useEventListener(player, 'playToEnd', onEnd);
  useEventListener(player, 'availableAudioTracksChange', ({ availableAudioTracks }) => {
    if (availableAudioTracks.length) onAudio();
  });
  const reportAudio = useEffectEvent(onAudio);
  const reportFailure = useEffectEvent(fail);
  useEffect(() => {
    if (status === 'error') reportFailure();
    if (status === 'readyToPlay' && player.availableAudioTracks.length) reportAudio();
  }, [player, status]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability -- Expo's native audio setters.
    player.muted = !sound;
    player.audioMixingMode = sound ? 'auto' : 'mixWithOthers';
  }, [player, sound]);
  useClipPlayback(player, true);
  return <VideoView pointerEvents="none" player={player} nativeControls={false} allowsVideoFrameAnalysis={false}
    surfaceType="textureView" contentFit="cover" onFirstFrameRender={onFrame} style={StyleSheet.absoluteFill} />;
}

type ClipPage = {
  playing: boolean; onEnd: () => void; onReady: () => void;
  connectControls?: (player: VideoPlayer) => () => void;
};

type FrameState = 'preparing' | 'covered' | 'visible' | undefined;

type SurfaceProps = ClipPage & {
  onFrameState?: (state: FrameState) => void;
  uri: string; gif: boolean; startTime?: number; previewMuted?: boolean; fail: (time?: number) => void;
  contentFit?: 'cover' | 'contain'; hdr?: boolean; loop?: boolean; galleryMessage?: Message; current?: boolean;
};

export function ClipSurface({ uri, gif, loop = gif, startTime, previewMuted, playing, onEnd, onReady, fail, contentFit = 'contain', hdr, galleryMessage, current = true, onFrameState, connectControls }: SurfaceProps) {
  const { videoDurations } = useChat();
  const player = useClipPlayer(uri, loop, startTime, previewMuted);
  // The controls belong to the viewer, outside the zooming/paging surface.
  // Drop their binding before Expo releases or replaces this decoder.
  useLayoutEffect(() => connectControls?.(player), [connectControls, player]);
  const status = useClipStatus(player);
  const [rendered, setRendered] = useState(false);
  useEffect(() => {
    if (status === 'readyToPlay' && galleryMessage?.image?.kind === 'video' && !videoDurations?.get(galleryMessage)) {
      videoDurations?.set(galleryMessage, player.duration);
    }
  }, [galleryMessage, player, status, videoDurations]);
  const poster = usePoster(player, galleryMessage && galleryKey(galleryMessage),
    status === 'readyToPlay' && (playing || (Platform.OS === 'android' && !current && !gif)), true);
  // A paused Android texture can report its first frame while still black offscreen.
  // Keep the cached cover through the first swipe, never over a paused playback position.
  const [awaitingSelection, setAwaitingSelection] = useState(
    Platform.OS === 'android' && !current && !gif && !startTime && !galleryMessage?.image?.hdrSize,
  );
  if (awaitingSelection && current) setAwaitingSelection(false);
  useLayoutEffect(() => {
    onFrameState?.(awaitingSelection && poster ? 'covered' : rendered ? 'visible' : 'preparing');
    return () => onFrameState?.(undefined);
  }, [onFrameState, rendered, awaitingSelection, poster]);
  useEventListener(player, 'playToEnd', () => {
    if (!player.loop) {
      // eslint-disable-next-line react-hooks/immutability -- Expo's native seek setter.
      player.currentTime = 0;
      onEnd();
    }
  });
  useEffect(() => {
    if (status === 'error') fail(player.currentTime);
  }, [status, fail, player]);
  useClipPlayback(player, playing);
  return <VideoView onFirstFrameRender={() => { setRendered(true); onReady(); }}
    style={StyleSheet.absoluteFill} player={player} nativeControls={false}
    allowsVideoFrameAnalysis={false} pointerEvents="none" contentFit={contentFit}
    surfaceType={hdr ? 'surfaceView' : 'textureView'} />;
}

// The transcript, neighboring pages and older native builds use the AVC movie.
// Android needs a SurfaceView to keep HLG pixels out of the SDR texture path.
function PairedVideo({ image, ...props }: SurfaceProps & { image: Message['image'] }) {
  const [choice, setChoice] = useState<{ hdr?: File; resume?: number }>();
  const [rendered, setRendered] = useState(false);
  const prepare = useEffectEvent((active: () => boolean) => hdrPlaybackClip(props.uri, image, active));
  useEffect(() => {
    let active = true;
    let clip: File | undefined;
    void prepare(() => active).then(file => {
      if (!active) return removeClip(file);
      clip = file;
      setChoice({ hdr: file });
    });
    return () => { active = false; removeClip(clip); };
  }, []);
  const hdr = choice?.hdr;
  useEffect(() => {
    if (!hdr || rendered || !props.playing) return;
    // Some decoders accept the track but never deliver a frame.
    const timer = setTimeout(() => setChoice({}), 4000);
    return () => clearTimeout(timer);
  }, [hdr, rendered, props.playing]);
  if (!choice) return null;
  if (!hdr) return <ClipSurface {...props} startTime={choice.resume ?? props.startTime} />;
  return <ClipSurface key="hlg" {...props} hdr uri={hdr.uri}
    onReady={() => { setRendered(true); props.onReady(); }}
    fail={time => setChoice({ resume: time })} />;
}

function gallerySurface(message: Message, current: boolean, props: SurfaceProps) {
  return current && message.image?.kind === 'video' && message.image.hdrSize
    ? <PairedVideo key={props.uri} image={message.image} galleryMessage={message} {...props} />
    : <ClipSurface galleryMessage={message} current={current} {...props} />;
}

// Borrow only the file. The transcript keeps its own paused surface so
// there is a decoded frame underneath the animation in both directions.
export function GalleryClip({ message, uri, startTime, current = true, ...playback }: ClipPage & {
  message: Message; uri?: string; startTime?: number; current?: boolean;
}) {
  const { color } = useTheme();
  const [failed, setFailed] = useState<'preload' | 'playback'>();
  const [frame, setFrame] = useState<FrameState>();
  const [retry, setRetry] = useState(false);
  const { connection, nodePath, conservePrefetch } = useChat();
  const borrowed = retry ? undefined : uri;
  const inline = !borrowed && !deferredVideo(message);
  const preload = !conservePrefetch && canPreloadMedia(message, connection === 'online' ? nodePath : undefined);
  const { source, retry: retryDownload } = useMediaSource(message, inline && (current || preload ? true : 'cached'));
  const [wasCurrent, setWasCurrent] = useState(current);
  if (wasCurrent !== current) {
    setWasCurrent(current);
    if (current && source === null) retryDownload();
  }
  const props = { ...playback, gif: message.image?.kind === 'gif', onFrameState: setFrame,
    fail: () => { setFailed(current ? 'playback' : 'preload'); playback.onReady(); } };
  // Allow one fresh playback attempt if the offscreen file or decoder failed.
  if (failed === 'preload' && current) setFailed(undefined);
  if (current && (failed === 'playback' || source === null)) {
    return <Pressable accessibilityRole="button" onPress={source === null ? retryDownload : () => {
      setRetry(true);
      setFailed(undefined);
    }}>
      <Text style={{ color: color.primary }}>Retry</Text>
    </Pressable>;
  }
  let video = null;
  if (!failed) {
    if (borrowed) video = gallerySurface(message, current, { uri: borrowed, startTime, ...props });
    else if (deferredVideo(message)) {
      if (current || message.image.size <= 64 * 1024 * 1024) {
        video = <SelectedVideo current={current} message={message} {...props} />;
      }
    } else if (source) video = <InlineFile source={source} current={current} message={message} {...props} />;
  }
  // The page owns one cover through cache lookup, file creation and decoder
  // startup. Replacing the native image at each boundary can flash black.
  return <>
    {video}
    {frame !== 'visible' && <ClipPlaceholder message={message} loading={current && !frame} />}
  </>;
}

type GalleryVideoProps = Omit<SurfaceProps, 'uri'> & { message: Message; current: boolean };

function ClipPlaceholder({ message, loading }: { message: Message; loading?: boolean }) {
  const poster = useContext(ClipPosters)?.get(galleryKey(message));
  const { width, height } = useWindowDimensions();
  const image = message.image!;
  const fit = Math.min(width / image.width, height / image.height);
  return <>
    {poster ? <Poster frame={poster} contain /> :
      <View pointerEvents="none" style={{ position: 'absolute', width: image.width * fit, height: image.height * fit,
        backgroundColor: mediaControl.fill }} />}
    {!poster && deferredVideo(message) && <DeferredPoster message={message} contain />}
    {loading && <DownloadProgress message={message} width={240} />}
  </>;
}

function InlineFile({ source, message, current, ...props }: GalleryVideoProps & { source: string }) {
  const uri = useTemporaryClip(() => source.slice(prefix.length), props.fail);
  return uri ? gallerySurface(message, current, { uri, ...props }) : null;
}

// Hold the file while the page is mounted. Leaving the page cancels an
// unfinished download, but releases a completed movie back to the cache.
function SelectedVideo({ message, current, ...props }: GalleryVideoProps) {
  const { loadVideo } = useChat();
  // Deleting unrelated media replaces the poster cache and download
  // function. The replay lookup stays scoped to the signed-in device.
  const owner = loadVideo?.replayToken ?? loadVideo;
  const held = useRef<ClipLease | undefined>(undefined);
  const [source, setSource] = useState<{ uri: string; invalidate: () => void; owner: typeof owner }>();
  const load = useEffectEvent((active: () => boolean) => playClip(message, loadVideo, active));
  const fail = useEffectEvent(() => props.fail());
  useEffect(() => () => {
    held.current?.release();
    held.current = undefined;
  }, [owner]);
  useEffect(() => {
    if (!current || held.current?.file.exists) return;
    let active = true;
    held.current?.release();
    held.current = undefined;
    void load(() => active).then(lease => {
      if (!active) return lease.release();
      held.current = lease;
      setSource({ uri: lease.file.uri, invalidate: lease.invalidate, owner });
    }).catch(() => { if (active) fail(); });
    return () => { active = false; };
  }, [current, owner]);
  return current && source && source.owner === owner
    ? gallerySurface(message, true, { uri: source.uri, ...props, fail: () => {
      source.invalidate();
      props.fail();
    } })
    : null;
}

const s = StyleSheet.create({
  clip: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  player: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  loading: { width: 46, height: 46, borderRadius: 23, overflow: 'hidden', backgroundColor: mediaControl.fill },
  shortPlay: { position: 'absolute', right: 8, width: 30, height: 30 },
  play: { alignItems: 'center', justifyContent: 'center', width: 46, height: 46,
    borderRadius: 23, paddingLeft: 2, backgroundColor: mediaControl.fill },
});
