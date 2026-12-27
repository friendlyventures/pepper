import { useEffect, useEffectEvent, useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { stackHeightRatio } from '../../shared/transcript';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { stackDrag, stackDuration, stackHandoff, stackPose } from '../../../mobile/stackMotion';
import { BubblePhoto, type PhotoSelection } from './chatPhotos';

type Drag = { pointer: number; x: number; y: number; active: boolean; progress: number };

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function cardStyle(offset: number, progress: number) {
  const { x, y, scale, rotation, zIndex, opacity } = stackPose(offset, progress);
  return {
    transform: `translate(${100 * x}%, ${100 * y}%) rotate(${rotation}deg) scale(${scale})`,
    opacity, zIndex,
  };
}

// Cache the two directions for each slot. Chromium interpolates independently
// of React, and we can scrub straight to the release point after a drag.
const motion = new Map<number, Keyframe[]>();
function keyframes(offset: number, direction: number) {
  const key = offset * 10 + direction;
  let frames = motion.get(key);
  if (!frames) {
    const samples = Math.ceil(stackDuration / (1000 / 120));
    const times = Array.from({ length: samples + 1 }, (_, i) => i / samples);
    // Keep the layer exchange discrete at peak tilt.
    times.push(stackHandoff - .0001, stackHandoff);
    frames = times.sort((a, b) => a - b).map(t => ({ offset: t, ...cardStyle(offset, t * direction) }));
    motion.set(key, frames);
  }
  return frames;
}

function turn(node: HTMLElement, from: number, direction: number, progress: number) {
  const skip = reduced();
  for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
    const offset = Number(card.dataset.index) - from;
    card.getAnimations().forEach(animation => animation.cancel());
    Object.assign(card.style, cardStyle(offset, 0));
    if (skip) continue;
    if (!direction) {
      card.animate([cardStyle(offset, progress), cardStyle(offset, 0)],
        { duration: 220, easing: 'cubic-bezier(.2,.8,.25,1)' });
    } else {
      const animation = card.animate(keyframes(offset, direction), stackDuration);
      animation.currentTime = Math.abs(progress) * stackDuration;
    }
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
  function go(direction: number, progress = 0) {
    const next = items[index + direction];
    if (!next || drag.current?.active) return;
    turn(frame.current!, index, direction, progress);
    select(next);
  }
  const step = useEffectEvent(go);
  // A jump, deletion or late arrival may change the selected slot mid-pan.
  const members = items.map(galleryKey).join('/');
  useLayoutEffect(() => {
    const node = frame.current!;
    if (drag.current?.active) {
      for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
        Object.assign(card.style, cardStyle(Number(card.dataset.index) - index, 0));
      }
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
      node.querySelectorAll('.chat-slide').forEach(card => card.getAnimations().forEach(a => a.cancel()));
    }
    if (reduced()) return;
    const limit = node.clientWidth;
    const distance = items[index + (dx < 0 ? 1 : -1)] ? dx : Math.sign(dx) * Math.min(limit * .06, Math.abs(dx) * .14);
    start.progress = stackDrag(distance, limit);
    for (const card of node.querySelectorAll<HTMLElement>('.chat-slide')) {
      Object.assign(card.style, cardStyle(Number(card.dataset.index) - index, start.progress));
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || event.pointerId !== start.pointer) return;
    drag.current = null;
    if (!start.active) return;
    const node = event.currentTarget;
    delete node.dataset.dragging;
    const dx = event.clientX - start.x;
    const direction = dx < 0 ? 1 : -1;
    if (event.type === 'pointerup' && items[index + direction] && Math.abs(dx) >= Math.min(45, .18 * node.clientWidth)) {
      go(direction, start.progress);
    } else turn(node, index, 0, start.progress);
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
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false, progress: 0 };
    }}
    onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onClickCapture={event => {
      if (swiped.current && event.detail) event.stopPropagation();
    }}>
    {/* The third neighbor enters the fan as the next photo comes forward. */}
    {items.map((item, i) => Math.abs(i - index) <= 3 &&
      <div key={galleryKey(item)} className="chat-slide" inert={i !== index}
        data-index={i} style={cardStyle(i - index, 0)}>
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
