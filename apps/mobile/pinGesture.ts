export type PinSlot = { x: number; y: number; index: number };

type Rect = { left: number; top: number; width: number; height: number };

// A release in the gap under a pin still belongs to the grid. The list
// starts below the last row, regardless of which pin was picked up.
export function pinDropZone(x: number, y: number, edge: number, stage: Rect) {
  'worklet';
  if (x < stage.left || x >= stage.left + stage.width || y < stage.top || y >= stage.top + stage.height) return 'cancel';
  return y >= stage.top + edge ? 'list' : 'pins';
}

// UIKit needs its destination before the new row exists. Use the adjacent
// row's actual edge (row heights vary) and account for a disappearing pin row.
export function unpinLanding({ stage, gridBottom, tile, columns, count, diameter, narrow, rtl, next, previous, first }: {
  stage: Rect; gridBottom: number; tile: Rect; columns: number; count: number; diameter: number;
  narrow: boolean; rtl: boolean; next?: Rect; previous?: Rect; first: boolean;
}) {
  const top = next?.top ?? (previous ? previous.top + previous.height : first ? gridBottom : Infinity);
  const edge = gridBottom - stage.top + 12;
  // A chat row or compact rail slot moves as a whole, at its measured size.
  if (tile.width === stage.width) {
    return { edge, x: stage.width / 2, y: Math.min(stage.height, top - stage.top - tile.height / 2), scale: 1 };
  }
  const removedHeight = (count - 1) % columns === 0 ? tile.height : 0;
  const avatarSize = narrow ? 44 : 56;
  const scale = avatarSize / diameter;
  const x = (narrow ? 12 : 20) + avatarSize / 2;
  const center = top - removedHeight - stage.top + (narrow ? 9 : 11) + avatarSize / 2;
  return {
    edge, x: rtl ? stage.width - x : x,
    y: Math.min(stage.height, center) + (tile.height / 2 - 11 - diameter / 2) * scale,
    scale,
  };
}

// Use radial slop for a tentative hold. Crossing it commits to dragging,
// including when a finger subsequently returns to the original pin.
export function pinMoved(dragging: boolean, dx: number, dy: number) {
  'worklet';
  return dragging || dx * dx + dy * dy >= 100;
}

// The final row may be centered, so use measured centers rather than a
// rectangular grid. A small dead band avoids jitter and repeated haptics
// as a finger rests on the boundary between two slots.
export function pinTarget(slots: readonly PinSlot[], x: number, y: number, current: number) {
  'worklet';
  let previous = Infinity;
  let best = Infinity;
  let index = current;
  for (const slot of slots) {
    const distance = (slot.x - x) ** 2 + (slot.y - y) ** 2;
    if (slot.index === current) previous = distance;
    if (distance < best) { index = slot.index; best = distance; }
  }
  return Math.sqrt(best) + 8 < Math.sqrt(previous) ? index : current;
}
