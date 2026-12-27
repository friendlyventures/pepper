import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { dateChip, dayTitle, pinnedDate, startsNewDay } from '../../../mobile/transcriptDates';

type Props = {
  history: RefObject<HTMLDivElement | null>;
  rows: readonly { createdAt: number }[];
  preceding?: number;
  inlineSearch: boolean;
};

export const dateStyle = {
  '--day-inset': dateChip.gap / 2 + 'px',
  '--day-height': dateChip.height + 'px',
  '--day-in': dateChip.fadeInMs + 'ms',
  '--day-out': dateChip.fadeOutMs + 'ms',
} as CSSProperties;

// Keep the actual separators in the grid so they still participate in the
// send and delete animations. Only the floating copy is outside the scroller.
export function DatePin({ history, rows, preceding, inlineSearch }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = history.current!;
    const view = content.parentElement!;
    const pin = ref.current!;
    const chip = pin.firstElementChild as HTMLElement;
    let inset = 0;
    let days: { stamp: number; top: number; row?: HTMLElement }[] = [];
    let firstInline = 0;
    let displayed: number | undefined;

    function paint() {
      const y = view.scrollTop + inset;
      // A separator has exactly one visible owner as it crosses the header.
      while (firstInline < days.length && days[firstInline].top < y) {
        days[firstInline++].row?.toggleAttribute('data-lifted', true);
      }
      while (firstInline && days[firstInline - 1].top >= y) {
        days[--firstInline].row?.toggleAttribute('data-lifted', false);
      }
      const active = pinnedDate(days, y);
      pin.toggleAttribute('hidden', !active);
      if (!active) return;
      if (displayed !== active.stamp) {
        displayed = active.stamp;
        chip.textContent = dayTitle(displayed);
      }
      // Only keep the floating copy at rest while it still fits in the
      // separator. Beyond that point it would cover the first bubble.
      pin.toggleAttribute('data-near', active.distance <= dateChip.gap / 2);
      chip.style.transform = 'translateY(' + active.offset + 'px)';
    }

    // Read natural positions only on layout or page changes. offsetTop
    // deliberately ignores transforms from send flights and deletions.
    function measure() {
      inset = parseFloat(getComputedStyle(view).scrollPaddingTop) + dateChip.gap / 2;
      days = Array.from(content.querySelectorAll<HTMLElement>('.chat-day'), row => ({
        stamp: Number(row.dataset.day), top: row.offsetTop + dateChip.gap / 2, row,
      }));
      if (rows.length && !startsNewDay(preceding, rows[0].createdAt)) {
        days.unshift({ stamp: rows[0].createdAt, top: -Infinity });
      }
      const y = view.scrollTop + inset;
      pin.style.top = inset + 'px';
      firstInline = days.findIndex(day => day.top >= y);
      if (firstInline === -1) firstInline = days.length;
      days.forEach((day, i) => day.row?.toggleAttribute('data-lifted', i < firstInline));
      paint();
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    view.addEventListener('scroll', paint);
    return () => {
      observer.disconnect();
      view.removeEventListener('scroll', paint);
    };
  }, [history, rows, preceding, inlineSearch]);

  useLayoutEffect(() => {
    const view = history.current!.parentElement!;
    const pin = ref.current!;
    let idle: number;
    function start() {
      // Following the tail on mount or on send isn't a scroll gesture.
      if (!pin.hasAttribute('data-scrolling')) {
        if (view.scrollHeight - view.clientHeight - view.scrollTop <= 1) return;
        pin.setAttribute('data-scrolling', '');
      }
      clearTimeout(idle);
      idle = window.setTimeout(() => pin.removeAttribute('data-scrolling'), dateChip.lingerMs);
    }
    view.addEventListener('scroll', start);
    return () => {
      clearTimeout(idle);
      view.removeEventListener('scroll', start);
    };
  }, [history]);
  return <div ref={ref} aria-hidden="true" className="chat-date-pin">
    <span className="chat-date-chip" />
  </div>;
}
