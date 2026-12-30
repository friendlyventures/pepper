import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, Maximize, Minimize, Minus, Pin, Plus } from 'lucide-react';
import {
  fitScreen, maxScreenZoom, panScreen, pixelViewport, presentationKey, sceneTransform,
} from '../../shared/presentation';
import './callWindow.css';

type Size = { width: number; height: number };
type State = Size & { source: 'camera' | 'screen' | 'off'; fullscreen: boolean; pinned: boolean };
type Rect = Size & { x: number; y: number; zoom: number; panX: number; panY: number };

interface Bridge {
  ready(): void;
  listen(callback: (state: State) => void): () => void;
  onPan(callback: (type: string, x: number, y: number) => void): () => void;
  action(name: 'close' | 'fullscreen' | 'pin'): void;
  scene(rect: Rect | null): void;
}

const viewer = (window as unknown as { callViewer: Bridge }).callViewer;

function Viewer({ state }: { state: State }) {
  const { source, width, height, fullscreen, pinned } = state;
  const stage = useRef<HTMLElement>(null);
  const [port, setPort] = useState({ width: 0, height: 0, dpr: 1 });
  const [position, setPosition] = useState(fitScreen);
  const [actual, setActual] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const available = source !== 'off' && width > 0 && height > 0;
  const pixels = available && pixelViewport(port, state, port.dpr);
  const target = actual && pixels;
  const area = target || port;
  const scale = target ? target.scale : actual ? 1 : position.scale;
  // Report physical pixel scale, so Actual size always reads 100%.
  const percent = available ? Math.round(100 * scale * Math.min(area.width / width, area.height / height) * port.dpr) : 0;
  const zoom = { ...position, scale };
  const canPan = scale > 1;
  const fit = !target && !canPan;

  function command(key: string) {
    if (!available) return;
    if (key === '1') {
      if (pixels) {
        setActual(true);
        setPosition(fitScreen);
      }
      return;
    }
    const arrow = key.startsWith('Arrow');
    if (arrow && !canPan) return;
    const next = presentationKey(arrow ? area : port, state, zoom, key);
    if (!next) return;
    if (!arrow) setActual(false);
    setPosition(next);
  }

  function pan(dx: number, dy: number) {
    if (!canPan) return;
    setPosition(last => panScreen(area, state, { ...last, scale }, dx, dy));
  }

  function move(x: number, y: number) {
    const last = drag.current;
    if (!last) return;
    drag.current = { x, y };
    pan(x - last.x, y - last.y);
  }

  const fromSurface = useEffectEvent((type: string, x: number, y: number) => {
    if (type === 'mouseDown') drag.current = { x, y };
    if (type === 'mouseMove') move(x, y);
    if (type === 'mouseUp') drag.current = null;
  });
  useLayoutEffect(() => viewer.onPan((type, x, y) => fromSurface(type, x, y)), []);

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || ((event.ctrlKey || event.metaKey) && event.key.startsWith('Arrow'))) return;
    if (['0', '1', '-', '+', '=', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      command(event.key);
    }
  });

  useLayoutEffect(() => {
    const host = stage.current!;
    function resize() {
      drag.current = null;
      const box = host.getBoundingClientRect();
      setPort({ width: box.width, height: box.height, dpr: devicePixelRatio });
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host, { box: 'device-pixel-content-box' });
    const key = (event: KeyboardEvent) => keyDown(event);
    window.addEventListener('keydown', key);
    window.addEventListener('resize', resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', resize);
    };
  }, []);

  // Never receive frames in the document. Renew only the empty region
  // reserved for native video while it is on screen.
  const renew = useEffectEvent(() => {
    const host = stage.current;
    if (!host || document.hidden || source === 'off' || !area.width || !area.height) {
      viewer.scene(null);
      return;
    }
    const box = host.getBoundingClientRect();
    if (box.width !== port.width || box.height !== port.height) return;
    viewer.scene({
      x: box.x + (box.width - area.width) / 2,
      y: box.y + (box.height - area.height) / 2,
      width: area.width, height: area.height, ...sceneTransform(area, state, zoom),
    });
  });
  useLayoutEffect(() => { renew(); }, [area.width, area.height, port, source, width, height, scale, position]);
  useLayoutEffect(() => {
    const update = () => renew();
    const timer = window.setInterval(update, 500);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
      viewer.scene(null);
    };
  }, []);

  const fullLabel = fullscreen ? 'Exit full screen' : 'Full screen';
  return <main>
    <section ref={stage} role="img" aria-label={source === 'screen' ? 'Shared screen' : 'Call video'}
      data-pan={canPan || undefined} aria-description={canPan ? 'Drag or use arrow keys to pan' : undefined}
      onPointerDown={e => {
        if (!canPan || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e.clientX, e.clientY); }}
      onLostPointerCapture={() => { drag.current = null; }}
      onWheel={e => pan(-e.deltaX, -e.deltaY)}>
      {!available && 'Waiting for video…'}
    </section>
    <footer>
      <button className="return" title="Return to call" aria-label="Return to call" onClick={() => viewer.action('close')}>
        <ArrowLeft/><span>Return to call</span>
      </button>
      <div className="zoom" role="group" aria-label="Zoom">
        <button aria-label="Zoom out" title="Zoom out (−)" aria-disabled={!available || !canPan}
          onClick={() => canPan && command('-')}><Minus/></button>
        <output aria-label="Picture scale">{percent ? percent + '%' : '—'}</output>
        <button aria-label="Zoom in" title="Zoom in (+), then drag or use arrow keys"
          aria-disabled={!available || scale >= maxScreenZoom}
          onClick={() => scale < maxScreenZoom && command('+')}><Plus/></button>
        <button title="Fit to window (0)" aria-pressed={available && fit} aria-disabled={!available} onClick={() => command('0')}>Fit</button>
        <button title={pixels ? 'Actual size (1)' : 'Enlarge the window for actual size'} aria-label="Actual size"
          aria-pressed={!!target} aria-disabled={!pixels} onClick={() => command('1')}>1:1</button>
      </div>
      <div className="tools">
        <button aria-label="Keep on top" title="Keep on top" aria-pressed={pinned} onClick={() => viewer.action('pin')}>
          <Pin/>
        </button>
        <button aria-label={fullLabel} title={fullLabel + ' (F11)'} onClick={() => viewer.action('fullscreen')}>
          {fullscreen ? <Minimize/> : <Maximize/>}
        </button>
      </div>
    </footer>
  </main>;
}

const root = createRoot(document.getElementById('root')!);
viewer.listen(state => root.render(<Viewer key={state.source} state={state}/>));
viewer.ready();
