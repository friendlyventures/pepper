import { useLayoutEffect, useRef, type RefObject } from 'react';
import { closeGap } from '../../shared/deletionMotion';

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Chromium's SVG renderer can paint a detached, styled XHTML subtree. Limit
// the snapshot to this bubble and its embedded media. Never capture the window.
const properties = ('display position inset width height box-sizing margin padding border border-radius box-shadow ' +
  'background-color background-image color opacity visibility overflow object-fit font-family font-weight font-style font-size ' +
  'line-height text-decoration text-align text-overflow white-space overflow-wrap tab-size direction ' +
  'flex-wrap gap align-items justify-content grid-template-columns grid-template-rows grid-auto-flow grid-row ' +
  'z-index -webkit-line-clamp -webkit-box-orient').split(' ');

type Raster = { pixels: ImageData; scale: number };

async function capture(bubble: HTMLElement, width: number, height: number, crop: number, budget: number, inset: number) {
  const copy = bubble.cloneNode(true) as HTMLElement;
  const originals = [bubble, ...bubble.querySelectorAll<HTMLElement>('*')];
  [copy, ...copy.querySelectorAll<HTMLElement>('*')].forEach((child, i) => {
    const source = originals[i];
    const css = getComputedStyle(source);
    // Reuse decoded media. An album can contain six full-size photos; bound
    // their snapshots before serializing the SVG, just as for a movie frame.
    const uri = source instanceof HTMLImageElement ? source.getAttribute('src') : null;
    if (source instanceof HTMLImageElement && (!source.naturalWidth || !uri?.startsWith('data:image/'))) {
      child.removeAttribute('src');
    } else if (source instanceof HTMLVideoElement || (source instanceof HTMLImageElement && uri && uri.length > 512 * 1024)) {
      const video = source instanceof HTMLVideoElement;
      const frame = document.createElement('canvas');
      const w = video ? source.videoWidth : source.naturalWidth;
      const h = video ? source.videoHeight : source.naturalHeight;
      const fit = w && h ? Math.max(source.clientWidth / w, source.clientHeight / h) : 1;
      const scale = Math.min(1, 640 / Math.max(1, w, h), fit);
      frame.width = Math.max(1, w * scale);
      frame.height = Math.max(1, h * scale);
      if (!video || source.readyState >= 2) frame.getContext('2d')!.drawImage(source, 0, 0, frame.width, frame.height);
      const image = new Image();
      image.src = frame.toDataURL();
      child.replaceWith(image);
      child = image;
    }
    child.removeAttribute('href');
    for (const property of properties) child.style.setProperty(property, css.getPropertyValue(property));
    if (source.classList.contains('chat-slide')) child.style.transform = css.transform;
  });
  copy.style.marginLeft = inset + 'px';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const foreign = document.createElementNS(svg.namespaceURI, 'foreignObject');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  foreign.setAttribute('width', String(width));
  foreign.setAttribute('height', String(height + crop));
  foreign.setAttribute('y', String(-crop));
  foreign.append(copy);
  svg.append(foreign);
  const image = new Image();
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const raster = document.createElement('canvas');
  // Photos fit this budget at one grain per CSS pixel. Downsample only
  // unusually large text blocks so work stays bounded on tall displays.
  const scale = Math.min(1, Math.sqrt(budget / (width * height)));
  raster.width = Math.ceil(width * scale);
  raster.height = Math.ceil(height * scale);
  const ctx = raster.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, raster.width, raster.height);
  return { pixels: ctx.getImageData(0, 0, raster.width, raster.height), scale };
}

// One packed pixel per grain. The sweep releases the left side first, then
// particles drift independently. No per-grain DOM nodes or per-frame objects.
function scatter(source: ImageData, scale: number, left: number, top: number, list: HTMLElement, signal: AbortSignal) {
  const { width, height } = source;
  const pixels = new Uint32Array(source.data.buffer);
  const layer = document.createElement('div');
  layer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
  layer.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  canvas.width = width + 176;
  canvas.height = height + 192;
  canvas.style.cssText = 'position:absolute;transform-origin:top left';
  canvas.style.left = (left - 64 / scale) + 'px';
  canvas.style.top = (top - 128 / scale) + 'px';
  canvas.style.transform = 'scale(' + (1 / scale) + ')';
  const ctx = canvas.getContext('2d')!;
  const frame = ctx.createImageData(canvas.width, canvas.height);
  const output = new Uint32Array(frame.data.buffer);
  const seeds = new Float32Array(pixels.length * 4);
  for (let p = 0; p < pixels.length; p++) {
    const i = p * 4;
    seeds[i] = (p % width) / width * 385 + Math.random() * 115;
    seeds[i + 1] = 1 / (410 + 365 * Math.random());
    seeds[i + 2] = scale * (140 * Math.random() - 44);
    seeds[i + 3] = scale * (154 * Math.random() - 112);
  }
  layer.append(canvas);
  list.after(layer);
  let handle = 0;
  const start = performance.now();
  function paint() {
    const elapsed = performance.now() - start;
    if (elapsed > 1280) return layer.remove();
    output.fill(0);
    for (let y = 0, p = 0; y < height; y++) {
      const base = (y + 128) * canvas.width + 64;
      for (let x = 0; x < width; x++, p++) {
        const pixel = pixels[p];
        if (!pixel) continue;
        const i = p * 4;
        const t = (elapsed - seeds[i]) * seeds[i + 1];
        if (t <= 0) output[base + x] = pixel;
        else if (t < 1) {
          const drift = t * (.45 + .55 * t);
          const offset = Math.round(seeds[i + 2] * drift) + Math.round(seeds[i + 3] * drift) * canvas.width;
          output[base + x + offset] = (pixel & 0xffffff) | ((pixel >>> 24) * (1 - t * t) << 24);
        }
      }
    }
    ctx.putImageData(frame, 0, 0);
    handle = requestAnimationFrame(paint);
  }
  signal.addEventListener('abort', () => { cancelAnimationFrame(handle); layer.remove(); }, { once: true });
  paint();
}

