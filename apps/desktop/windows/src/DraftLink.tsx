import { useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import type { ComposerCard } from '../../../mobile/links/composerPreview';
import { draftLink } from '../../shared/draftLink';

export function DraftLink({ card, reply, dismiss }: {
  card: ComposerCard; reply: boolean; dismiss: () => void;
}) {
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
  const { title, host, address, compact, label, image, loading, width, artwork } = draftLink(card, height, widthAvailable, reply);
  return <div ref={root} className="draft-link" style={{ width }}>
    <div role="status" aria-label={label}>
      <div className="draft-link-art" style={{ height: artwork }}>
        {artwork > 0 && <img style={{ width, height: artwork }} src={image} alt="" draggable={false} />}
      </div>
      <div className="draft-link-title" data-wide={!!artwork || undefined} style={{ paddingRight: artwork ? 10 : 38 }}>
        {compact && <img src={image} width={44} height={44} alt="" draggable={false} />}
        <div>
          {loading ? <LoaderCircle size={16} className="chat-spinner" aria-hidden /> : <strong dir="auto">{title}</strong>}
          {address && <div dir="auto">{address}</div>}
          <span>{host}</span>
        </div>
      </div>
    </div>
    <button type="button" aria-label="Remove link preview" onMouseDown={e => e.preventDefault()} onClick={dismiss}>
      <X size={13} strokeWidth={2.5} aria-hidden />
    </button>
  </div>;
}
