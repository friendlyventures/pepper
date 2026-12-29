import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactEventHandler, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Ellipsis, Image, Play, Reply, Square, Volume2, VolumeX, X } from 'lucide-react';
import { photoQuote, photoQuoteSize } from '../../shared/photoReply';
import { avatarUri } from '../../../mobile/avatarUri';
import { useChat } from '../../../mobile/chatContext';
import { NodeRoute } from './NodeRoute';
import { canShowInChat, galleryKey, galleryWindow } from '../../../mobile/mediaGallery';
import type { ChatImage, Message } from '../../../mobile/model';
import { galleryPages } from '../../shared/galleryPages';
import { livePhotoVideoURI } from '../../shared/livePhoto';
import { useMediaSource } from '../../../mobile/useMediaSource';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { videoReplayKey } from '../../../mobile/videoReplay';
import { cachedVideo, discardReplay } from './replayCache';
import { useVideoDuration } from '../../../mobile/useVideoDuration';
import { copyVideo, downloadVideo, saveVideo, videoCopyLimit } from './receivedVideo';
import { canPlayHdr, inlineVideo, videoRenditions } from './videoRenditions';
import { copyClip, copyPhoto, photoMenu, sharedMediaMenu, saveFile, savePhoto } from './shell';
import { GifPosterContext, posterKey } from './gifPosters';
import { Glass } from './Glass';
import { videoControlsIdleMs } from '../../../mobile/videoControls';
import { toggleMute, VideoControls } from './VideoControls';
import { PhotoDownload } from './TransferProgress';
import './album.css';

export { prepareAttachment, previewVideoUrl } from './prepareMedia';

function usePoster(message: Message, visible: boolean, coverOnly = false) {
  const posters = useContext(GifPosterContext)?.messages;
  const key = message.image?.kind ? posterKey(message) : undefined;
  const large = deferredVideo(message);
  const [decoded, setDecoded] = useState(false);
  const frame = useSyncExternalStore(
    notify => large && key && visible && !decoded && posters ? posters.subscribe(key, notify) : () => {},
    () => key && !decoded && visible && posters?.get(key),
  );
  const onLoadStart: ReactEventHandler<HTMLVideoElement> | undefined = key ? e => {
    const player = e.currentTarget;
    // Chromium can still give canvas a black frame during loadeddata.
    // Capture only once the first frame has reached the compositor.
    player.requestVideoFrameCallback(() => {
      if (!player.isConnected) return;
      posters?.capture(key, player, large ? 384 : 32);
      if (!coverOnly) setDecoded(true);
    });
  } : undefined;
  useLayoutEffect(() => { if (!visible) setDecoded(false); }, [visible]);
  return {
    onLoadStart,
    frameReady: decoded,
    lastPoster: key && decoded ? posters?.get(key) : undefined,
    poster: frame ? <img className={large ? 'chat-video-poster' : 'chat-gif-poster'} src={frame} alt="" draggable={false}/> : null,
  };
}

// Decode only the first frame. Prefer the local movie when available, so
// even a clip without a standalone preview has a poster after playback.
function VideoCover({ message }: { message: Message }) {
  const { loadVideoPreview, loadVideo, connection, videoDurations } = useChat();
  const pending = message.status === 'queued' || message.status === 'failed' || message.notificationPreview;
  const { poster, onLoadStart } = usePoster(message, true, true);
  const ready = !!poster;
  const [source, setSource] = useState<{ url: string; complete: boolean }>();
  const read = useEffectEvent(async (active: () => boolean) => {
    const key = videoReplayKey(message, loadVideo);
    const valid = () => active() && !!key && key === videoReplayKey(message, loadVideo);
    const cached = key && await cachedVideo(key, message.image!.size!, valid, 'poster');
    if (cached) {
      try {
        return { movie: (await videoRenditions(cached.file, message.image!)).sdr, release: cached.release };
      } catch {
        await cached.release();
      }
    }
    const uri = active() && await loadVideoPreview?.(message, active);
    if (uri) return { movie: inlineVideo(uri) };
  });
  useEffect(() => {
    if (ready || connection === 'revoked') return;
    let current = true;
    let url: string | undefined;
    let release: (() => Promise<void>) | undefined;
    void read(() => current).then(result => {
      if (!result) return;
      if (!current) return result.release?.();
      release = result.release;
      url = URL.createObjectURL(result.movie);
      setSource({ url, complete: !!release });
    }).catch(() => { /* Playback remains available if a preview cannot be generated. */ });
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
      void release?.();
    };
  }, [ready, loadVideoPreview, loadVideo, connection, pending]);
  if (connection === 'revoked') return null;
  // Only the full cached file has the original runtime. Sparse previews
  // are one-frame movies and must never override the source duration.
  return poster ?? (source && <video key={source.url} src={source.url} muted playsInline disablePictureInPicture
    onLoadedMetadata={source.complete ? e => videoDurations?.set(message, e.currentTarget.duration) : undefined}
    onLoadStart={onLoadStart}/>);
}

