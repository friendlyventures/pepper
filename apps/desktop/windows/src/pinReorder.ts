import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ChatsProps, Person } from '../../../mobile/model';
import { pinReorderTarget } from '../../../mobile/pins';
import { pinKeyTarget, pinNeighborSlot, pinOffset } from '../../shared/pinOrder';
import { changePin } from './pinMotion';

// Use the measured slots. The last flex line is centered, and the rail is
// one column. Layout offsets stay fixed while neighbors animate past them.
function nearest(slots: { left: number; top: number }[], x: number, y: number) {
  let best = 0;
  for (let i = 1; i < slots.length; i++) {
    const dy = Math.abs(slots[i].top - y) - Math.abs(slots[best].top - y);
    if (dy < 0 || (dy === 0 && Math.abs(slots[i].left - x) < Math.abs(slots[best].left - x))) best = i;
  }
  return best;
}

export function usePinReorder(list: RefObject<HTMLDivElement | null>, favorites: Person[], movePin: ChatsProps['movePin']) {
  const [announcement, announce] = useState('');
  // A successful drop replaces the listeners before Chrome sends its click.
  const suppressClick = useRef(false);
  const move = useRef(movePin);
  useLayoutEffect(() => { move.current = movePin; });
  const order = movePin && favorites.length > 1 ? JSON.stringify(favorites.map(p => p.id)) : '';

  useLayoutEffect(() => {
    if (!list.current || !order) return;
    const node = list.current;
    const ids: string[] = JSON.parse(order);
    const controller = new AbortController();
    const { signal } = controller;
    let cancel: (() => void) | undefined;
    let swiped = false;

    function source(event: Event) {
      const button = (event.target as Element).closest<HTMLButtonElement>('button[data-peer]');
      if (!button || !ids.includes(button.dataset.peer!)) return;
      const slots = Array.from(node.querySelectorAll<HTMLButtonElement>('[data-pin-slot][data-peer]'));
      if (slots.some((slot, i) => slot.dataset.peer !== ids[i]) || slots.length !== ids.length) return;
      const index = slots.indexOf(button);
      if (index < 0) return;
      const drop = (target: number, reset?: () => void) => {
        const focused = document.activeElement === button;
        const peer = ids[index];
        changePin(button, () => {
          reset?.();
          if (target !== index) move.current?.(peer, pinReorderTarget(ids, peer, target));
        });
        if (focused) button.focus({ preventScroll: true });
        if (target !== index) announce(`${button.title}, pinned chat ${target + 1} of ${ids.length}`);
      };
      return { slots, button, index, drop };
    }

    node.addEventListener('keydown', event => {
      if (cancel || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || !/^Arrow/.test(event.key)) return;
      const pin = source(event);
      if (!pin) return;
      event.preventDefault();
      const { button, slots, index, drop } = pin;
      const columns = slots.filter(slot => slot.offsetTop === slots[0].offsetTop).length;
      const target = pinKeyTarget(index, event.key, columns, slots.length);
      if (target === index) return;
      drop(target);
      button.scrollIntoView({ block: 'nearest' });
    }, { signal });

    node.addEventListener('click', event => {
      if (suppressClick.current && event.detail) event.stopPropagation();
    }, { capture: true, signal });

    node.addEventListener('pointerdown', start => {
      if (!start.isPrimary || start.button !== 0 || cancel) return;
      swiped = suppressClick.current = false;
      const pin = source(start);
      if (!pin) return;
      const { slots, button, index, drop } = pin;
      const drag = new AbortController();
      const vertical = button.hasAttribute('data-pin-row');
      const options = { signal: drag.signal };
      const top = node.scrollTop;
      const origins = slots.map(slot => ({ left: slot.offsetLeft, top: slot.offsetTop }));
      const bottom = slots.at(-1)!.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom + top;
      let target = index;
      let pickup = { x: 0, y: 0 };
      let x = start.clientX, y = start.clientY, frame = 0;
      button.setPointerCapture(start.pointerId);

      function draw() {
        const dx = vertical ? 0 : x - start.clientX + pickup.x;
        const dy = y - start.clientY + node.scrollTop - top + pickup.y;
        button.style.translate = `${dx}px ${dy}px`;
        const next = nearest(origins, origins[index].left + dx, origins[index].top + dy);
        if (next === target) return;
        target = next;
        slots.forEach((slot, i) => {
          if (slot === button) return;
          const dest = origins[pinNeighborSlot(i, index, target)];
          slot.style.translate = `${dest.left - origins[i].left}px ${dest.top - origins[i].top}px`;
        });
      }
      function scroll() {
        const bounds = node.getBoundingClientRect();
        const speed = y < bounds.top + 28 ? -6 : y > bounds.bottom - 28 ? 6 : 0;
        const previous = node.scrollTop;
        frame = 0;
        if (!speed) return;
        node.scrollTop = speed < 0 ? previous + speed : Math.max(previous, Math.min(previous + speed, bottom));
        if (node.scrollTop !== previous) {
          draw();
          frame = requestAnimationFrame(scroll);
        }
      }
      function finish(commit: boolean) {
        cancel = undefined;
        drag.abort();
        cancelAnimationFrame(frame);
        if (button.hasPointerCapture(start.pointerId)) button.releasePointerCapture(start.pointerId);
        if (!swiped) return;
        const reset = () => {
          for (const slot of slots) {
            delete slot.dataset.pinShift;
            delete slot.dataset.pinDrag;
            slot.style.translate = '';
          }
        };
        if (signal.aborted) reset();
        else drop(commit ? target : index, reset);
      }
      cancel = () => finish(false);
      window.addEventListener('blur', cancel, options);
      window.addEventListener('resize', cancel, options);
      window.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          cancel?.();
        }
      }, { capture: true, ...options });
      button.addEventListener('lostpointercapture', cancel, options);
      button.addEventListener('pointercancel', cancel, options);
      if (start.pointerType === 'touch') {
        button.addEventListener('touchmove', event => {
          if (event.cancelable && event.timeStamp - start.timeStamp >= 250) event.preventDefault();
        }, { ...options, passive: false });
        button.addEventListener('contextmenu', event => {
          if (!swiped) return cancel?.();
          event.preventDefault();
          event.stopPropagation();
        }, options);
      }
      button.addEventListener('pointermove', event => {
        if (event.pointerId !== start.pointerId) return;
        x = event.clientX;
        y = event.clientY;
        if (!swiped) {
          if (Math.hypot(x - start.clientX, y - start.clientY) < 5) return;
          if (start.pointerType === 'touch' && event.timeStamp - start.timeStamp < 250) return cancel?.();
          // If this pin is still landing, take over at its visible center.
          const landing = button.getAnimations().find(animation => animation.id === 'pin');
          if (landing) {
            const current = button.getBoundingClientRect();
            landing.cancel();
            pickup = pinOffset(current, button.getBoundingClientRect());
          }
          swiped = suppressClick.current = true;
          for (const slot of slots) slot.toggleAttribute(slot === button ? 'data-pin-drag' : 'data-pin-shift', true);
        }
        draw();
        if (!frame) frame = requestAnimationFrame(scroll);
      }, options);
      button.addEventListener('pointerup', event => {
        if (event.pointerId === start.pointerId) finish(true);
      }, options);
    }, { signal });
    return () => { controller.abort(); cancel?.(); };
  }, [list, order]);
  return announcement;
}