function prepare(list: HTMLElement, keys: string[]) {
  if (motion.matches || document.hidden) return;
  const viewport = list.getBoundingClientRect();
  if (!viewport.width || !viewport.height) return;
  const removed = new Set(keys);
  const grains: { raster: Promise<Raster | undefined>; left: number; top: number }[] = [];
  let height = 0;
  // Bound raster work even for a large selection. All rows still participate
  // in the same layout transition, including date and receipt changes.
  let budget = 240_000;
  for (const row of list.querySelectorAll<HTMLElement>('[data-key]')) {
    if (!removed.has(row.dataset.key!)) continue;
    const bubble = row.querySelector<HTMLElement>('.chat-bubble');
    if (!bubble) continue;
    const rect = bubble.getBoundingClientRect();
    const top = Math.max(viewport.top, rect.top);
    // The back cards of an album extend beyond the cover on either side.
    const fan = bubble.closest('[data-stack]')?.getBoundingClientRect() ?? rect;
    const width = Math.ceil(fan.width);
    const visible = Math.ceil(Math.min(rect.bottom, viewport.bottom) - top);
    if (!width || visible <= 0) continue;
    height += rect.height;
    if (budget <= 0 || grains.length >= 8) continue;
    grains.push({
      raster: capture(bubble, width, visible, Math.round(top - rect.top), budget, rect.left - fan.left).catch(() => undefined),
      left: fan.left - viewport.left, top: top - viewport.top,
    });
    budget -= width * visible;
  }
  if (!height) return;
  const positions = new Map<HTMLElement, number>();
  for (const row of list.querySelectorAll<HTMLElement>('.chat-history > div')) {
    const box = row.getBoundingClientRect();
    if (box.bottom >= viewport.top - height && box.top <= viewport.bottom + height) positions.set(row, box.top);
  }
  return () => {
    const controller = new AbortController();
    const { signal } = controller;
    const cancel = () => controller.abort();
    const scrollTop = list.scrollTop;
    list.addEventListener('scroll', () => { if (list.scrollTop !== scrollTop) cancel(); }, { signal });
    window.addEventListener('resize', cancel, { signal });
    motion.addEventListener('change', cancel, { signal });
    document.addEventListener('visibilitychange', cancel, { signal });
    const timer = window.setTimeout(cancel, 1450);
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    for (const [row, previous] of positions) {
      if (!row.isConnected) continue;
      const delta = previous - row.getBoundingClientRect().top;
      if (Math.abs(delta) < .5) continue;
      const animation = row.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }],
        { duration: closeGap.duration, easing: 'cubic-bezier(' + closeGap.curve.join(',') + ')' });
      signal.addEventListener('abort', () => animation.cancel(), { once: true });
    }
    for (const { raster, left, top } of grains) {
      void raster.then(data => {
        if (data && !signal.aborted) scatter(data.pixels, data.scale, left, top, list, signal);
      });
    }
    return controller;
  };
}

export function useMessageDeletion(list: RefObject<HTMLElement | null>) {
  const ready = useRef<ReturnType<typeof prepare>>(undefined);
  const running = useRef<AbortController | undefined>(undefined);
  // useTimeline has already reconciled the live end or reading anchor.
  useLayoutEffect(() => {
    const play = ready.current;
    ready.current = undefined;
    if (play && list.current && !motion.matches && !document.hidden) running.current = play();
  });
  useLayoutEffect(() => () => running.current?.abort(), []);
  return (keys: string[]) => {
    // Read presentation positions before interrupting an earlier close.
    ready.current = list.current ? prepare(list.current, keys) : undefined;
    running.current?.abort();
  };
}
