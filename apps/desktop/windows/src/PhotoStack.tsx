import { useEffect, useEffectEvent, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { stackHeightRatio } from '../../shared/transcript';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { interruptedPose, stackDrag, stackDuration, stackInterrupt, stackPose, stackWait, type StackTail } from '../../../mobile/stackMotion';
import { useStackWindow } from '../../../mobile/useStackWindow';
import { BubblePhoto, type PhotoSelection } from './chatPhotos';

type Drag = { pointer: number; x: number; y: number; active: boolean; progress: number; tails: StackTail[]; tick?: number };

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function cardStyle({ x, y, scale, rotation, zIndex, opacity, reactionOpacity }: ReturnType<typeof stackPose>) {
  return {
    transform: `translate(${100 * x}%, ${100 * y}%) rotate(${rotation}deg) scale(${scale})`,
    opacity, zIndex,
    '--stack-round': Math.max(0, Math.min(16, (1 - scale) * 160)) + 'px',
    '--stack-reactions': reactionOpacity,
  };
}

function place(card: HTMLElement, pose: ReturnType<typeof stackPose>) {
  const { '--stack-round': radius, '--stack-reactions': fade, ...style } = cardStyle(pose);
  Object.assign(card.style, style);
  card.style.setProperty('--stack-round', radius);
  card.style.setProperty('--stack-reactions', String(fade));
}

// Read the compositor's actual time on interruption, including turns that
// haven't started yet. All cards in a fan play on the same timeline.
const playing = new WeakMap<HTMLElement, { clock: Animation; target: number; interrupt: (time: number) => StackTail[] }>();
function grab(node: HTMLElement) {
  const turn = playing.get(node);
  if (!turn) return [];
  const tails = turn.interrupt(Number(turn.clock.currentTime));
  playing.delete(node);
  node.querySelectorAll('.chat-slide').forEach(card => card.getAnimations().forEach(a => a.cancel()));
  return tails;
}

function scrub(node: HTMLElement, index: number, drag: Drag) {
  const now = performance.now();
  for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
    place(card, interruptedPose(Number(card.dataset.index), index, drag.progress, drag.tails, now));
  }
  // A stationary finger should still let the preceding photo settle.
  if (drag.tick) cancelAnimationFrame(drag.tick);
  const last = drag.tails.at(-1);
  if (last && last.start + last.duration > now) drag.tick = requestAnimationFrame(() => scrub(node, index, drag));
}

function turn(node: HTMLElement, origin: number, direction: number, drag?: Drag) {
  const tails = drag?.tails ?? grab(node);
  const start = performance.now();
  const from = drag?.progress ?? 0;
  const wait = stackWait(tails, start, from);
  const duration = direction ? stackDuration * (1 - from * direction) : 220;
  const total = wait + duration;
  function progress(ms: number) {
    const t = Math.max(0, Math.min(1, (ms - wait) / duration));
    return direction ? from + (direction - from) * t : from * (1 - t) ** 3;
  }
  function interrupt(ms: number) {
    const now = performance.now();
    const active = stackInterrupt(tails, start + ms, origin, origin + direction, progress(ms));
    return active.map(tail => ({ ...tail, start: now + (tail.start - start - ms) }));
  }
  // Match AppKit's five-millisecond resolution around the depth exchange.
  const samples = Math.ceil(total / 5);
  const skip = reduced();
  for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
    const slot = Number(card.dataset.index);
    place(card, stackPose(slot - origin - direction, 0));
    if (skip) continue;
    const frames = Array.from({ length: samples + 1 }, (_, i) => {
      const ms = total * i / samples;
      return cardStyle(interruptedPose(slot, origin, progress(ms), tails, start + ms));
    });
    const clock = card.animate(frames, total);
    if (slot === origin) playing.set(node, { clock, target: origin + direction, interrupt });
  }
}

// Switching from the deck to individual selections keeps its exact footprint.
export function stackAspect(items: readonly Message[]) {
  return 1 / stackHeightRatio(items[0]);
}

