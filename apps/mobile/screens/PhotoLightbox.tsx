import { requireNativeModule, requireNativeView } from 'expo';
import { Image as AdaptiveImage } from 'expo-image';
import type { VideoPlayer, VideoThumbnail } from 'expo-video';
import { useGlobalSearchParams, usePathname } from 'expo-router';
import { type ReactNode, type RefObject, useCallback, useContext, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type ViewProps } from 'react-native';
import { showAlert } from '../showAlert';
import {
  GestureDetector, useCompetingGestures, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture,
} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation, clamp, Easing, type SharedValue, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withSpring, withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { MediaOverlay } from './MediaOverlay';
import { PhotoPresentation, PreviewCache, type MediaAnchor, type PhotoReplyTarget, type PhotoRequest, photoQuoteCorners, usePhotoSource } from '../MessagePhoto';
import { lightboxPose } from '../lightboxPose';
import { videoControlsIdleMs } from '../videoControls';
import { useChat } from '../chatContext';
import { CallAudio } from './CallAudio';
import { peerId } from '../groups';
import { canPreloadMedia, canShowInChat, galleryKey, galleryWindow, isReplyablePhoto } from '../mediaGallery';
import { useMediaGallery } from '../useConversationHistory';
import { DownloadProgress } from '../TransferProgress';
import { ClipPosters, DraftClip, GalleryClip, MotionClip, type MotionPlayback } from './MessageClip';
import { mediaLabel, type MediaInfo, type Message } from '../model';
import type { PreparedPick } from '../pickerSelection';
import { copyMedia, savePhoto } from '../savePhoto';
import { useScreen } from './Screen';
import { PhotoMenu, type PhotoMenuProps, useShowInChat } from './ShowInChat';
import { SymbolView } from './symbols';
import { mediaControl, themedStyles } from './theme';
import { ButtonFace, ControlSurface, IconButton, useLiquidGlass } from './ui';
import { VideoControls } from './VideoControls';

export function frameOf(anchor?: MediaAnchor) {
  const rect = anchor?.thumbnail.current?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return null;
  return { corners: anchor?.corners, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, w: rect.width, h: rect.height };
}

// Slots are relative to where we opened. Inserting history ahead of the
// selected message never changes its position under the finger.
type Page = { key: string; slot: number };
type PhotoAction = 'copy' | 'save';

function PhotoOptions(props: PhotoMenuProps) {
  const { color, base } = useStyles();
  const android = Platform.OS === 'android';
  const opacity = useSharedValue(1);
  const backing = useAnimatedStyle(() => ({ opacity: opacity.value }));
  // Use the same glass as Close, even during the first frame of the HUD
  // fade. The native button above it owns the menu and its animation.
  return (
    <View style={[base.action, android && { backgroundColor: color.selection, overflow: 'hidden' }]}>
      <Animated.View pointerEvents="none" style={[base.action, backing]}>
        {!android && <ControlSurface radius={22} fallback={color.surface} />}
        <SymbolView name="ellipsis" tintColor={props.canOpen ? color.primary : color.muted} weight="semibold" size={22} />
      </Animated.View>
      <PhotoMenu {...props} menuButton style={StyleSheet.absoluteFill} onPhotoMenu={event => {
        // UIKit replaces the source button with the menu. Hide its backing
        // glass too, so the button doesn't shine through the expanded menu.
        const { action } = event.nativeEvent;
        if (!android && action === 'open') opacity.set(withTiming(0, { duration: 90 }));
        if (!android && action === 'dismiss') opacity.set(withTiming(1, { duration: 160 }));
        props.onPhotoMenu(event);
      }} {...(android && {
        accessible: true, accessibilityRole: 'button', accessibilityLabel: 'Photo options',
        accessibilityState: { disabled: !props.canOpen }, testID: 'photo-options',
      })} />
    </View>
  );
}

