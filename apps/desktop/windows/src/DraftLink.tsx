import { useLayoutEffect, useRef, useState } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import type { ComposerCard } from '../../../mobile/links/composerPreview';
import { draftLink } from '../../shared/draftLink';

export function DraftLink({ card, dismiss }: {
  card: ComposerCard; dismiss: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [[height, widthAvailable], setSize] = useState([window.innerHeight, 324]);
  useLayoutEffect(() => {
    const field = root.current!.parentElement!;
    const resize = () => setSize([window.innerHeight, field.clientWidth]);
    const observer = new ResizeObserver(resize);
    observer.observe(field);
    window.addEventListener('resize', resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, []);
  const { title, host, label, image, loading, width, artwork } = draftLink(card, height, widthAvailable);
  return <div ref={root} className="draft-link" style={{ width }}>
    <div role="status" aria-label={label}>
      <div className="draft-link-art" style={{ height: artwork }}>
        {image && <img style={{ width, height: artwork }} src={image} alt="" draggable={false} />}
      </div>
      <div className="draft-link-title" style={{ paddingRight: image ? 10 : 38 }}>
        {loading ? <LoaderCircle size={16} className="chat-spinner" aria-hidden /> : <strong dir="auto">{title}</strong>}
        <span>{host}</span>
      </div>
    </div>
    <button type="button" aria-label="Remove link preview" onMouseDown={e => e.preventDefault()} onClick={dismiss}>
      <X size={13} strokeWidth={2.5} aria-hidden />
    </button>
  </div>;
}