function useMedia(message: Message, enabled: boolean | 'cached', initial?: string, selected = true) {
  const { source: uri, failed, retry, notificationThumbnail } = useMediaSource(message, enabled, initial);
  const poster = usePoster(message, !!enabled && selected && uri !== null);
  return { uri, failed, retry, notificationThumbnail, ...poster };
}

export type PhotoSelection = { message: Message; uri?: string };

// Only muted GIF loops are managed here. Explicit video and audio playback
// stays under user control. A GIF opened in the gallery can play on demand
// even when Reduce Motion disables its automatic preview.
function watchGif(player: HTMLVideoElement, preview: boolean) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false;
  function sync() {
    if (!visible || document.hidden || document.documentElement.hasAttribute('data-window-hidden') ||
        (preview && reduced.matches)) player.pause();
    else if (player.paused) void player.play().catch(() => {});
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  });
  observer.observe(player);
  const listeners = new AbortController();
  const { signal } = listeners;
  player.addEventListener('loadedmetadata', sync, { signal });
  document.addEventListener('visibilitychange', sync, { signal });
  document.addEventListener('pepper-window-visibility', sync, { signal });
  reduced.addEventListener('change', sync, { signal });
  return () => {
    observer.disconnect();
    listeners.abort();
    player.pause();
  };
}

export function gifPreview(player: HTMLVideoElement | null) {
  if (player) return watchGif(player, true);
}

function MotionSymbol() {
  return <svg className="chat-motion-symbol" width="20" height="20" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" aria-hidden="true">
    <circle cx="12" cy="12" r="3.5" strokeWidth="1.8"/>
    <circle cx="12" cy="12" r="7" strokeWidth="1.6"/>
    <circle cx="12" cy="12" r="10.5" strokeWidth="1.65" strokeDasharray=".1 3.2" strokeLinecap="round"/>
  </svg>;
}

function useNearPhoto<T extends HTMLElement>(visibleOnly = false) {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: visibleOnly ? '0px' : '320px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [visibleOnly]);
  return { ref, near };
}

export function QuoteThumbnail({ message }: { message: Message }) {
  const { ref, near } = useNearPhoto<HTMLSpanElement>();
  const { source, failed } = useMediaSource(message, near);
  return <span ref={ref} className="chat-quote-thumbnail" style={{ width: photoQuoteSize, height: photoQuoteSize }}>
    {source ? <img src={source} onError={failed} alt="" draggable={false}/> : <Image size={16} aria-hidden/>}
  </span>;
}

export type MediaMenu = Pick<React.HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'aria-keyshortcuts'>;

// The dialog restores whoever owned focus at showModal(). Keep a pointer
// click from taking the caret first. Keyboard activation returns to the button.
function keepComposerFocus(event: React.MouseEvent<HTMLButtonElement>) {
  if (event.button === 0 && document.activeElement?.matches('.chat-compose textarea')) event.preventDefault();
}

