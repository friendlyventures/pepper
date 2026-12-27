import { useLayoutEffect, useRef, type RefObject } from 'react';
import { albumKey } from '../../../mobile/albums';
import type { ChatsProps } from '../../../mobile/model';

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

// Chromium's SVG renderer can paint a detached, styled XHTML subtree. Limit
// the snapshot to this bubble and its embedded media. Never capture the window.
const properties = ('display position inset width height box-sizing margin padding border border-radius box-shadow ' +
  'background-color background-image color opacity overflow object-fit font-family font-weight font-style font-size ' +
  'line-height text-decoration text-align text-overflow white-space overflow-wrap tab-size direction ' +
  'flex-wrap gap align-items justify-content grid-template-columns -webkit-line-clamp -webkit-box-orient').split(' ');

async function capture(bubble: HTMLElement, width: number, height: number, crop: number) {
  const copy = bubble.cloneNode(true) as HTMLElement;
  const originals = [bubble, ...bubble.querySelectorAll<HTMLElement>('*')];
  [copy, ...copy.querySelectorAll<HTMLElement>('*')].forEach((child, i) => {
    const source = originals[i];
    const css = getComputedStyle(source);
    if (source instanceof HTMLVideoElement) {
      // Preserve the displayed frame without loading the movie a second time.
      const frame = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(source.videoWidth, source.videoHeight));
      frame.width = Math.max(1, source.videoWidth * scale);
      frame.height = Math.max(1, source.videoHeight * scale);
      if (source.readyState >= 2) frame.getContext('2d')!.drawImage(source, 0, 0, frame.width, frame.height);
      const image = new Image();
      image.src = frame.toDataURL();
      child.replaceWith(image);
      child = image;
    }
    if (child instanceof HTMLImageElement && !child.src.startsWith('data:image/')) child.removeAttribute('src');
    child.removeAttribute('href');
    for (const property of properties) child.style.setProperty(property, css.getPropertyValue(property));
  });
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
  const scale = Math.min(1, Math.sqrt(240_000 / (width * height)));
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

function prepare(list: HTMLElement, key: string) {
  if (motion.matches || document.hidden) return;
  const bubble = list.querySelector<HTMLElement>('[data-key="' + CSS.escape(key) + '"] .chat-bubble');
  // Removing one slide keeps the bubble mounted. Only disintegrate a whole row.
  if (!bubble || bubble.closest('[data-stack]')) return;
  const viewport = list.getBoundingClientRect();
  const rect = bubble.getBoundingClientRect();
  const top = Math.max(viewport.top, rect.top);
  const width = Math.ceil(rect.width);
  const height = Math.ceil(Math.min(rect.bottom, viewport.bottom) - top);
  if (!width || height <= 0) return;

  const raster = capture(bubble, width, height, Math.round(top - rect.top)).catch(() => undefined);
  const positions = new Map<HTMLElement, number>();
  for (const row of list.querySelectorAll<HTMLElement>('.chat-history > div')) {
    const box = row.getBoundingClientRect();
    if (box.bottom >= viewport.top - rect.height && box.top <= viewport.bottom + rect.height) {
      positions.set(row, box.top);
    }
  }

  return {
    bubble,
    play() {
      if (Math.abs(viewport.width - list.clientWidth) > 1 || Math.abs(viewport.height - list.clientHeight) > 1) return;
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
      // Compare against final DOM positions after the normal history and
      // bottom-anchor effects. A pinned timeline moves the rows above the gap.
      for (const [row, previous] of positions) {
        if (!row.isConnected) continue;
        const delta = previous - row.getBoundingClientRect().top;
        if (Math.abs(delta) < .5) continue;
        const animation = row.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }],
          { duration: 450, easing: 'cubic-bezier(.333,.667,.667,1)' });
        signal.addEventListener('abort', () => animation.cancel(), { once: true });
      }
      void raster.then(data => {
        if (data && !signal.aborted) scatter(data.pixels, data.scale, rect.left - viewport.left, top - viewport.top, list, signal);
      });
      return controller;
    },
  };
}

export function useMessageDeletion(list: RefObject<HTMLElement | null>, remove: ChatsProps['deleteMessage']) {
  const ready = useRef<ReturnType<typeof prepare>>(undefined);
  const running = useRef<AbortController | undefined>(undefined);
  function afterCommit() {
    const job = ready.current;
    if (!job || job.bubble.isConnected) return;
    ready.current = undefined;
    if (list.current && !motion.matches && !document.hidden) {
      running.current?.abort();
      running.current = job.play();
    }
  }
  useLayoutEffect(afterCommit);
  useLayoutEffect(() => () => {
    ready.current = undefined;
    running.current?.abort();
  }, []);

  // Demo deletes can commit before the promise resolves. Network deletes
  // can commit afterwards. Both must succeed before anything animates.
  const confirm: ChatsProps['deleteMessage'] = remove && (async (message, scope) => {
    const node = list.current;
    const job = node && prepare(node, albumKey(message));
    await remove(message, scope);
    if (!job || list.current !== node) return;
    ready.current = job;
    afterCommit();
  });
  return confirm;
}