export function PhotoStack({ items, index, select, open, children, progress }: {
  items: readonly Message[]; index: number; select: (photo: Message) => void;
  open: (selection: PhotoSelection) => void; children: (item: Message) => ReactNode; progress?: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const swiped = useRef(false);
  const aspectRatio = stackAspect(items);
  function go(direction: number, gesture?: Drag) {
    const next = items[index + direction];
    if (!next || drag.current?.active) return;
    turn(frame.current!, index, direction, gesture);
    select(next);
  }
  const step = useEffectEvent(go);
  // A jump, deletion or late arrival may change the selected slot mid-pan.
  const members = items.map(galleryKey).join('/');
  const isWarm = useStackWindow(members, index);
  useLayoutEffect(() => {
    const node = frame.current!;
    return () => {
      if (drag.current?.tick) cancelAnimationFrame(drag.current.tick);
      grab(node);
    };
  }, [members]);
  useLayoutEffect(() => {
    const node = frame.current!;
    const turn = playing.get(node);
    if (turn && turn.target !== index) grab(node);
    if (drag.current?.active) {
      for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
        place(card, stackPose(Number(card.dataset.index) - index, 0));
      }
      if (drag.current.tick) cancelAnimationFrame(drag.current.tick);
      delete node.dataset.dragging;
    }
    drag.current = null;
  }, [members, index]);
  useEffect(() => {
    const node = frame.current!;
    let last = 0, distance = 0, moved = false;
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      // Only horizontal swipes inside this photo page the stack. Elsewhere
      // the transcript's own horizontal gesture still reveals timestamps.
      event.stopPropagation();
      event.preventDefault();
      if (event.timeStamp - last > 180) {
        moved = false;
        distance = 0;
      }
      last = event.timeStamp;
      distance += event.deltaX;
      if (!moved && Math.abs(distance) >= 36) {
        moved = true;
        step(Math.sign(distance));
      }
    }
    node.addEventListener('wheel', scroll, { passive: false });
    return () => node.removeEventListener('wheel', scroll);
  }, []);

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointer) return;
    const node = event.currentTarget;
    const dx = event.clientX - start.x;
    if (!start.active) {
      // The mouse can leave the card and release before we capture a drag.
      if (!(event.buttons & 1)) {
        drag.current = null;
        return;
      }
      const dy = Math.abs(event.clientY - start.y);
      if (Math.max(Math.abs(dx), dy) < 7) return;
      swiped.current = true;
      if (Math.abs(dx) < dy) {
        drag.current = null;
        return;
      }
      start.active = true;
      node.setPointerCapture(start.pointer);
      node.dataset.dragging = '';
      start.tails = grab(node);
    }
    if (reduced()) return;
    const limit = node.clientWidth;
    const distance = items[index + (dx < 0 ? 1 : -1)] ? dx : Math.sign(dx) * Math.min(limit * .06, Math.abs(dx) * .14);
    start.progress = stackDrag(distance, limit);
    scrub(node, index, start);
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointer) return;
    drag.current = null;
    if (!start.active) return;
    if (start.tick) cancelAnimationFrame(start.tick);
    const node = event.currentTarget;
    delete node.dataset.dragging;
    const dx = event.clientX - start.x;
    const direction = dx < 0 ? 1 : -1;
    if (event.type === 'pointerup' && items[index + direction] && Math.abs(dx) >= Math.min(45, .18 * node.clientWidth)) {
      go(direction, start);
    } else turn(node, index, 0, start);
  }

  return <div ref={frame} className="chat-stack" role="group" aria-roledescription="carousel" aria-label="Photos"
    style={{ aspectRatio }}
    onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      // Keep focus inside the stack when the old slide becomes inert.
      event.currentTarget.focus({ preventScroll: true });
      go(event.key === 'ArrowRight' ? 1 : -1);
    }}
    tabIndex={-1}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      swiped.current = false;
      if ((event.target as Element).closest('.chat-page, .chat-reactions, .chat-transfer')) return;
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, progress: 0, tails: [] };
    }}
    onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onClickCapture={event => {
      if (swiped.current && event.detail) event.stopPropagation();
    }}>
    {/* The third neighbor enters the fan as the next photo comes forward. */}
    {items.map((item, i) => isWarm(i) &&
      <div key={galleryKey(item)} className="chat-slide" inert={i !== index}
        data-index={i} style={cardStyle(stackPose(i - index, 0))}>
        <BubblePhoto message={item} open={open} showDownload={i === index && !progress}>
          {children(item)}
        </BubblePhoto>
      </div>)}
    {progress}
    <span className="chat-page-count" aria-live="polite" aria-atomic="true">{index + 1} / {items.length}</span>
    {[-1, 1].map(delta => <button key={delta} className="chat-page" type="button"
      aria-label={delta < 0 ? 'Previous photo' : 'Next photo'} disabled={!items[index + delta]}
      onClick={() => {
        frame.current?.focus({ preventScroll: true });
        go(delta);
      }}>
      {delta < 0 ? <ChevronLeft size={19}/> : <ChevronRight size={19}/>}
    </button>)}
  </div>;
}