export function BubblePhoto({ message, open, children, menu, showDownload = true }: {
  message: Message; open: (selection: PhotoSelection) => void; children?: ReactNode; showDownload?: boolean;
  menu?: MediaMenu;
}) {
  const deferred = deferredVideo(message);
  const duration = useVideoDuration(message);
  const action = deferred ? 'Play video' : 'Open video';
  const videoLabel = duration ? action + ', ' + duration : action;
  const { ref, near } = useNearPhoto<HTMLDivElement>(deferred);
  const { uri, retry, failed, poster, onLoadStart } = useMedia(message, near && !deferred);
  const [decoded, setDecoded] = useState(false);
  if (!uri && decoded) setDecoded(false);
  const { width, height, kind, motionSize } = message.image!;
  const loading = !deferred && (uri === undefined || (!!uri && !kind && !decoded));
  return <div ref={ref} className="chat-photo" {...menu} data-still={!kind || undefined} aria-busy={loading || undefined}
    data-png={uri?.startsWith('data:image/png;') || undefined} style={{ aspectRatio: width / height }}>
    {deferred ? <button className="chat-video-download" aria-label={videoLabel}
      onMouseDown={keepComposerFocus} onClick={() => open({ message, uri: '' })}>
      {near && <VideoCover key={posterKey(message)} message={message}/>}
      <Play size={40} fill="currentColor"/>
    </button> : !uri ? <button aria-label={uri === null ? 'Retry loading attachment' : 'Loading attachment'}
      disabled={uri === undefined} onClick={retry}>{uri === null ? 'Retry' : null}</button>
      : <button aria-label={kind === 'gif' ? 'Open GIF' : kind === 'video' ? videoLabel : motionSize ? 'Open Live Photo' : 'Open photo'}
        onMouseDown={keepComposerFocus} onClick={() => open({ message, uri })}>
        {kind ? <video ref={kind === 'gif' ? gifPreview : undefined} src={uri} muted loop={kind === 'gif'}
          playsInline disablePictureInPicture onError={failed} onLoadStart={onLoadStart}/>
          : <img src={uri} alt="" onLoad={() => setDecoded(true)} onError={failed} draggable={false} />}
        {kind === 'video' && <Play size={40} fill="currentColor"/>}
      </button>}
    {uri && !kind && !!motionSize && <MotionSymbol/>}
    {poster}
    {duration && <span aria-hidden="true" className="chat-video-duration">{duration}</span>}
    {near && loading && showDownload && message.status !== 'queued' && <PhotoDownload message={message}/>}
    {children}
  </div>;
}

function watchGalleryGif(player: HTMLVideoElement | null) {
  if (player) return watchGif(player, false);
}

