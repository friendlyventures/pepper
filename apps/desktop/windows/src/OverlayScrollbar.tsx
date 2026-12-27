import { useLayoutEffect, useRef } from 'react';

// First child of the scrolling viewport, followed by its content. Keeping
// the rail inside the scroller preserves native wheel and trackpad handling.
export function OverlayScrollbar() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const rail = ref.current!;
    const view = rail.parentElement!;
    const thumb = rail.firstElementChild as HTMLElement;
    let idle: number;
    let drag: { id: number; grip: number } | undefined;
    let thumbHeight = 0;

    function measure() {
      const { scrollHeight, clientHeight } = view;
      const range = scrollHeight - clientHeight;
      const track = clientHeight - 6;
      const size = Math.max(20, track * clientHeight / scrollHeight);
      return { range, size, travel: track - size };
    }

    function paint() {
      const { range, size, travel } = measure();
      // Finish geometry reads first. For a steady viewport only the thumb's
      // transform should change during a scroll, never its layout.
      const hidden = range <= 0 || travel <= 0;
      const y = hidden ? 0 : view.scrollTop / range * travel;
      if (rail.hidden !== hidden) rail.hidden = hidden;
      if (hidden) return;
      if (thumbHeight !== size) {
        thumbHeight = size;
        thumb.style.height = size + 'px';
      }
      thumb.style.transform = 'translateY(' + y + 'px)';
    }

    function scroll() {
      paint();
      if (!rail.hasAttribute('data-scrolling')) rail.setAttribute('data-scrolling', '');
      clearTimeout(idle);
      idle = window.setTimeout(() => rail.removeAttribute('data-scrolling'), 1000);
    }

    function move(e: PointerEvent) {
      if (drag?.id !== e.pointerId) return;
      if (!(e.buttons & 1)) return end();
      const { range, size, travel } = measure();
      const offset = e.clientY - rail.getBoundingClientRect().top - 3 - drag.grip * size;
      if (travel > 0) view.scrollTop = range * offset / travel;
    }

    function start(e: PointerEvent) {
      if (e.button !== 0 || drag) return;
      e.preventDefault();
      const box = thumb.getBoundingClientRect();
      const grip = e.target === thumb ? (e.clientY - box.top) / box.height : 0.5;
      drag = { id: e.pointerId, grip };
      rail.setPointerCapture(e.pointerId);
      rail.setAttribute('data-dragging', '');
      if (e.target !== thumb) move(e);
    }

    function end() {
      if (drag && rail.hasPointerCapture(drag.id)) rail.releasePointerCapture(drag.id);
      drag = undefined;
      rail.removeAttribute('data-dragging');
    }

    const observer = new ResizeObserver(paint);
    observer.observe(view);
    observer.observe(rail.nextElementSibling!);
    const controller = new AbortController();
    const { signal } = controller;
    view.addEventListener('scroll', scroll, { signal });
    rail.addEventListener('pointerdown', start, { signal });
    rail.addEventListener('pointermove', move, { signal });
    rail.addEventListener('lostpointercapture', end, { signal });
    window.addEventListener('blur', end, { signal });
    return () => {
      clearTimeout(idle);
      observer.disconnect();
      controller.abort();
    };
  }, []);

  return <div ref={ref} aria-hidden="true" className="win-scrollbar"><div /></div>;
}
