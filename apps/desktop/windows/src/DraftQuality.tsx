import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type Ref } from 'react';
import { Check, ChevronRight, FileText, Pause, Play, X } from 'lucide-react';
import { mediaQualityLabel, type MediaQuality } from '../../../mobile/mediaQuality';
import { mediaLabel, mediaUri, type ChatImage } from '../../../mobile/model';
import { desktopQualityEditor, desktopQualityLayout as layout, type DesktopMediaItem } from '../../shared/desktopMedia';
import type { useDesktopDraft } from '../../shared/useDesktopDraft';
import { gifPreview, previewVideoUrl } from './chatPhotos';
import { Dialog } from './Dialog';
import './draftQuality.css';

type Media = ReturnType<typeof useDesktopDraft>['media'];
const stacked = window.matchMedia('(width < ' + layout.splitWidth + 'px)');
function subscribeLayout(listener: () => void) {
  stacked.addEventListener('change', listener);
  return () => stacked.removeEventListener('change', listener);
}
const dimensions = {
  '--quality-width': layout.width + 'px',
  '--quality-padding': layout.padding + 'px',
  '--quality-radius': layout.radius + 'px',
  '--quality-row': layout.row + 'px',
  '--quality-button': layout.button + 'px',
  '--quality-check': layout.selector + 'px',
  '--quality-gap': layout.gap + 'px',
  '--quality-scope': layout.scopeHeight + 'px',
  '--quality-ordinal': layout.ordinal + 'px',
} as CSSProperties;

export function DraftStrip({ images, strip, media, disabled, open, remove }: {
  images: ChatImage[]; strip: Ref<HTMLDivElement>; media: Media; disabled: boolean;
  open: (id: string) => void; remove: (index: number) => void;
}) {
  const unsupported = media.items.find(item => !item.choices.includes(item.quality));
  return <>
    <div className="chat-strip" ref={strip} style={dimensions}>
      {images.map((image, index) => {
        const item = media.items.find(row => row.index === index);
        const type = item?.kind === 'video' ? 'video' : mediaLabel(image).toLowerCase();
        const uri = mediaUri(image, image.jpeg);
        const thumb = image.kind ? <video src={uri} muted playsInline loop={image.kind === 'gif'}
          ref={image.kind === 'gif' ? gifPreview : undefined} aria-label={mediaLabel(image) + ' ' + (index + 1)}/>
          : <img src={uri} alt={'Attachment ' + (index + 1)}/>;
        return <div key={item?.id ?? 'legacy-' + index}>
          {item ? <button className="draft-thumb-preview" aria-label={'Preview ' + type + ' ' + (index + 1)}
            aria-description={item.choices.includes(item.quality) ? mediaQualityLabel(item.quality) : 'Choose quality'}
            aria-haspopup="dialog" disabled={disabled} onClick={event => {
              // Don't focus the caption before opening the dialog. Chromium
              // would carry the textarea's keyboard ring into a pointer tap.
              event.stopPropagation();
              open(item.id);
            }}>
            {thumb}
            {type === 'video' && <Play size={22} fill="currentColor" aria-hidden/>}
          </button> : thumb}
          {images.length > 1 && <span className="draft-thumb-number" aria-hidden>{index + 1}</span>}
          <button className="draft-thumb-remove" aria-label={'Remove ' + type + ' ' + (index + 1)}
            disabled={disabled} onClick={() => remove(index)}><X size={14}/></button>
        </div>;
      })}
    </div>
    {unsupported && <div className="chat-notice" role="status">
      Choose a different quality for attachment {unsupported.index + 1}.
    </div>}
  </>;
}

function MutedPreview({ url, poster }: { url: string; poster: string }) {
  const player = useRef<HTMLVideoElement>(null);
  const [playing, play] = useState(false);
  const [failed, fail] = useState(false);
  useEffect(() => {
    const video = player.current;
    if (!video) return;
    const controller = new AbortController();
    const { signal } = controller;
    // Electron can keep the document visible when the window goes to tray.
    const pauseIfHidden = () => {
      if (document.hidden || document.documentElement.hasAttribute('data-window-hidden')) video.pause();
    };
    document.addEventListener('visibilitychange', pauseIfHidden, { signal });
    document.addEventListener('pepper-window-visibility', pauseIfHidden, { signal });
    video.addEventListener('play', pauseIfHidden, { signal });
    pauseIfHidden();
    return () => {
      controller.abort();
      video.pause();
    };
  }, [failed, url]);
  if (failed) return <img src={poster} alt="Video preview unavailable" draggable={false}/>;
  return <button aria-label={playing ? 'Pause preview' : 'Play muted preview'} onClick={() => {
    const video = player.current!;
    if (video.paused) void video.play().catch(error => {
      if (error.name !== 'AbortError') fail(true);
    });
    else video.pause();
  }}>
    <video ref={player} src={url} poster={poster} playsInline muted loop disablePictureInPicture preload="metadata"
      onPlaying={() => play(true)} onPause={() => play(false)} onError={() => fail(true)}/>
    {playing ? <Pause size={42} fill="currentColor"/> : <Play size={42} fill="currentColor"/>}
  </button>;
}

