import { flushSync } from 'react-dom';
import { pinOffset, pinReturn, pinReturnMs } from '../../shared/pinOrder';

// Sample the same critically damped spring as the mobile and Mac lists.
const timing = {
  duration: pinReturnMs,
  easing: 'linear(' + Array.from({ length: 51 }, (_, i) => pinReturn(i / 50)).join(',') + ')',
};

export function changePin(source: HTMLButtonElement, update: () => void) {
  const list = source.closest<HTMLElement>('.win-list-content');
  if (!list || matchMedia('(prefers-reduced-motion: reduce)').matches) return flushSync(update);
  const rows = () => list.querySelectorAll<HTMLElement>('[data-peer]');
  const viewport = list.parentElement!.getBoundingClientRect();
  const before = new Map<string, DOMRect>();
  // Include one extra grid row at each end. Don't start an animation for
  // every contact below the fold in a long inbox.
  for (const row of rows()) {
    const rect = row.getBoundingClientRect();
    if (row === source || (rect.bottom >= viewport.top - 130 && rect.top <= viewport.bottom + 130)) {
      before.set(row.dataset.peer!, rect);
    }
  }
  const from = before.get(source.dataset.peer!);
  if (!from) return flushSync(update);
  const dropped = source.hasAttribute('data-pin-drag');
  const wasTile = !!source.closest('.win-pins');
  const gridHeight = () => list.querySelector<HTMLElement>('.win-pins:not(.win-pin-outgoing)')?.offsetHeight ?? 0;
  const oldHeight = gridHeight();
  const focused = document.activeElement === source;
  flushSync(update);

  // The selected chat switches parents. The list row tracks the bottom
  // of the grid while opening or closing its own gap in the list.
  const gridShift = Math.abs(gridHeight() - oldHeight);
  const shift = `translateY(${gridShift}px)`;
  for (const animation of list.getAnimations({ subtree: true })) {
    if (animation.id === 'pin') animation.cancel();
  }
  const current = Array.from(rows()).filter(row => before.has(row.dataset.peer!))
    .map(row => ({ row, start: before.get(row.dataset.peer!)!, end: row.getBoundingClientRect() }));
  const bounds = list.getBoundingClientRect();
  const reveal = ['inset(0 0 100% 0)', 'inset(0 0 0% 0)'];
  for (const { row, start, end } of current) {
    if (dropped && row.dataset.peer === source.dataset.peer && end.width && end.height) {
      // The lifted button is scaled around its center. Match its last painted
      // bounds, even for a same-slot drop, and lower it only when it lands.
      const { x, y } = pinOffset(start, end);
      row.animate({
        transform: [`translate(${x}px, ${y}px) scale(${start.width / end.width}, ${start.height / end.height})`, 'none'],
        zIndex: [1, 1],
      }, { ...timing, id: 'pin' });
    } else if (row.dataset.peer === source.dataset.peer && row !== source) {
      const ghost = source.cloneNode(true) as HTMLButtonElement;
      if (focused) row.focus({ preventScroll: true });
      row.animate({
        opacity: [0, 1], ...((wasTile || gridShift) && { clipPath: reveal }),
        ...(wasTile && gridShift && { transform: [shift, 'none'] }),
      }, { ...timing, id: 'pin' });
      const overlay = document.createElement('div');
      overlay.inert = true;
      overlay.className = wasTile ? 'win-pin-outgoing win-pins' : 'win-pin-outgoing';
      ghost.removeAttribute('data-peer');
      ghost.removeAttribute('aria-current');
      Object.assign(ghost.style, {
        position: 'absolute', left: from.left - bounds.left + 'px', top: from.top - bounds.top + 'px',
        width: from.width + 'px', height: from.height + 'px',
      });
      overlay.append(ghost);
      list.append(overlay);
      const fade = ghost.animate({
        opacity: [1, 0], ...((!wasTile || gridShift) && { clipPath: reveal.reverse() }),
        ...(!wasTile && gridShift && { transform: ['none', shift] }),
      }, timing);
      fade.onfinish = fade.oncancel = () => overlay.remove();
    } else {
      const x = start.left - end.left, y = start.top - end.top;
      if (x || y) row.animate({ transform: [`translate(${x}px, ${y}px)`, 'none'] }, { ...timing, id: 'pin' });
    }
  }
}