// Keep the navigation stack mounted, including the original scroll position.
// The overlay borrows the displayed image for its lifetime, without another fetch.
export function PhotoLightboxProvider({ children }: { children: (viewingPhoto: boolean, hideStatus: boolean) => ReactNode }) {
  const path = usePathname();
  const { peer } = useGlobalSearchParams();
  const { account: { id: account }, loadImage } = useChat();
  const posters = useMemo(() => new PreviewCache<VideoThumbnail>(32), [loadImage]);
  const [open, setOpen] = useState<{ photo: PhotoRequest; page: Page; path: string; peer: typeof peer; account: string; controls: boolean; ready: boolean; painted?: boolean; returning?: MediaAnchor } | null>(null);
  // A gallery can outlive its source cell, or the chat's permission to reply.
  const [composer, setComposer] = useState<PhotoReplyTarget>();
  const registerReply = useCallback((target: PhotoReplyTarget) => {
    setComposer(target);
    return () => setComposer(current => current === target ? undefined : current);
  }, []);
  const present = useCallback((photo: PhotoRequest) => setOpen(state => state ?? {
    photo, path, peer, account, ready: false, controls: true, page: { key: galleryKey(photo.message), slot: 0 },
  }), [path, peer, account]);
  if (open && (open.path !== path || open.peer !== peer || open.account !== account)) setOpen(null);
  const photo = open?.photo;
  const select = useCallback((page: Page) => setOpen(state =>
    state && state.photo === photo ? { ...state, page } : state), [photo]);
  const finish = useCallback(() => setOpen(state => state?.photo === photo ? null : state), [photo]);
  const show = useCallback((visible: boolean) => setOpen(state =>
    state && state.photo === photo && state.controls !== visible ? { ...state, controls: visible } : state), [photo]);
  // Resolve the current page's live destination after paging or a keyboard resize.
  const anchors = useRef(new Map<string, MediaAnchor>());
  const register = useCallback((key: string, anchor: MediaAnchor) => {
    const map = anchors.current;
    map.set(key, anchor);
    return () => { if (map.get(key) === anchor) map.delete(key); };
  }, []);
  const destination = useCallback((key: string) => {
    if (photo?.fromQuote) return key === galleryKey(photo.message) ? frameOf(photo) : null;
    return frameOf((photo?.anchors ?? anchors.current).get(key));
  }, [photo]);
  const reactionsFor = useCallback((key: string) =>
    photo?.fromQuote || photo?.anchors ? null : anchors.current.get(key)?.reactions, [photo]);
  const reveal = useCallback(() => setOpen(state =>
    state && state.photo === photo && !state.ready ? { ...state, ready: true } : state), [photo]);
  function reply(item: Message) {
    // Restore the album under the fading scrim. The animation ends at the composer, not the stack.
    if (!composer) return;
    const returning = { thumbnail: composer.thumbnail, corners: photoQuoteCorners };
    setOpen(state => state && state.photo === photo ? { ...state, returning } : state);
    composer.reply(item);
  }
  // A cold Android ImageView can report its bitmap before drawing it. Show
  // the overlay first, keeping the thumbnail underneath until the next frame.
  const painting = Platform.OS === 'android' && open?.ready && !open.painted &&
    !open.photo.fromQuote && !open.photo.message.image?.kind ? open.photo : undefined;
  useLayoutEffect(() => {
    if (!painting) return;
    const id = requestAnimationFrame(() => setOpen(state =>
      state?.photo === painting ? { ...state, painted: true } : state));
    return () => cancelAnimationFrame(id);
  }, [painting]);
  // A quote has its own anchor. Never hide or advance the original album behind it.
  const active = open?.ready && !painting && !open.returning && !open.photo.fromQuote ? open.page.key : undefined;
  const viewer = useMemo(() => ({ present, register, registerReply, viewing: !!photo, origin: photo?.thumbnail, active }),
    [present, register, registerReply, photo, active]);
  return (
    <ClipPosters.Provider value={posters}>
      <PhotoPresentation.Provider value={viewer}>
        <View collapsable={false} style={{ flex: 1 }} accessibilityElementsHidden={!!photo}
          importantForAccessibility={photo ? 'no-hide-descendants' : 'auto'}>
          {children(!!photo, !!open && !open.controls)}
        </View>
        {/* Disabling touches on the composer’s ancestor resigns first responder
            on iOS. Intercept taps separately while the viewer is mounting. */}
        {open && <View collapsable={false} style={StyleSheet.absoluteFill} accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants" onStartShouldSetResponder={() => true} />}
        {open && <MediaOverlay>
          <PhotoLightbox destination={destination} ready={open.ready} revealMedia={reveal} photo={open.photo} page={open.page} select={select} finish={finish}
            controls={open.controls} show={show} returning={open.returning} reactionsFor={reactionsFor}
            onReply={!open.photo.anchors && composer?.peer === peerId(open.photo.message, account) &&
              composer.quotedKey !== open.page.key ? reply : undefined} />
        </MediaOverlay>}
      </PhotoPresentation.Provider>
    </ClipPosters.Provider>
  );
}

function bound(offset: number, scaled: number, available: number) {
  'worklet';
  const limit = Math.max(0, (scaled - available) / 2);
  return clamp(offset, -limit, limit);
}

function ignore() {}

const timing = { duration: 190, easing: Easing.out(Easing.cubic) };

// Older Android binaries can still display the SDR primary image after a JS update.
const GalleryPhoto = Platform.OS === 'android' && requireNativeModule<{ hasGalleryPhoto?: boolean }>('PepperActions').hasGalleryPhoto
  ? requireNativeView<ViewProps & { source: string; active: boolean; onPhotoLoad: () => void; onPhotoError: () => void }>(
    'PepperActions', 'GalleryPhotoView')
  : null;

function GalleryImage({ source, current, onLoad, onError }: {
  source: string; current: boolean; onLoad: () => void; onError: () => void;
}) {
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [fallback, setFallback] = useState<string>();
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription.remove();
  }, []);
  if (source !== fallback && source.startsWith('data:image/jpeg;base64,')) {
    if (GalleryPhoto) return <GalleryPhoto source={source} active={current && foreground} style={StyleSheet.absoluteFill}
      accessible={false} onPhotoLoad={onLoad} onPhotoError={() => setFallback(source)} />;
    // iOS chooses headroom per image. Decode preloaded neighbors the same way
    // so a swipe never has to replace a visibly lower-range preview.
    if (Platform.OS === 'ios') return <AdaptiveImage source={{ uri: source }} preferHighDynamicRange={foreground}
      cachePolicy="none" contentFit="contain" style={StyleSheet.absoluteFill} accessible={false}
      onDisplay={onLoad} onError={() => setFallback(source)} />;
  }
  return <Image source={{ uri: source }} style={StyleSheet.absoluteFill} resizeMode="contain"
    fadeDuration={0} accessible={false} onLoad={onLoad} onError={onError} />;
}

