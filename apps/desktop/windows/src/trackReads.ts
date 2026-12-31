import { readableRow } from '../../shared/layout.ts';
import { readWindow } from '../../../mobile/readWindow.ts';

// The timeline replaces this tracker whenever the mounted page changes.
export function trackReads(list: HTMLElement, foot: HTMLElement, report: (ids: string[]) => void) {
  const doc = list.ownerDocument;
  const rows = list.querySelectorAll<HTMLElement>('[data-incoming]');
  const tracker = readWindow(ids => {
    // All exposed IDs came from this fixed page. Until the batch flushes,
    // there is nothing left to measure (also covers outgoing-only pages).
    if (ids.size === rows.length) return;
    // A native visibility event can arrive before React retires this page.
    if (!doc.hasFocus() || doc.hidden || doc.documentElement?.hasAttribute('data-window-hidden') ||
        doc.querySelector('dialog[open]')) return;
    const top = list.getBoundingClientRect().top + 50;
    const bottom = foot.getBoundingClientRect().top;
    // IntersectionObserver can be a frame behind a fast scroll. Seek the
    // first intersecting bubble in document order, then measure just the
    // viewport before the next frame or page replacement.
    let start = 0, end = rows.length;
    while (start < end) {
      const mid = (start + end) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= top) start = mid + 1;
      else end = mid;
    }
    for (let i = start; i < rows.length; i++) {
      const frame = rows[i].getBoundingClientRect();
      if (frame.top >= bottom) break;
      const id = rows[i].dataset.incoming;
      if (id && readableRow(frame.top, frame.height, top, bottom)) ids.add(id);
    }
  }, report);
  // Native dialog close doesn't bubble. The main menu and attachment
  // chooser can uncover new messages without resizing or scrolling.
  doc.addEventListener('close', tracker.schedule, true);
  doc.addEventListener('pepper-window-visibility', tracker.schedule);
  list.addEventListener('scroll', tracker.scroll);
  tracker.schedule();
  return {
    jump: tracker.jump,
    schedule: tracker.schedule,
    dispose() {
      doc.removeEventListener('close', tracker.schedule, true);
      doc.removeEventListener('pepper-window-visibility', tracker.schedule);
      list.removeEventListener('scroll', tracker.scroll);
      tracker.dispose();
    },
  };
}