// Mount only on explicit playback. The still stays underneath through decode
// and becomes visible again at the end, on cancellation or if playback fails.
function MotionClip({ src, muted, finish }: {
  src: string; muted: boolean; finish: (failed: boolean) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const stop = useEffectEvent(finish);
  useLayoutEffect(() => {
    const player = ref.current!;
    const hidden = () => document.hidden || document.documentElement.hasAttribute('data-window-hidden');
    if (hidden()) return stop(false);
    const listeners = new AbortController();
    const { signal } = listeners;
    const checkVisibility = () => { if (hidden()) stop(false); };
    document.addEventListener('visibilitychange', checkVisibility, { signal });
    document.addEventListener('pepper-window-visibility', checkVisibility, { signal });
    void player.play().catch(() => { if (!signal.aborted) stop(true); });
    return () => {
      listeners.abort();
      player.pause();
    };
  }, [src]);
  return <video ref={ref} aria-label="Live Photo motion" src={src} muted={muted} playsInline
    disablePictureInPicture disableRemotePlayback style={{ opacity: ready ? 1 : 0 }}
    onPlaying={() => setReady(true)} onEnded={() => finish(false)} onError={() => finish(true)}/>;
}

type PageProps = {
  message: Message; initial?: string; dismiss: () => void; reply?: () => void; showInChat?: () => void;
  mode: ReturnType<typeof galleryPages>[number]['mode'];
  previousFrame?: string; presented: (uri: string) => void;
  navigate: (step: number) => void; position: number; total: number; onWheel: (dx: number) => void;
};

function MediaPage(props: PageProps) {
  const deferred = deferredVideo(props.message);
  const selected = props.mode === 'selected';
  const media = useMedia(props.message, deferred ? false : props.mode === 'cached' ? 'cached' : true,
    props.initial, selected);
  // A failed background fetch shouldn't force Retry on the first visit.
  const wasSelected = useRef(selected);
  useLayoutEffect(() => {
    if (selected && !wasSelected.current && media.uri === null) media.retry();
    wasSelected.current = selected;
  }, [selected, media.uri, media.retry]);
  if (!deferred && props.message.image?.hdrSize !== undefined && media.uri) {
    return <VideoPage {...props} inline={media.uri}/>;
  }
  if (deferred) return <VideoPage {...props}/>;
  // Keep the actual still in the keyed page, including its decode state.
  // Only the selected page may mount a player or own a decoder session.
  return selected || (media.uri && !props.message.image?.kind)
    ? <MediaViewer {...props} {...media}/> : null;
}

function warmStill(image: HTMLImageElement | null) {
  if (image) void image.decode().catch(() => { /* Handled by the img error event. */ });
}

function VideoPage(props: PageProps & { inline?: string }) {
  const { loadVideo } = useChat();
  const [clip, setClip] = useState<{ uri: string; blob: Blob; fallback?: string } | null>();
  const unavailable = clip === null;
  const read = useEffectEvent(async (active: () => boolean) => {
    const download = props.inline ? undefined : await downloadVideo(props.message, loadVideo, active);
    try {
      const file = download?.file ?? inlineVideo(props.inline!);
      const { sdr, hdr } = await videoRenditions(file, props.message.image!);
      return { sdr, hdr: active() && hdr && await canPlayHdr(hdr) ? hdr : undefined, release: download?.release };
    } catch (error) {
      await download?.release();
      const key = download && videoReplayKey(props.message, loadVideo);
      if (key) discardReplay(key);
      throw error;
    }
  });
  const selected = props.mode === 'selected';
  const poster = usePoster(props.message, selected && clip !== null);
  // The keyed page owns its completed object URLs until eviction. Cancel
  // unfinished transfers immediately on navigation, including rapid reversal.
  const cleanup = useRef<(() => Promise<void>) | undefined>(undefined);
  const urls = useRef<string[]>([]);
  useLayoutEffect(() => () => {
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current = [];
    void cleanup.current?.();
    cleanup.current = undefined;
  }, [unavailable]);
  useLayoutEffect(() => {
    if (!selected || unavailable || urls.current.length) return;
    let active = true;
    setClip(undefined);
    void read(() => active).then(({ sdr, hdr, release }) => {
      if (!active) return release?.();
      cleanup.current = release;
      const base = URL.createObjectURL(sdr);
      urls.current.push(base);
      if (hdr) {
        const uri = URL.createObjectURL(hdr);
        urls.current.push(uri);
        setClip({ uri, blob: sdr, fallback: base });
      } else setClip({ uri: base, blob: sdr });
    }).catch(() => { if (active) setClip(null); });
    return () => { active = false; };
  }, [selected, loadVideo, unavailable, props.inline]);
  if (!selected) return null;
  // A positive capability probe doesn't guarantee successful playback. Keep
  // the already downloaded base and fall back exactly once, without a retry.
  const failed = () => {
    if (clip?.fallback) return setClip({ uri: clip.fallback, blob: clip.blob });
    const key = videoReplayKey(props.message, loadVideo);
    if (key) discardReplay(key);
    setClip(null);
  };
  return <MediaViewer {...props} uri={clip === null ? null : clip?.uri} blob={clip?.blob}
    retry={() => setClip(undefined)} failed={failed} notificationThumbnail={props.message.notificationThumbnail} {...poster} />;
}

type Portrait = { uri: string; caption: string; dismiss: () => void; failed: () => void };
type GalleryPage = PageProps & ReturnType<typeof useMedia> & { blob?: Blob };

function MediaViewer(props: GalleryPage | Portrait) {
  const { uri, dismiss, failed } = props;
  const page = 'message' in props ? props : undefined;
  const selected = !page || page.mode === 'selected';
  const { message, initial, navigate, position = 0, total = 1, onWheel, retry, poster, onLoadStart } = page ?? {};
  // A native menu can outlive a change to the chat's permissions.
  const actions = useRef(page);
  useLayoutEffect(() => { actions.current = page; }, [page]);
  const caption = 'caption' in props ? props.caption : props.message.body;
  const gif = message?.image?.kind === 'gif';
  const video = message?.image?.kind === 'video';
  const motionSize = !video && !gif ? message?.image?.motionSize : undefined;
  const [motion, setMotion] = useState<string>();
  const [muted, setMuted] = useState(true);
  const [visible, setVisible] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [player, setPlayer] = useState<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [decoded, setDecoded] = useState<string>();
  const opening = selected && (uri === undefined || (!!uri && (video || gif ? !page?.frameReady : decoded !== uri)));
  const presented = useEffectEvent((source: string) => page?.presented(source));
  const readyFrame = video || gif ? page?.lastPoster : decoded === uri ? uri : undefined;
  useLayoutEffect(() => {
    if (selected && readyFrame) presented(readyFrame);
  }, [selected, readyFrame]);
  const thumbnail = !poster && opening && page?.notificationThumbnail;
  const hasCover = !!(thumbnail || poster);
  useLayoutEffect(() => {
    if (!opening) { setWaiting(false); return; }
    const timer = window.setTimeout(() => setWaiting(true), hasCover ? 600 : 160);
    return () => window.clearTimeout(timer);
  }, [opening, hasCover]);
  const previous = !poster && !thumbnail && opening && page?.previousFrame;
  const preview = thumbnail ? 'data:image/jpeg;base64,' + thumbnail : previous;
  const reply = preview ? undefined : page?.reply;
  const canOpenMenu = !preview && (!!uri || !!page?.showInChat);
  const anchor = useRef<{ x: number; y: number; u: number; v: number } | undefined>(undefined);
  const dimensions = message?.image;
  const aspect = dimensions ? dimensions.width / dimensions.height : 1;
  const [error, setError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const surface = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const menuOpen = useRef(false);
  const visit = useRef(0);
  const touch = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);
  const hide = () => {
    window.clearTimeout(timer.current);
    setVisible(false);
  };
  const show = () => {
    window.clearTimeout(timer.current);
    setVisible(true);
    if (!menuOpen.current) timer.current = window.setTimeout(() => {
      const hud = controls.current;
      if (!hud || hud.matches(':hover, :has(:focus-visible, :active)')) return;
      // A mouse click can leave the seek bar focused without a focus ring.
      // Don't let an invisible slider consume gallery arrows.
      if (video && document.activeElement instanceof HTMLElement && hud.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      hide();
    }, video ? videoControlsIdleMs : 2500);
  };
  const finishMotion = (failed: boolean) => {
    setMotion(undefined);
    if (failed) setError('Couldn’t play this Live Photo.');
  };
  const togglePlayback = () => {
    if (motionSize && uri) {
      if (previous) return;
      show();
      if (motion) return finishMotion(false);
      setError('');
      try {
        const clip = livePhotoVideoURI(uri, motionSize);
        if (!clip) return finishMotion(true);
        setMotion(clip);
      } catch { finishMotion(true); }
      return;
    }
    if (!player) return;
    if (player.paused) void player.play().catch(() => {});
    else player.pause();
  };
  const act = async (action: 'copy' | 'save' | null) => {
    if (!uri || !action || preview) return;
    try {
      setError('');
      const kind = message?.image?.kind;
      if (page?.blob) {
        const active = () => !!surface.current;
        if (action === 'copy') {
          if (page.blob.size > videoCopyLimit) return setError('This video is too large to copy. Use Save As instead.');
          await copyVideo(page.blob, active);
        } else await saveVideo(page.blob, active);
      } else if (action === 'copy') {
        if (kind) await copyClip(uri, kind);
        else await copyPhoto(uri, motionSize);
      } else if (kind) {
        const prefix = 'data:video/mp4;base64,';
        if (!uri.startsWith(prefix)) throw Error();
        await saveFile(kind === 'gif' ? 'GIF.mp4' : 'Video.mp4', uri.slice(prefix.length));
      } else await savePhoto(uri, motionSize);
    } catch { setError(action === 'copy' ? 'Couldn’t copy media.' : 'Couldn’t save media.'); }
  };
  const menu = async (x: number, y: number) => {
    if (!canOpenMenu || menuOpen.current) return;
    const current = visit.current;
    menuOpen.current = true;
    show();
    try {
      const action = uri ? await photoMenu(Math.round(x), Math.round(y), !!reply, !!page?.showInChat, (page?.blob?.size ?? 0) <= videoCopyLimit)
        : await sharedMediaMenu(Math.round(x), Math.round(y)) ? 'showInChat' : null;
      if (!surface.current || current !== visit.current) return;
      if (action === 'reply') actions.current?.reply?.();
      else if (action === 'showInChat') actions.current?.showInChat?.();
      else await act(action);
    } catch { setError('Couldn’t open the menu.'); }
    finally {
      menuOpen.current = false;
      if (surface.current) show();
    }
  };

  // Preserve the media point under the pointer when magnifying. The other
  // axis can remain letterboxed while the first already needs scrolling.
  const magnify = (scale: number, x = innerWidth / 2, y = innerHeight / 2) => {
    if (previous) return;
    const rect = surface.current?.querySelector('img, video')?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    anchor.current = { x, y, u: (x - rect.left) / rect.width, v: (y - rect.top) / rect.height };
    setZoom(Math.min(8, Math.max(1, scale)));
  };
  const pinch = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    magnify(zoom * Math.exp(-event.deltaY / 100), event.clientX, event.clientY);
  });
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    // Another modal, such as an incoming call, can cover the still-open viewer.
    const dialog = event.target instanceof Element && event.target.closest('dialog');
    if (dialog && !dialog.contains(surface.current)) return;
    const command = event.ctrlKey || event.metaKey;
    // Native sliders own their arrow keys. The rest of the viewer pages the gallery.
    if (event.target instanceof HTMLInputElement && event.target.type === 'range' && event.key.startsWith('Arrow')) return;
    if (event.key === 'ArrowLeft') navigate?.(-1);
    else if (event.key === 'ArrowRight') navigate?.(1);
    else if (command && event.key.toLowerCase() === 'r' && reply) reply();
    else if (command && event.key.toLowerCase() === 's') void act('save');
    else if (command && event.key.toLowerCase() === 'c') void act('copy');
    else if (command && event.key.toLowerCase() === 'w') dismiss();
    else if (player && !command && !event.altKey && event.key.toLowerCase() === 'm') {
      show();
      if (!event.repeat) toggleMute(player);
    }
    else if (event.key === 'Enter' && uri === null) retry?.();
    else if (event.key === ' ' && (video || motionSize) && !(event.target instanceof HTMLButtonElement)) {
      if (!event.repeat) togglePlayback();
    }
    else if (event.key === 'Escape') dismiss();
    else if (event.key === 'Tab') show();
    else if (event.key === '+' || event.key === '-') magnify(zoom * (event.key === '+' ? 2 : .5));
    else return;
    if (event.key !== 'Tab') event.preventDefault();
    event.stopPropagation();
  });
  useLayoutEffect(() => {
    if (!selected) {
      setZoom(1);
      setMotion(undefined);
      setMuted(true);
      setError('');
      touch.current = null;
      anchor.current = undefined;
      return;
    }
    show();
    const stage = surface.current!;
    const wheel = (event: WheelEvent) => pinch(event);
    stage.addEventListener('wheel', wheel, { passive: false });
    const listener = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener('keydown', listener, true);
    return () => {
      visit.current++;
      window.clearTimeout(timer.current);
      stage.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', listener, true);
    };
  }, [selected]);
  useLayoutEffect(() => {
    if (!selected) return;
    const stage = surface.current!;
    const point = anchor.current;
    const rect = stage.querySelector('img, video')?.getBoundingClientRect();
    if (!point || !rect) return;
    stage.scrollBy(rect.left + point.u * rect.width - point.x, rect.top + point.v * rect.height - point.y);
    anchor.current = undefined;
  }, [zoom]);
  const still = uri && !gif && !video ? <img alt={caption || 'Photo'} src={uri}
    ref={selected ? undefined : warmStill} onLoad={() => setDecoded(uri)}
    onError={failed} draggable={false}/> : null;
  // Match the active DOM hierarchy so promotion keeps the very same img.
  // No hidden HUD, player, shortcuts, or document listeners.
  if (!selected) return <div hidden><div>{still}</div></div>;
  return <div className="chat-viewer" onMouseMove={show} onFocus={show} data-hud={visible || !!error || (video && !playing)} data-video={video}>
    <div className="chat-viewer-stage" ref={surface} data-zoom={zoom > 1}
      style={{ '--aspect': aspect, '--zoom': zoom } as CSSProperties}
      onClick={e => {
        if (previous || dragged.current || e.target instanceof HTMLButtonElement) return;
        if (e.target === e.currentTarget && uri && zoom === 1) return dismiss();
        if (video || !visible) show();
        else hide();
      }}
      onDoubleClick={e => {
        e.preventDefault();
        if (uri && !dragged.current) magnify(zoom > 1 ? 1 : 2, e.clientX, e.clientY);
      }}
      onContextMenu={e => {
        e.preventDefault();
        e.stopPropagation();
        touch.current = null;
        void menu(e.clientX, e.clientY);
      }}
      onPointerDown={e => {
        dragged.current = false;
        const stage = e.currentTarget;
        if (!e.isPrimary || e.button !== 0) return;
        touch.current = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
        if (zoom > 1) stage.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e => {
        const start = touch.current;
        if (!start || !e.isPrimary) return;
        if (!(e.buttons & 1)) {
          touch.current = null;
          return;
        }
        const dx = start.x - e.clientX, dy = start.y - e.clientY;
        if (Math.hypot(dx, dy) > 5) dragged.current = true;
        if (zoom > 1) e.currentTarget.scrollTo(start.left + dx, start.top + dy);
      }}
      onPointerCancel={() => { touch.current = null; }}
      onPointerUp={e => {
        const start = touch.current;
        touch.current = null;
        if (!start || zoom > 1) return;
        const delta = start.x - e.clientX;
        if (Math.abs(delta) > Math.max(65, Math.abs(start.y - e.clientY))) navigate?.(Math.sign(delta));
      }}
      onWheel={e => {
        if (zoom === 1 && !e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) onWheel?.(e.deltaX);
      }}>
      {uri === null ? <button onClick={retry}>Retry</button> : !uri ? null
        : gif || video ? <video ref={video ? setPlayer : watchGalleryGif} aria-label={caption || (gif ? 'GIF' : 'Video')} src={uri}
          autoPlay={video && initial !== undefined} muted={gif} loop={gif} playsInline disablePictureInPicture
          disableRemotePlayback onPlay={video ? () => { setPlaying(true); show(); } : undefined}
          onPause={video ? () => setPlaying(false) : undefined} onError={failed} onLoadStart={onLoadStart}/>
        : still}
      {preview && <img alt="" src={preview} inert draggable={false} style={{ pointerEvents: 'none' }}
        className={previous ? 'chat-previous-frame' : undefined}/>}
      {uri && !!motionSize && motion && <MotionClip src={motion} muted={muted} finish={finishMotion}/>}
      {poster}
      {message && uri === undefined && waiting && <PhotoDownload message={message}/>}
    </div>
    <div className="chat-hud" ref={controls}>
      {uri && !!motionSize && !previous && <div className="chat-motion-controls" data-glass="toolbar" role="group" aria-label="Live Photo">
        <Glass/>
        <button aria-label={motion ? 'Stop Live Photo' : 'Play Live Photo'} title={motion ? 'Stop Live Photo' : 'Play Live Photo'}
          onClick={togglePlayback}>
          {motion ? <Square fill="currentColor"/> : <MotionSymbol/>}
        </button>
        <button aria-label={muted ? 'Unmute Live Photo' : 'Mute Live Photo'} title={muted ? 'Unmute Live Photo' : 'Mute Live Photo'}
          onClick={() => setMuted(!muted)}>
          {muted ? <VolumeX/> : <Volume2/>}
        </button>
      </div>}
      <div data-glass="toolbar" role="group" aria-label={total > 1 ? 'Media ' + (position + 1) + ' of ' + total : 'Media'}>
        <Glass/>
        {reply && <button aria-label="Reply" title="Reply (Ctrl+R)" aria-keyshortcuts="Control+R" onClick={reply}><Reply/></button>}
        <button aria-label="More actions" aria-haspopup="menu" title="More actions" disabled={!canOpenMenu}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            void menu(rect.left + rect.width / 2, rect.bottom + 6);
          }}><Ellipsis/></button>
        <button aria-label="Close" onClick={dismiss}><X/></button>
      </div>
      {player && <VideoControls player={player} playing={playing} toggle={togglePlayback}/>}
      {position > 0 && <button aria-label="Previous media" onClick={() => navigate?.(-1)}><ChevronLeft/></button>}
      {position < total - 1 && <button aria-label="Next media" onClick={() => navigate?.(1)}><ChevronRight/></button>}
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}