function PhotoPage({ message, ready, current, onReady, menu, motion }: {
  menu: PhotoMenuProps;
  motion?: MotionPlayback;
  message: Message; ready?: string; current: boolean;
  onReady: (uri: string | undefined) => void;
}) {
  const { connection, nodePath, conservePrefetch } = useChat();
  const preload = !conservePrefetch && canPreloadMedia(message, connection === 'online' ? nodePath : undefined);
  const { source, failed, retry, notificationThumbnail } = usePhotoSource(message, ready, current || preload ? true : 'cached');
  // The route can improve while this page is offscreen. Promote its existing
  // request on selection, retrying only a completed speculative failure.
  const [wasCurrent, setWasCurrent] = useState(current);
  if (wasCurrent !== current) {
    setWasCurrent(current);
    if (current && source === null) retry();
  }
  const { width, height } = useWindowDimensions();
  const { s: styles } = useStyles();
  const [decoded, setDecoded] = useState<string>();
  const [playing, setPlaying] = useState(false);
  if (playing && !motion) setPlaying(false);
  if (decoded && decoded !== source) setDecoded(undefined);
  useLayoutEffect(() => {
    if (current) onReady(source && source === decoded ? source : undefined);
  }, [current, decoded, onReady, source]);
  if (current && source === null) {
    return <Pressable accessibilityRole="button" accessibilityLabel="Retry loading photo"
      testID="retry-photo" onPress={retry} style={styles.retry}>
      <Text style={styles.retryText}>Retry</Text>
    </Pressable>;
  }
  // Match the native context target to the rendered photo, excluding
  // letterbox bars. Keeping this inside the page also follows pinch zoom.
  const { width: iw, height: ih } = message.image!;
  const fit = Math.min(width / iw, height / ih);
  const size = { width: iw * fit, height: ih * fit };
  const image = <>
    {/* A preview is display-only. Save, copy and motion still require the decoded source. */}
    {notificationThumbnail && !decoded && <Image source={{ uri: 'data:image/jpeg;base64,' + notificationThumbnail }}
      style={StyleSheet.absoluteFill} resizeMode="contain" fadeDuration={0} accessible={false} />}
    {source && current && motion && !!message.image?.motionSize &&
      <View pointerEvents="none" style={[size, { position: 'absolute' }]}>
        <MotionClip source={source} length={message.image.motionSize} playback={motion} onFrame={() => setPlaying(true)} />
      </View>}
    {/* Let TextureView draw at full opacity behind the decoded still until
        the first frame is ready. A transparent player can start black. */}
    {source ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, playing && { opacity: 0 }]}>
      <GalleryImage source={source} current={current} onLoad={() => setDecoded(source)} onError={failed} />
    </View> : current && <View style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <DownloadProgress message={message} width={width} />
    </View>}
  </>;
  if (Platform.OS === 'ios') {
    return <PhotoMenu {...menu} menuButton={false} style={size}>{image}</PhotoMenu>;
  }
  return <>{image}<PhotoMenu {...menu} menuButton={false} style={size} importantForAccessibility="no-hide-descendants" /></>;
}

function GalleryPage({ slot, position, step, current, children }: {
  slot: number; position: SharedValue<number>; step: number; current: boolean; children: ReactNode;
}) {
  const { s: styles } = useStyles();
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: (slot - position.value) * step }] }));
  return <Animated.View style={[styles.clip, slide]} pointerEvents={current ? 'auto' : 'none'}
    accessibilityElementsHidden={!current} importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}>
    {children}
  </Animated.View>;
}

type ViewerProps = {
  ready: boolean; revealMedia: () => void;
  destination: (key: string) => ReturnType<typeof frameOf>;
  reactionsFor?: (key: string) => ReactNode;
  page: Page; select: (page: Page) => void; finish: () => void;
  controls: boolean; show: (visible: boolean) => void;
};

