import { memo, useEffect, useRef } from 'react';
import { COHESION, DESIGN_HEIGHT, getGlassEngine, type GlassView, type Rgb } from './vendor/liquid-glass/engine';

// Adjacent controls have separate hit targets and shouldn't merge as the window narrows.
COHESION.on = false;

const plain = '(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active)';

// Use the kit's tinted lens and pointer lighting. Chromium composites the actual
// backdrop underneath, so neither typed text nor scrolling media is rasterized in JS.
function mountLens(canvas: HTMLCanvasElement) {
  const host = canvas.parentElement;
  const engine = getGlassEngine();
  if (!host || !engine) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // A sheet is a stationary material surrounding independent controls.
  // Keep pointer lighting local to the small controls instead of repainting
  // an entire high-DPI sheet on each mouse move.
  const panel = host.dataset.glass === 'panel';
  const tint = host.dataset.glass === 'primary' ? '--primary' : '--panel';
  const rgb = (css: string): Rgb => {
    const [r, g, b] = engine.resolveColor(css);
    return [r, g, b];
  };
  let color: Rgb, surface: Rgb, corner: string;
  const view: GlassView = {
    canvas, ctx, visible: true, dirty: true,
    button: host.matches('button'), choices: false,
    step: () => false,
    lens(refresh) {
      if (refresh || !color) {
        const style = getComputedStyle(host);
        color = rgb(style.getPropertyValue(tint).trim());
        surface = rgb(style.getPropertyValue('--background').trim());
        corner = style.borderTopLeftRadius;
      }
      const rect = host.getBoundingClientRect();
      const width = host.clientWidth, height = host.clientHeight;
      if (!width || !height) return null;
      const hx = width / 2, hy = height / 2;
      const radius = Math.min(hx, hy, corner.endsWith('%') ? Math.min(width, height) * parseFloat(corner) / 100 : parseFloat(corner));
      // Bound the bevel on multiline composers and large panels.
      const unit = Math.min(height, 50) / DESIGN_HEIGHT;
      return {
        width, height, left: 0, top: 0,
        hx, hy, cx: hx, cy: hy, bodyX: 0, radius, unit,
        screenX: rect.left + rect.width / 2, screenY: rect.top + rect.height / 2,
        color, surface, edgeClear: 0.2, cursorLight: !panel, pointerLight: !panel,
        strength: 0.5, bevel: Math.min(DESIGN_HEIGHT * 0.42, radius / unit * 1.2),
        // The shadow belongs to the host so that it survives WebGL loss.
        shadow: 0, shadowSoftness: 20, shadowOffset: 0,
      };
    },
    drawn() {
      if (!canvas.hasAttribute('data-ready')) canvas.setAttribute('data-ready', '');
    },
    lost() { canvas.removeAttribute('data-ready'); },
  };
  const resize = new ResizeObserver(() => {
    view.dirty = true;
    engine.wake();
  });
  const visibility = new IntersectionObserver(entries => {
    view.visible = entries[entries.length - 1].isIntersecting;
    if (view.visible) {
      view.dirty = true;
      engine.wake();
    }
  });
  visibility.observe(host);
  resize.observe(host);
  engine.add(view);
  return () => {
    resize.disconnect();
    visibility.disconnect();
    engine.remove(view);
    view.lost();
  };
}

// Decorative only. The parent owns its layout, focus, events and accessible name.
export const Glass = memo(function Glass() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const preference = window.matchMedia(plain);
    let dispose: (() => void) | undefined;
    const update = () => {
      dispose?.();
      dispose = preference.matches ? undefined : mountLens(canvas);
    };
    update();
    preference.addEventListener('change', update);
    return () => {
      preference.removeEventListener('change', update);
      dispose?.();
    };
  }, []);
  return <canvas className="win-glass-layer" aria-hidden="true" ref={ref} />;
});