export function DraftQuality({ images, media, item, apply, attachOriginal, dismiss }: {
  images: ChatImage[]; media: Media; item: DesktopMediaItem;
  apply: (quality: MediaQuality, id?: string) => void;
  attachOriginal: (id: string) => void;
  dismiss: () => void;
}) {
  const narrow = useSyncExternalStore(subscribeLayout, () => stacked.matches);
  const image = images[item.index];
  const [selected, select] = useState(item.quality);
  const [all, setAll] = useState(false);
  const editor = desktopQualityEditor(media.items, images, item.id, all, selected);
  const { rows, canConfirm } = editor;
  const [confirming, confirm] = useState(false);
  const title = editor.all ? 'Media quality' : item.kind === 'video' ? 'Video quality' : 'Photo quality';
  const original = images.length === 1 && item.originalAvailable;
  const video = previewVideoUrl(image);

  function commit() {
    if (canConfirm) apply(selected, editor.all ? undefined : item.id);
  }

  return <Dialog aria-label={title} className="draft-quality" style={dimensions}
    onClick={e => { if (e.target === e.currentTarget) dismiss(); }}
    data-preview={narrow ? 'stacked' : 'split'} dismiss={dismiss}>
    <div className="draft-quality-preview"
      style={{ '--preview-aspect': item.width / item.height } as CSSProperties}>
      {video && !confirming ? <MutedPreview url={video} poster={mediaUri(image, image.jpeg)}/> :
        <img src={mediaUri(image, image.jpeg)} alt="Attachment preview" draggable={false}/>}
    </div>
    <div className="draft-quality-options" onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        if (!event.repeat) commit();
      }
    }}>
      <header>
        <button aria-label="Cancel quality changes" onClick={dismiss}><X size={17}/></button>
        <strong>{title}</strong>
      </header>
      <div className="draft-quality-choices" role="radiogroup" aria-label={title}>
        {rows.map(row => <label key={row.quality}>
          <input name="quality" type="radio" value={row.quality} checked={selected === row.quality}
            data-initial-focus={selected === row.quality || (!canConfirm && row === rows[0])}
            onChange={event => {
              event.currentTarget.focus({ preventScroll: true });
              select(row.quality);
            }}/>
          <span className="draft-quality-mark" aria-hidden><Check size={13} strokeWidth={3}/></span>
          <span><strong>{row.label}</strong><small>{row.detail}</small></span>
          <span className="draft-quality-size">{row.size}</span>
        </label>)}
      </div>
      {!rows.length && <p>No quality options are available for this item.</p>}
      {editor.canApplyAll && <label className="draft-quality-scope">
        <input type="checkbox" checked={editor.all} onChange={event => setAll(event.currentTarget.checked)}/>
        <span className="draft-quality-mark" aria-hidden><Check size={13} strokeWidth={3}/></span>
        Apply to all {editor.count}
      </label>}
      <button className="draft-quality-apply" aria-label="Apply quality" disabled={!canConfirm}
        onClick={commit}><Check size={18} strokeWidth={2.5}/></button>
      {original && <button className="draft-quality-file" aria-haspopup="dialog" onClick={() => confirm(true)}>
        <FileText size={17}/>Send original as file<ChevronRight size={15}/>
      </button>}
    </div>
    {confirming && original && <Dialog className="draft-quality-confirm" aria-label="Attach original file?"
      aria-describedby="original-warning" dismiss={() => confirm(false)}>
      <strong>Attach original file?</strong>
      <p id="original-warning">The file may include your location, camera details, embedded motion and sound. It will replace the preview in your draft.</p>
      <div className="win-buttons">
        <button className="win-action" data-initial-focus="true" onClick={() => confirm(false)}>Cancel</button>
        <button className="win-action primary" onClick={() => attachOriginal(item.id)}>Attach original</button>
      </div>
    </Dialog>}
  </Dialog>;
}
