import { useContext, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Glass } from './Glass';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import { gifFadeMs, gifHoldMs, useGifGrids, type GifItem, type useInlineGif } from '../../../mobile/inlineGif';
import { GifPosterContext } from './gifPosters';

type Select = (item: GifItem, origin: DOMRect) => void;

// Pointer capture keeps delivery on the original button. Hit-test separately
// under the transparent preview so a drag can inspect adjacent loaded tiles.
function usePeek(search: ReturnType<typeof useInlineGif>, select: Select) {
  const [preview, show] = useState<GifItem | null>(null);
  const held = useRef<(() => void) | null>(null);
  // Pagination can finish between pointerdown and pointerup. Keep tracking
  // the same gesture, with the current tiles and send handler.
  const current = useRef({ items: search.items, select });
  useLayoutEffect(() => { current.current = { items: search.items, select }; }, [search.items, select]);
  useLayoutEffect(() => () => held.current?.(), [search.query, search.peer, search.sending]);

  function start(e: PointerEvent<HTMLDivElement>) {
    held.current?.();
    if (!e.isPrimary || e.button !== 0 || search.stale || search.sending) return;
    const grid = e.currentTarget;
    const tile = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>('button[data-gif]');
      if (!hit || !grid.contains(hit) || hit.disabled) return;
      const item = current.current.items.find(item => item.id === hit.dataset.gif);
      return item && { button: hit, item };
    };
    const { pointerId: id, clientX: x, clientY: y, timeStamp } = e;
    const source = tile(x, y);
    if (!source) return;
    const { button, item } = source;
    button.setPointerCapture(id);
    const listeners = new AbortController();
    const { signal } = listeners;
    let open = false;
    const timer = setTimeout(() => { open = true; show(item); }, gifHoldMs);
    function cancel() {
      listeners.abort();
      clearTimeout(timer);
      held.current = null;
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      if (open) show(null);
    }
    held.current = cancel;
    button.addEventListener('pointermove', event => {
      if (event.pointerId !== id) return;
      if (!open) {
        if (Math.hypot(event.clientX - x, event.clientY - y) > 10) cancel();
        return;
      }
      const over = tile(event.clientX, event.clientY);
      if (over) show(over.item);
    }, { signal });
    button.addEventListener('pointerup', event => {
      if (event.pointerId !== id) return;
      cancel();
      if (open || event.timeStamp - timeStamp >= gifHoldMs) return;
      const target = tile(event.clientX, event.clientY);
      if (target?.button === button) current.current.select(target.item, button.getBoundingClientRect());
    }, { signal });
    button.addEventListener('pointercancel', cancel, { signal });
    button.addEventListener('lostpointercapture', cancel, { signal });
    window.addEventListener('blur', cancel, { signal });
    window.addEventListener('resize', cancel, { signal });
    window.addEventListener('keydown', cancel, { signal, capture: true });
    grid.addEventListener('scroll', cancel, { signal, capture: true });
    document.addEventListener('visibilitychange', cancel, { signal });
  }
  return { preview, start };
}

function GifTile({ item, width, height, disabled, select, ready }: {
  item: GifItem; width: number; height: number; disabled: boolean; select: Select; ready?: (id: string) => void;
}) {
  const [preview, setPreview] = useState<'loading' | 'ready' | 'failed'>('loading');
  const failed = preview === 'failed';
  const posters = useContext(GifPosterContext)?.previews;
  const poster = preview === 'loading' && posters?.get(item.id);
  return <button data-gif={preview === 'ready' ? item.id : undefined} style={{ width, height }}
    aria-label={failed ? 'Retry preview' : item.description || 'Send GIF'}
    disabled={disabled || preview === 'loading'} onClick={e => {
      if (failed) setPreview('loading');
      // Pointer releases are handled above. Only keyboard or assistive
      // activation may send from the click synthesized after pointerup.
      else if (e.detail === 0) select(item, e.currentTarget.getBoundingClientRect());
    }}>
    {failed ? <RefreshCw size={17}/> :
      <img loading="lazy" draggable={false} crossOrigin="anonymous" referrerPolicy="no-referrer" src={item.preview} alt=""
        onLoad={e => {
          setPreview('ready');
          posters?.capture(item.id, e.currentTarget);
          ready?.(item.id);
        }} onError={() => { setPreview('failed'); ready?.(item.id); }}/>}
    {poster && <img className="chat-gif-poster" alt="" src={poster}/>}
  </button>;
}

export function GifPanel({ search, select }: { search: ReturnType<typeof useInlineGif>; select: Select }) {
  const { items, loading, error, more, retry, sending } = search;
  const list = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = list.current!;
    const resize = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  const grids = useGifGrids(search, width, Math.min(112, width / 3), 3);
  const { preview, start } = usePeek(search, select);
  return <div className="chat-gifs chat-glass" role="region" aria-label="GIFs" aria-busy={loading || sending}
    onMouseDown={e => e.preventDefault()}>
    <Glass/>
    <div ref={list} style={{ position: 'relative', height: '100%' }} onPointerDown={start}
      onContextMenu={e => e.preventDefault()}>
      {grids.map(grid => <div className="chat-gif-list" key={grid.key} inert={grid.hidden}
        style={{ position: 'absolute', inset: 0, opacity: grid.hidden ? 0 : 1 }}
        onScroll={e => {
          const el = e.currentTarget;
          if (!grid.disabled && !loading && !error && el.scrollHeight - el.scrollTop - el.clientHeight < 140) more();
        }}>
        {grid.rows.map(row => <div className="chat-gif-row" key={row[0].item.id}>
          {row.map(tile => <GifTile key={tile.item.id} {...tile} disabled={grid.disabled} select={select} ready={grid.ready}/>)}
        </div>)}
        {error ? <button className="chat-gif-status" onClick={retry}>{error} · Retry</button>
          : !items.length && !loading && <div className="chat-gif-status" role="status">No GIFs found</div>}
      </div>)}
    </div>
    {((loading && !items.length) || sending) && <div className="chat-gif-progress" role="status" aria-label={sending ? 'Sending GIF' : 'Loading GIFs'}>
      <LoaderCircle size={18}/>
    </div>}
    {preview && createPortal(<div className="chat-gif-peek" aria-hidden style={{ animationDuration: gifFadeMs + 'ms' }}>
      <img src={preview.preview} alt="" crossOrigin="anonymous" referrerPolicy="no-referrer" draggable={false} />
    </div>, document.body)}
  </div>;
}