function PhotoLightbox({ photo, onReply, ...viewer }: ViewerProps & {
  photo: PhotoRequest; onReply?: (item: Message) => void; returning?: MediaAnchor;
}) {
  const chat = useChat();
  const { setBusy, account, prioritizeMedia } = chat;
  const peer = peerId(photo.message, account.id);
  const showInChat = useShowInChat();
  const items = useMediaGallery(chat, peer);
  const { current, index, previous, next } = galleryWindow(items, viewer.page.key);
  const origin = galleryKey(photo.message);
  useLayoutEffect(() => {
    if (photo.fromQuote && viewer.page.key === origin && !current) {
      showAlert('Photo unavailable', 'The original photo is no longer in this conversation.');
    }
  }, [photo.fromQuote, viewer.page.key, origin, current]);
  const viewing = !!current && chat.connection !== 'revoked';
  useLayoutEffect(() => {
    if (viewing) return prioritizeMedia?.(viewer.page.key, items);
  }, [viewing, prioritizeMedia, viewer.page.key, items]);
  useEffect(() => {
    setBusy(true, 'automatic');
    return () => setBusy(false, 'automatic');
  }, [setBusy]);
  function entry(message?: Message) {
    if (!message) return;
    const key = galleryKey(message);
    return { key, message, uri: key === origin ? photo.uri : undefined, startTime: key === origin ? photo.startTime : undefined };
  }
  return <MediaViewer {...viewer} count={items.length} index={index} image={current?.image ?? photo.message.image!}
    onShowInChat={current && canShowInChat(current) && peerId(current, account.id) === peer
      ? () => showInChat(peer, current, viewer.finish) : undefined}
    onReply={onReply && current && isReplyablePhoto(current) && peerId(current, account.id) === peer ? () => onReply(current) : undefined}
    entries={[entry(previous), entry(current), entry(next)]} initialAnchor={photo} />;
}

type ViewerEntry = { key: string } & ({ message: Message; uri?: string; startTime?: number } | { pick: PreparedPick });

