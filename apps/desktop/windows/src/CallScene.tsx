import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from 'lucide-react';
import { maxScreenZoom, sceneTransform } from '../../shared/presentation';
import { usePresentation, type PresentationProps } from '../../shared/usePresentation';
import { useCameraPreview, type PreviewCorner } from '../../shared/useCameraPreview';
import { setCallScene } from './shell';

// The decoder and video surface belong to the native window. Its child
// surface cannot be clipped by DOM overlays, so withdraw the whole rectangle
// when another modal takes over. Only renew while the call is visible.
export function CallScene(props: PresentationProps & { source: 'camera' | 'screen' | 'local'; preview: boolean; corner: PreviewCorner }) {
  const { callId, name, source, saved, width, height } = props;
  const screen = source === 'screen';
  const label = source === 'local' ? 'Your camera' : name + (screen ? ' shared screen' : ' camera');
  const stage = useRef<HTMLDivElement>(null);
  const { zoom, frame, resize, command, zoomed, begin, pan, end } = usePresentation(props);
  const inset = useCameraPreview(props.corner, source !== 'local' && !zoomed && props.preview);
  const { rect, resize: resizePreview } = inset;
  const [waiting, setWaiting] = useState(false);
  // A Linux WebContentsView owns the pixels. Forward only the drag into
  // the shared presentation model, never dispatch a synthetic click.
  const surfaceDrag = useEffectEvent((event: Event) => {
    const { type, x, y } = (event as CustomEvent).detail;
    if (type === 'mouseUp') end();
    else if (zoomed && type === 'mouseDown') begin(x, y);
    else if (zoomed && type === 'mouseMove') pan(x, y);
  });
  useLayoutEffect(() => {
    if (!screen) return;
    const listener = (event: Event) => surfaceDrag(event);
    document.addEventListener('pepper-picture-pan', listener);
    return () => document.removeEventListener('pepper-picture-pan', listener);
  }, [screen]);
  const refresh = useRef<() => void>(null);
  const transform = useEffectEvent((w: number, h: number) =>
    ({ ...sceneTransform({ width: w, height: h }, { width, height }, saved.current),
      ...(rect && rect.x + rect.width <= w && rect.y + rect.height <= h ? { preview: rect } : {}) }));
  // Linux draws on a separate surface above the renderer. Its preload
  // forwards only the pointer stream, in scene-local CSS coordinates.
  const fromSurface = useEffectEvent((event: Event) => {
    if (!rect) return;
    const { type, x, y } = (event as CustomEvent).detail;
    if (type === 'mouseDown' && x >= rect.x && x <= rect.x + rect.width &&
        y >= rect.y && y <= rect.y + rect.height) inset.begin(x, y);
    else if (type === 'mouseMove') inset.pan(x, y);
    else if (type === 'mouseUp') inset.end();
  });
  useLayoutEffect(() => {
    document.addEventListener('pepper-preview-pan', fromSurface);
    return () => document.removeEventListener('pepper-preview-pan', fromSurface);
  }, []);
  useLayoutEffect(() => {
    const host = stage.current;
    const send = setCallScene;
    if (!host || !send) return;
    let sequence = 0;
    let visible = false;
    const clear = () => {
      sequence++;
      if (visible) void send(callId, null).catch(() => {});
      visible = false;
    };
    const update = () => {
      const { x, y, width: w, height: h } = host.getBoundingClientRect();
      if (document.hidden || !w || !h || x < 0 || y < 0 || x + w > innerWidth || y + h > innerHeight ||
          !host.contains(document.elementFromPoint(x + w / 2, y + h / 2))) {
        clear();
        return;
      }
      const request = ++sequence;
      visible = true;
      void send(callId, { x, y, width: w, height: h, ...transform(w, h) }).catch(() => false).then(shown => {
        if (request === sequence) setWaiting(!shown);
      });
    };
    refresh.current = update;
    const size = new ResizeObserver(() => {
      const rect = host.getBoundingClientRect();
      resize({ width: rect.width, height: rect.height });
      resizePreview({ width: rect.width, height: rect.height });
      update();
    });
    size.observe(host);
    const overlays = new MutationObserver(update);
    overlays.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    document.addEventListener('visibilitychange', update);
    document.addEventListener('fullscreenchange', update);
    const timer = window.setInterval(update, 500);
    return () => {
      refresh.current = null;
      clearInterval(timer);
      size.disconnect();
      overlays.disconnect();
      document.removeEventListener('visibilitychange', update);
      document.removeEventListener('fullscreenchange', update);
      clear();
    };
  }, [callId, resize, resizePreview]);
  useLayoutEffect(() => { refresh.current?.(); }, [zoom, width, height, rect?.x, rect?.y, rect?.width, rect?.height]);

  return <>
    <div ref={stage} className="call-scene" role={rect ? 'group' : 'img'} aria-label={label}
      data-zoomed={zoomed || undefined} onPointerDown={e => {
        if (!zoomed || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        begin(e.clientX, e.clientY);
      }} onPointerMove={e => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) pan(e.clientX, e.clientY);
      }} onLostPointerCapture={end}>
      {waiting && 'Waiting for video…'}
      {rect && <button type="button" aria-label={inset.label} className="camera-preview"
        title="Move your camera preview by dragging or using arrow keys"
        style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          inset.begin(e.clientX, e.clientY);
        }} onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) inset.pan(e.clientX, e.clientY);
        }} onPointerCancel={inset.cancel} onLostPointerCapture={inset.end}
        onClick={e => { if (!e.detail) inset.cycle(); }}
        onKeyDown={e => {
          if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || !inset.key(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
        }}/>}

    </div>
    {screen && <div className="call-zoom" role="group" aria-label="Shared screen zoom">
      <button aria-label="Zoom out" title="Zoom out (−)" aria-disabled={!zoomed} onClick={() => zoomed && command('-')}><Minus/></button>
      <span>{Math.round(zoom.scale * 100)}%</span>
      <button aria-label="Zoom in" title="Zoom in (+), then drag or use arrow keys" aria-disabled={!frame || zoom.scale >= maxScreenZoom}
        onClick={() => frame && zoom.scale < maxScreenZoom && command('+')}><Plus/></button>
      <button aria-label="Fit shared screen to window" title="Fit to window (0)" aria-disabled={!zoomed} onClick={() => zoomed && command('0')}>Fit</button>
      {/* Windows' native child window can consume drags. Keep pan targets outside it. */}
      {Object.entries({ Left: ArrowLeft, Up: ArrowUp, Down: ArrowDown, Right: ArrowRight }).map(([direction, Icon]) =>
        <button key={direction} aria-label={'Pan ' + direction.toLowerCase()} aria-disabled={!zoomed}
          onClick={() => zoomed && command('Arrow' + direction)}><Icon/></button>)}
    </div>}
  </>;
}
