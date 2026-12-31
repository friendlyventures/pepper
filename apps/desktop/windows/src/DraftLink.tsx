import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { ComposerCard } from '../../../mobile/links/composerPreview';
import { draftLink, pendingArtDelay } from '../../shared/draftLink';

type Props = { card?: ComposerCard; reply: boolean; dismiss: () => void };

// Keep only the measured slot when a lookup fails or is dismissed. Sending
// unmounts the slot entirely so the real row owns the next frame.
export function DraftLink({ card, ...props }: Props) {
  const slot = useRef<HTMLDivElement>(null);
  const visible = !!card;
  useLayoutEffect(() => {
    const node = slot.current!;
    const preview = node.firstElementChild;
    if (!preview) { node.style.removeProperty('--link-height'); return; }
    const resize = () => { node.style.setProperty('--link-height', preview.getBoundingClientRect().height + 8 + 'px'); };
    const observer = new ResizeObserver(resize);
    observer.observe(preview);
    resize();
    return () => observer.disconnect();
  }, [visible]);
  return <div className="draft-link-slot" ref={slot}>{card && <Preview {...props} card={card} />}</div>;
}

function Preview({ card, reply, dismiss }: Required<Props>) {
  const root = useRef<HTMLDivElement>(null);
  const [[height, widthAvailable], setSize] = useState([window.innerHeight, 324]);
  useLayoutEffect(() => {
    const field = root.current!.parentElement!;
    const resize = () => {
      const height = window.innerHeight;
      const width = field.clientWidth;
      setSize(old => old[0] === height && old[1] === width ? old : [height, width]);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(field);
    window.addEventListener('resize', resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, []);
  const { title, host, address, compact, label, image, loading, width, artwork: reserved } = draftLink(card, height, widthAvailable, reply);
  // Fast metadata-only lookups never need a blank picture frame.
  const [waiting, setWaiting] = useState(loading);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setWaiting(false), pendingArtDelay);
    return () => clearTimeout(timer);
  }, [loading]);
  const artwork = loading && waiting ? 0 : reserved;
  return <div ref={root} className="draft-link" style={{ width }} data-loading={loading || undefined}>
    <div role="status" aria-label={label}>
      <div className="draft-link-art" style={{ height: artwork }}>
        {artwork > 0 && image && <img style={{ width, height: artwork }} src={image} alt="" draggable={false} />}
      </div>
      <div className="draft-link-title" data-wide={!!artwork || undefined} style={{ paddingRight: artwork ? 10 : 38 }}>
        {compact && (image ? <img src={image} width={44} height={44} alt="" draggable={false} /> :
          <div className="link-placeholder" style={{ width: 44, height: 44 }} aria-hidden />)}
        <div>
          {!address && <span>{host}</span>}
          {loading ? <div className="link-placeholder-title" aria-hidden /> : <strong dir="auto">{title}</strong>}
          {address && <div dir="auto">{address}</div>}
          {address && <span>{host}</span>}
        </div>
      </div>
    </div>
    <button type="button" aria-label="Remove link preview" onMouseDown={e => e.preventDefault()} onClick={dismiss}>
      <X size={13} strokeWidth={2.5} aria-hidden />
    </button>
  </div>;
}
