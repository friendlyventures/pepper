import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { clampPoint, cornerPoint, nearestCorner, previewSize, type Corner, type Point, type Size } from '../../mobile/callPreview';

export type PreviewCorner = RefObject<Corner>;
export const previewKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];

// The native video stage excludes chrome. Keep a small gutter within that
// stage, and retain only the snapped corner through rotation and minimize.
export function useCameraPreview(saved: PreviewCorner, enabled: boolean) {
  const [size, resize] = useState<Size>({ width: 0, height: 0 });
  const [corner, select] = useState(() => saved.current);
  const [dragged, move] = useState<Point>();
  const drag = useRef<{ offset: Point; point: Point } | null>(null);
  const margin = 12;
  const stage = { width: size.width - margin * 2, height: size.height - margin * 2 };
  const tile = previewSize(stage, true);
  const anchor = cornerPoint(stage, tile, corner);
  const point = dragged ?? anchor;
  const rect = enabled && stage.width >= 64 && stage.height >= 48
    ? { ...tile, x: point.x + margin, y: point.y + margin } : undefined;

  function cancel() {
    drag.current = null;
    move(undefined);
  }
  useLayoutEffect(cancel, [enabled, size.width, size.height]);
  function snap(next: Corner) {
    cancel();
    saved.current = next;
    select(next);
  }
  return {
    rect, resize, dragging: !!dragged,
    label: 'Move your camera preview, ' + corner.replace('Right', ' right').replace('Left', ' left'),
    begin(x: number, y: number) {
      if (rect) drag.current = { offset: { x: x - anchor.x, y: y - anchor.y }, point: anchor };
    },
    pan(x: number, y: number) {
      const active = drag.current;
      if (!active) return;
      active.point = clampPoint(stage, tile, { x: x - active.offset.x, y: y - active.offset.y });
      move(active.point);
    },
    cancel,
    end() {
      if (drag.current) snap(nearestCorner(stage, tile, drag.current.point));
    },
    cycle() {
      const clockwise: Corner[] = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'];
      snap(clockwise[(clockwise.indexOf(corner) + 1) % 4]);
    },
    key(key: string) {
      if (!previewKeys.includes(key)) return false;
      const right = key === 'ArrowRight' || (key !== 'ArrowLeft' && corner.endsWith('Right'));
      const bottom = key === 'ArrowDown' || (key !== 'ArrowUp' && corner.startsWith('bottom'));
      snap(bottom ? (right ? 'bottomRight' : 'bottomLeft') : (right ? 'topRight' : 'topLeft'));
      return true;
    },
  };
}