// Both the transcript and draft preview page through the same gesture surface.
// Drafts never enter the message gallery, download/cache pipeline, or save menu.
export function MediaViewer({ destination, reactionsFor, ready, revealMedia, page, select, finish, controls, show,
  count, index, image, entries, initialAnchor, draft, onReply, onShowInChat, returning }: ViewerProps & {
  count: number; index: number; image: MediaInfo; entries: (ViewerEntry | undefined)[];
  initialAnchor?: MediaAnchor;
  onReply?: () => void;
  onShowInChat?: () => void;
  returning?: MediaAnchor;
  draft?: { requestClose: RefObject<(() => void) | null>; remove: (key: string) => void; restoreInput?: () => void;
    quality?: ReactNode; motion?: ReactNode; choosing?: boolean };
}) {
  const { width, height } = useWindowDimensions();
  const glass = useLiquidGlass();
  const { base, color, s: styles } = useStyles();
  const { rail, paddingTop, paddingRight, paddingLeft, bottom } = useScreen();
  const fit = Math.min(width / image.width, height / image.height);
  const w = image.width * fit;
  const h = image.height * fit;
  const { slot } = page;
  const previous = entries[0]?.key;
  const next = entries[2]?.key;
  const [paused, setPaused] = useState<string>();
  const [video, setVideo] = useState<{ key: string; player: VideoPlayer }>();
  const [scrubbing, setScrubbing] = useState(false);
  const [controlFocus, setControlFocus] = useState(false);
  const [hover, setHover] = useState(false);
  const connectControls = useCallback((player: VideoPlayer) => {
    const selected = { key: page.key, player };
    setVideo(selected);
    return () => {
      setVideo(value => value === selected ? undefined : value);
      setScrubbing(false);
      setControlFocus(false);
      setHover(false);
    };
  }, [page.key]);
  const isVideo = image.kind === 'video';
  const claimed = useContext(CallAudio);
  if (claimed && isVideo) {
    if (paused !== page.key) setPaused(page.key);
    // The transport unmounts during a call, so a drag or focus event may
    // never end. A subsequent explicit Play must still resume this frame.
    if (scrubbing) setScrubbing(false);
    if (controlFocus) setControlFocus(false);
    if (hover) setHover(false);
  }
  const player = isVideo && video?.key === page.key ? video.player : undefined;
  const holdControls = isVideo && (paused === page.key || scrubbing || controlFocus || hover);
  const label = mediaLabel(image);
  const step = width + 18;
  const position = useSharedValue(0);
  const settling = useSharedValue(false);
  const axis = useSharedValue<'x' | 'y' | null>(null);
  const reduced = useReducedMotion();
  const inDraft = !!draft;
  const [initial] = useState(() => draft ? destination(page.key) : frameOf(initialAnchor));
  // Snapshot only at the two ends of the trip. The gallery may have paged
  // or received reactions while open. Never pass React elements to a worklet.
  const [reactions, setReactions] = useState(() => reduced ? null : reactionsFor?.(page.key));
  const frame = useSharedValue(initial);
  const progress = useSharedValue(reduced ? 1 : 0);
  const closing = useSharedValue(false);
  const replying = useSharedValue(false);
  const zoom = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const drag = useSharedValue({ x: 0, y: 0 });
  const start = useSharedValue({ x: 0, y: 0 });
  const pinchOrigin = useSharedValue({ x: 0, y: 0, zoom: 1 });
  const pinching = useSharedValue(false);
  const [screenReader, setScreenReader] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; uri: string }>();
  const onReady = useCallback((uri?: string) => {
    if (uri) revealMedia();
    setLoaded(uri ? { key: page.key, uri } : undefined);
  }, [page.key, revealMedia]);
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState<PhotoAction>();
  const [result, setResult] = useState<{ key: string; action: PhotoAction }>();
  const saved = result?.key === page.key && result.action === 'save';
  const available = !image.kind && loaded?.key === page.key && !pending;
  const live = !inDraft && !image.kind && !!image.motionSize;
  const [motion, setMotion] = useState<{ key: string; playing: boolean; audio: boolean; sound: boolean }>();
  // Never resume sound or playback after navigating to another photo.
  if (motion && (claimed || !live || motion.key !== page.key)) setMotion(undefined);
  const playingMotion = motion?.playing && motion.key === page.key;
  function stopMotion() {
    setMotion(previous => previous?.playing && previous.key === page.key ? { ...previous, playing: false } : previous);
  }
  const stopOnBackground = useEffectEvent(stopMotion);
  useEffect(() => {
    if (!playingMotion) return;
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') stopOnBackground(); });
    return () => sub.remove();
  }, [playingMotion]);
  const playbackMotion: MotionPlayback | undefined = playingMotion && available ? {
    sound: motion.sound,
    onAudio: () => setMotion(previous => previous?.key === page.key && !previous.audio
      ? { ...previous, audio: true } : previous),
    onEnd: stopMotion,
    fail: () => {
      stopMotion();
      showAlert('Couldn’t play Live Photo', 'You can still view and save the photo.');
    },
  } : undefined;
  const busy = useRef(false);
  const visible = controls || screenReader || holdControls;
  const opacity = useSharedValue(1);
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pause = useCallback(() => clearTimeout(idle.current), []);
  const resume = useCallback(() => {
    pause();
    if (visible && !screenReader && !pending && !menu && !inDraft && !playingMotion && !holdControls && (!isVideo || player)) {
      idle.current = setTimeout(() => show(false), videoControlsIdleMs);
    }
  }, [pause, visible, screenReader, pending, menu, show, inDraft, playingMotion, holdControls, isVideo, player]);
  useEffect(() => {
    if (isVideo) show(true);
  }, [show, isVideo, page.key]);
  useEffect(() => {
    const sub = AccessibilityInfo.addEventListener('screenReaderChanged', setScreenReader);
    void AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader);
    return () => sub.remove();
  }, []);
  useEffect(() => {
    opacity.set(withTiming(visible ? 1 : 0, { duration: visible ? 90 : 180 }));
    resume();
    return pause;
  }, [opacity, pause, resume, slot, visible]);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  const menuProps: PhotoMenuProps = {
    canOpen: available || (!!onShowInChat && !pending), saved, showInChat: !!onShowInChat, photoActions: available,
    onPhotoMenu: ({ nativeEvent: { action } }) => {
      if (action === 'open') {
        stopMotion();
        pause();
        setMenu(true);
      } else if (action === 'dismiss') {
        setMenu(false);
      } else if (action === 'showInChat') {
        if (!busy.current && !closing.get() && !settling.get() && position.get() === slot) onShowInChat?.();
      } else {
        void perform(action);
      }
    },
  };
  async function perform(action: PhotoAction) {
    if (!available || busy.current || closing.get() || settling.get() || position.get() !== slot) return;
    busy.current = true;
    stopMotion();
    setPending(action);
    show(true);
    try {
      if (action === 'copy') await copyMedia(loaded.uri, image);
      else if (!await savePhoto(loaded.uri, image.motionSize)) return;
      setResult({ key: loaded.key, action });
      AccessibilityInfo.announceForAccessibility(action === 'copy' ? 'Photo copied' : 'Photo saved');
    } catch (error) {
      showAlert(`Couldn’t ${action} photo`, error instanceof Error ? error.message : 'Please try again.');
    } finally {
      busy.current = false;
      setPending(undefined);
    }
  }

  useLayoutEffect(() => {
    if (index < 0) finish();
  }, [finish, index]);
  useLayoutEffect(() => {
    settling.set(false);
    if (progress.get() === 1) frame.set(destination(page.key));
  }, [settling, frame, destination, slot, progress, page.key]);
  useLayoutEffect(() => {
    if (ready) {
      if (!closing.get()) progress.set(withTiming(1, inDraft ? { ...timing, duration: 295 } :
        { duration: 225, easing: Easing.bezier(0.22, 0, 0.2, 1) }));
      return;
    }
    // A failed decode must still expose retry and close.
    const timeout = setTimeout(revealMedia, 500);
    return () => clearTimeout(timeout);
  }, [closing, inDraft, progress, ready, revealMedia]);
  const restoreInput = draft?.restoreInput;
  function close() { dismiss(); }
  function dismiss(reply?: MediaAnchor) {
    if (menu) return;
    if (closing.get()) return;
    closing.set(true);
    stopMotion();
    if (!ready || reduced) return finish();
    restoreInput?.();
    // Virtualized or offscreen rows have no visible return target. Fade in place.
    if (settling.get()) cancelAnimation(position);
    const target = reply ? frameOf(reply) : position.get() === slot ? destination(page.key) : null;
    setReactions(!reply && target ? reactionsFor?.(page.key) : null);
    replying.set(!!reply);
    frame.set(target && target.y + target.h / 2 > 0 && target.y - target.h / 2 < height ? target : null);
    progress.set(withTiming(0, reply ? { duration: 315, easing: Easing.bezier(0.32, 0, 0.2, 1) } : { ...timing, duration: inDraft ? 225 : 190 }, done => {
      'worklet';
      if (done) scheduleOnRN(finish);
    }));
  }
  // Measure after React commits the quote, before removing the overlay.
  const returnToComposer = useEffectEvent(dismiss);
  useLayoutEffect(() => {
    if (returning) returnToComposer(returning);
  }, [returning]);
  useImperativeHandle(draft?.requestClose, () => close);
  const onBack = useEffectEvent(() => { close(); return true; });
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
    return () => sub.remove();
  }, []);

  function turn(direction: number) {
    'worklet';
    if (closing.value || settling.value) return;
    const key = direction > 0 ? next : direction < 0 ? previous : undefined;
    if (!key) {
      position.set(withSpring(slot, { stiffness: 350, damping: 32 }));
      return;
    }
    settling.set(true);
    const target = slot + direction;
    position.set(withTiming(target, timing, done => {
      'worklet';
      if (done && !closing.value) scheduleOnRN(select, { key, slot: target });
    }));
  }

  const pinch = usePinchGesture({
    onActivate: e => {
      'worklet';
      if (settling.value || closing.value) return;
      position.set(slot);
      pinching.value = true;
      cancelAnimation(x);
      cancelAnimation(y);
      cancelAnimation(zoom);
      pinchOrigin.value = {
        x: (e.focalX - width / 2 - x.value) / zoom.value,
        y: (e.focalY - height / 2 - y.value) / zoom.value, zoom: zoom.value,
      };
    },
    onUpdate: e => {
      'worklet';
      // Android reports a final update centered on the remaining finger.
      // Keep the last two-finger focal point instead of jumping to that touch.
      if (!pinching.value || e.numberOfPointers < 2) return;
      const anchor = pinchOrigin.value;
      const scale = clamp(anchor.zoom * e.scale, 1, 5);
      zoom.value = scale;
      x.value = bound(e.focalX - width / 2 - anchor.x * scale, w * scale, width);
      y.value = bound(e.focalY - height / 2 - anchor.y * scale, h * scale, height);
    },
    onDeactivate: () => {
      'worklet';
      pinching.value = false;
    },
  });
  const pan = usePanGesture({
    maxPointers: 1, minDistance: 6,
    onBegin: e => {
      'worklet';
      start.value = { x: e.absoluteX, y: e.absoluteY };
      scheduleOnRN(pause);
    },
    onFinalize: () => {
      'worklet';
      scheduleOnRN(resume);
    },
    onActivate: () => {
      'worklet';
      axis.value = null;
      if (settling.value || closing.value) return;
      cancelAnimation(x);
      cancelAnimation(y);
      cancelAnimation(zoom);
      cancelAnimation(position);
      drag.value = { x: x.value, y: y.value };
    },
    onUpdate: e => {
      'worklet';
      if (settling.value || closing.value || pinching.value || e.numberOfPointers > 1) return;
      if (zoom.value > 1) {
        x.value = bound(drag.value.x + e.translationX, w * zoom.value, width);
        y.value = bound(drag.value.y + e.translationY, h * zoom.value, height);
        return;
      }
      const dx = e.absoluteX - start.value.x;
      const dy = e.absoluteY - start.value.y;
      if (!axis.value) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 9) return;
        axis.value = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        if (axis.value === 'x') y.value = 0;
        else position.set(slot);
      }
      if (axis.value === 'x') {
        const delta = -dx / step;
        const available = delta > 0 ? next : previous;
        position.set(slot + (available ? clamp(delta, -1, 1) : 0.14 * Math.tanh(delta * 2)));
      } else {
        y.value = drag.value.y + dy;
      }
    },
    onDeactivate: e => {
      'worklet';
      if (settling.value || closing.value || pinching.value || zoom.value > 1) return;
      // A brisk flick can go straight from activation to release. Use the
      // entire touch, including travel before the native pan activated.
      const dx = e.absoluteX - start.value.x;
      const dy = e.absoluteY - start.value.y;
      if (axis.value === 'x' || Math.abs(dx) > Math.abs(dy)) {
        y.value = 0;
        const flick = Math.abs(dx) >= 10 && Math.abs(e.velocityX) > 420 && dx * e.velocityX > 0;
        const commit = !e.canceled && (flick || Math.abs(dx) >= Math.min(64, width * 0.16));
        turn(commit ? -Math.sign(dx) : 0);
        return;
      }
      const flick = dy * e.velocityY > 0 && Math.abs(e.velocityY) > 850;
      if (!e.canceled && (Math.abs(y.value) > Math.min(height / 5, 140) || flick)) {
        scheduleOnRN(close);
      } else {
        y.value = withSpring(0, { stiffness: 350, damping: 32 });
      }
    },
  });
  // The first tap of a zoom hides the controls immediately too. Only a
  // reveal waits for the double tap to fail, so zoom never flashes chrome.
  const wasHidden = useSharedValue(false);
  const hide = useTapGesture({
    maxDistance: 10,
    onBegin: () => {
      'worklet';
      wasHidden.value = !visible;
    },
    onActivate: () => {
      'worklet';
      if (!closing.value && !screenReader && !holdControls) scheduleOnRN(show, false);
    },
  });
  const reveal = useTapGesture({
    maxDistance: 10,
    onActivate: () => {
      'worklet';
      if (!closing.value && !screenReader && wasHidden.value) scheduleOnRN(show, true);
    },
  });
  const doubleTap = useTapGesture({
    numberOfTaps: 2, maxDistance: 10, maxDelay: 200,
    onActivate: e => {
      'worklet';
      if (settling.value || closing.value) return;
      const target = zoom.value > 1 ? 1 : 2.5;
      zoom.value = withTiming(target, timing);
      x.value = withTiming(bound((width / 2 - e.x) * (target - 1), w * target, width), timing);
      y.value = withTiming(bound((height / 2 - e.y) * (target - 1), h * target, height), timing);
    },
  });
  const movement = useSimultaneousGestures(pan, pinch);
  const zoomOrReveal = useExclusiveGestures(doubleTap, reveal);
  const taps = useSimultaneousGestures(hide, zoomOrReveal);
  const gestures = useCompetingGestures(movement, taps);

  const dim = useAnimatedStyle(() => ({
    opacity: progress.value * (zoom.value > 1 ? 1 : Math.max(0.1, 1 - Math.abs(y.value) / (height / 2))),
  }));
  const hud = useAnimatedStyle(() => ({ opacity: opacity.value * (replying.value ? progress.value : 1) }));
  const pose = useDerivedValue(() => lightboxPose(frame.value, progress.value,
    width, height, w, h, zoom.value, x.value, y.value));
  // Reactions stay at their original size, pinned to the lower left of the crop.
  const badge = useAnimatedStyle(() => ({
    opacity: frame.value && !replying.value ? (1 - progress.value) ** 2 : 0,
    transform: [{ translateX: pose.value.left }, { translateY: pose.value.bottom - height }],
  }));
  const clip = useAnimatedStyle(() => {
    const { tx, ty, width, height, scale, round } = pose.value;
    const corners = frame.value?.corners;
    return {
      width, height,
      opacity: frame.value ? 1 : progress.value,
      transform: [{ translateX: tx }, { translateY: ty }, { scale }],
      borderTopLeftRadius: (corners?.top ?? 0) * round, borderTopRightRadius: (corners?.top ?? 0) * round,
      borderBottomLeftRadius: (corners?.left ?? 0) * round, borderBottomRightRadius: (corners?.right ?? 0) * round,
    };
  });
  const picture = useAnimatedStyle(() => {
    const { panX, panY, zoom } = pose.value;
    return { transform: [{ translateX: panX }, { translateY: panY }, { scale: zoom }] };
  });

  // Keep the source thumbnail visible until the viewer can replace it.
  return (
    <View testID="photo-viewer" style={[StyleSheet.absoluteFill, !ready && styles.waiting]}
      pointerEvents={ready ? 'auto' : 'none'} accessibilityViewIsModal onAccessibilityEscape={close}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'black' }, dim]} />
      <GestureDetector gesture={gestures}>
        <View style={styles.clip} collapsable={false}>
          <Animated.View style={[styles.mask, clip]}>
            <Animated.View style={[{ width, height, flexShrink: 0 }, picture]}>
              {entries.map((entry, i) => {
                if (!entry) return null;
                const { key } = entry;
                const selected = i === 1;
                const playback = {
                  playing: selected && paused !== key && !scrubbing && !draft?.choosing, onReady: selected ? revealMedia : ignore,
                  connectControls: selected && isVideo ? connectControls : undefined,
                  onEnd: () => { if (selected) { setPaused(key); show(true); } },
                };
                return <GalleryPage key={key} current={selected} slot={slot + i - 1} position={position} step={step}>
                  {'pick' in entry ? entry.pick.image.kind
                    ? <DraftClip {...playback} image={entry.pick.image} poster={entry.pick.uri}
                        previewUri={entry.pick.source?.previewUri} previewMuted={entry.pick.source?.previewMuted} />
                    : <Image style={StyleSheet.absoluteFill} resizeMode="contain" fadeDuration={0} source={{ uri: entry.pick.uri }}
                        accessible={false} onLoad={playback.onReady} />
                    : entry.message.image?.kind
                      ? <GalleryClip message={entry.message} uri={entry.uri} startTime={entry.startTime} current={selected} {...playback} />
                      : <PhotoPage message={entry.message} current={selected} onReady={onReady}
                          motion={selected ? playbackMotion : undefined}
                          menu={{ ...menuProps, canOpen: selected && available }} ready={entry.uri} />}
                </GalleryPage>;
              })}
            </Animated.View>
          </Animated.View>
          {reactions && <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={[StyleSheet.absoluteFill, badge]}>{reactions}</Animated.View>}
        </View>
      </GestureDetector>
      <View testID="photo-page" accessible accessibilityRole="adjustable" pointerEvents="box-none"
        style={StyleSheet.absoluteFill} accessibilityLabel={`${label} ${index + 1} of ${count}`}
        accessibilityActions={[
          ...(previous ? [{ name: 'decrement', label: 'Previous item' }] : []),
          ...(next ? [{ name: 'increment', label: 'Next item' }] : []),
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          zoom.set(1);
          x.set(0);
          y.set(0);
          turn(nativeEvent.actionName === 'increment' ? 1 : -1);
        }} />
      <Animated.View pointerEvents={visible ? 'box-none' : 'none'} accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        style={[StyleSheet.absoluteFill, hud]}>
        <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, dim]}>
          {draft?.motion}
          {live && <View pointerEvents="box-none" style={[styles.controls,
            { flexDirection: 'row', top: paddingTop + 8, left: paddingLeft + 14 }]}>
            <IconButton testID="motion-play" name={playingMotion ? 'stop.fill' : 'livephoto'}
              label={playingMotion ? 'Stop Live Photo' : 'Play Live Photo'} disabled={!available || claimed}
              onPress={() => {
                if (settling.get() || closing.get()) return;
                if (playingMotion) return stopMotion();
                setMotion({ key: page.key, playing: true, audio: !!motion?.audio, sound: !!motion?.sound });
              }} />
            {motion?.audio && <IconButton testID="motion-audio" name={motion.sound ? 'speaker.wave.2.fill' : 'speaker.slash.fill'}
              label={motion.sound ? 'Mute Live Photo' : 'Unmute Live Photo'}
              onPress={() => { setMotion({ ...motion, sound: !motion.sound }); resume(); }} />}
          </View>}
          <View pointerEvents="box-none" style={[styles.controls,
            rail ? { ...rail, paddingTop: 4 } : { flexDirection: 'row-reverse', top: paddingTop + 8, right: paddingRight + 14 }]}>
            <IconButton name="xmark" label={`Close ${image.kind === 'gif' ? 'GIF' : label.toLowerCase()}`} testID="close-photo" onPress={close} />
            {draft?.quality}
            {draft ? <IconButton name="trash" label="Remove attachment" testID="remove-preview" onPress={() => {
              if (settling.get() || closing.get()) return;
              draft.remove(page.key);
              close();
            }} /> : (!image.kind || onShowInChat) && <PhotoOptions key={page.key} {...menuProps} />}
          </View>
          {player && claimed && <View pointerEvents="none" style={[styles.footer, { bottom: bottom + 16 }]}>
            <Text style={{ color: mediaControl.ink, backgroundColor: mediaControl.fill, padding: 10 }}>Video paused during call</Text>
          </View>}
          {player && !claimed && <VideoControls key={page.key} player={player} visible={visible} paused={paused === page.key}
            silent={!!(entries[1] && 'pick' in entries[1] && entries[1].pick.source?.previewMuted)}
            toggle={() => setPaused(paused === page.key ? undefined : page.key)}
            onScrub={setScrubbing} onFocus={setControlFocus} onHover={setHover} pauseIdle={pause} resumeIdle={resume} />}
          <View pointerEvents="box-none" style={[styles.footer, isVideo
            ? { top: paddingTop + 8, alignItems: 'flex-start', left: paddingLeft + 16 }
            : { bottom: bottom + 12, paddingHorizontal: Math.max(paddingLeft, paddingRight) }]}>
            {onReply && <Pressable testID="photo-reply" accessibilityRole="button" accessibilityLabel="Reply to photo"
              disabled={!!pending || !!returning}
              onPress={() => {
                if (settling.get() || closing.get() || menu || pending || returning) return;
                onReply();
              }} style={({ pressed }) => [{ position: 'absolute', right: paddingRight + 14 }, !glass && pressed && base.pressed]}>
              <ButtonFace style={styles.reply} radius={22} fallback={color.surface} disabled={!!pending || !!returning}>
                <SymbolView name="arrowshape.turn.up.left.fill" size={16} tintColor={color.text} weight="semibold" />
                <Text style={styles.replyText} maxFontSizeMultiplier={1.2}>Reply</Text>
              </ButtonFace>
            </Pressable>}
            {(count > 1 || (!image.kind && !draft?.quality)) && <View pointerEvents="none" style={styles.counter}>
              <Text accessible={false} testID="photo-counter" style={styles.count}>
                {pending === 'save' ? 'Saving…' : saved ? 'Saved' : result?.key === page.key ? 'Copied' : `${index + 1} / ${count}`}
              </Text>
            </View>}
          </View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  retry: { backgroundColor: color.surface, borderRadius: 24, paddingHorizontal: 22, paddingVertical: 14 },
  retryText: { color: color.text, fontWeight: '600', fontSize: 16 },
  waiting: { opacity: 0 },
  mask: { flexShrink: 0, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  clip: { ...StyleSheet.absoluteFill, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  controls: { position: 'absolute', alignItems: 'center', gap: 8 },
  footer: { position: 'absolute', left: 0, right: 0, alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  reply: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44, paddingHorizontal: 16 },
  replyText: { color: color.text, fontWeight: '600', fontSize: 16 },
  counter: { backgroundColor: color.panel + 'ee', borderRadius: 20,
    paddingHorizontal: 12, paddingVertical: 6 },
  count: { color: color.text, fontWeight: '600', fontSize: 13, fontVariant: ['tabular-nums'] },
}));
