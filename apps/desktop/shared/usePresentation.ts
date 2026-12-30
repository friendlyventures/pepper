import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { panScreen, presentationFrame, presentationKey, type ScreenZoom } from './presentation';

export type ScreenKey = RefObject<((key: string) => boolean) | null>;
export type PresentationProps = {
  callId: string; name: string; width: number; height: number;
  screenKey: ScreenKey; saved: RefObject<ScreenZoom>;
};

export function usePresentation({ width, height, screenKey, saved }: PresentationProps) {
  const [port, resize] = useState({ width: 0, height: 0 });
  const [zoom, update] = useState(() => saved.current);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const image = { width, height };
  const frame = presentationFrame(port, image, zoom);
  useLayoutEffect(() => {
    drag.current = null;
    // Clamp the saved focal point too. Once an axis is letterboxed, a
    // later zoom must start at its visible center, not a stale edge.
    if (port.width && port.height) saved.current = panScreen(port, { width, height }, saved.current, 0, 0);
    update(saved.current);
  }, [saved, width, height, port]);

  function move(next: ScreenZoom) {
    saved.current = next;
    update(next);
  }

  function command(key: string) {
    if (!frame) return false;
    const next = presentationKey(port, image, saved.current, key);
    if (!next) return false;
    drag.current = null;
    move(next);
    return true;
  }
  useLayoutEffect(() => {
    screenKey.current = command;
    return () => { screenKey.current = null; };
  });
  return {
    zoom, frame, resize, command, zoomed: zoom.scale > 1,
    begin(x: number, y: number) { drag.current = { x, y }; },
    pan(x: number, y: number) {
      const last = drag.current;
      if (!last) return;
      drag.current = { x, y };
      move(panScreen(port, image, saved.current, x - last.x, y - last.y));
    },
    end() { drag.current = null; },
  };
}