function MediaDialog({ label, dismiss, children }: { label: string; dismiss: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus({ preventScroll: true });
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="chat-dialog" aria-label={label}
    onCancel={event => { event.stopPropagation(); dismiss(); }}>{children}<NodeRoute /></dialog>;
}

export function ProfilePhoto({ photo, name, dismiss }: { photo: string; name: string; dismiss: () => void }) {
  return <MediaDialog label="Profile photo" dismiss={dismiss}>
    <MediaViewer uri={avatarUri(photo)} caption={name} dismiss={dismiss} failed={dismiss} />
  </MediaDialog>;
}

export function Gallery({ items, start, dismiss, reply, showInChat }: {
  showInChat?: (message: Message) => void;
  items: Message[]; start: PhotoSelection; dismiss: () => void; reply?: (key: string) => void;
}) {
  const initialKey = galleryKey(start.message);
  const [key, setKey] = useState(initialKey);
  const cursor = galleryWindow(items, key);
  const { index, previous, next } = cursor;
  const { account, connection, nodePath, prioritizeMedia } = useChat();
  const [owner] = useState(account.id);
  const [frame, setFrame] = useState<{ key: string; uri: string }>();
  const pages = owner === account.id && connection !== 'revoked'
    ? galleryPages(cursor, connection === 'online' ? nodePath : undefined) : [];
  if (frame && !pages.some(({ item }) => galleryKey(item) === frame.key)) setFrame(undefined);
  // A short, inert transition under slow progress. Drop it entirely on a
  // stall, even when the neighboring page is still available.
  useLayoutEffect(() => {
    if (!frame || frame.key === key) return;
    const timer = window.setTimeout(() => setFrame(undefined), 1200);
    return () => window.clearTimeout(timer);
  }, [key, frame]);
  const selected = pages.length ? key : undefined;
  const latestItems = useEffectEvent(() => items);
  useLayoutEffect(() => {
    if (selected) return prioritizeMedia?.(selected, latestItems());
  }, [prioritizeMedia, selected]);
  const navigate = (step: number) => {
    const neighbor = step < 0 ? previous : next;
    if (neighbor) setKey(galleryKey(neighbor));
  };
  // Keep momentum across page remounts so one trackpad swipe advances once.
  const wheel = useRef({ at: 0, delta: 0, moved: false });
  function onWheel(dx: number) {
    const now = performance.now();
    const gesture = wheel.current;
    if (now - gesture.at > 180) {
      gesture.delta = 0;
      gesture.moved = false;
    }
    gesture.at = now;
    gesture.delta += dx;
    if (!gesture.moved && Math.abs(gesture.delta) >= 36) {
      gesture.moved = true;
      navigate(Math.sign(gesture.delta));
    }
  }
  useLayoutEffect(() => { if (!pages.length) dismiss(); }, [pages.length, dismiss]);
  return <MediaDialog label="Media" dismiss={dismiss}>
    {pages.map(({ item, mode }) => <MediaPage key={galleryKey(item)} message={item} mode={mode}
      initial={galleryKey(item) === initialKey ? start.uri : undefined}
      showInChat={mode === 'selected' && showInChat && canShowInChat(item) ? () => showInChat(item) : undefined}
      reply={mode === 'selected' && reply && photoQuote(item) ? () => reply(galleryKey(item)) : undefined}
      previousFrame={frame?.key !== key ? frame?.uri : undefined}
      presented={uri => setFrame({ key, uri })}
      dismiss={dismiss} position={index} total={items.length} navigate={navigate} onWheel={onWheel}/>)}
  </MediaDialog>;
}
