// Native desktop renderers use the same scroll distances without a JS scroll callback.
export function portraitRange(size: number, reduceMotion = false) {
  'worklet';
  const shrink = reduceMotion ? 0 : 0.28;
  return { shrink, end: size * (1 - shrink), start: size * (reduceMotion ? 1.4 : 1 + shrink) };
}

// Distance from the top of the sender's first bubble to the sticky
// portrait's bottom edge, in screen points. No clock or scroll direction.
export function portraitMotion(available: number, size: number, reduceMotion = false) {
  'worklet';
  const { shrink, end, start } = portraitRange(size, reduceMotion);
  const t = Math.max(0, Math.min(1, (start - available) / (start - end)));
  // Keep the lower edge still. The remaining space above the circle is
  // shrink * size * (1 - t)², so adjacent senders can never intersect.
  const inset = shrink * t * t;
  return { opacity: 1 - t * t * (3 - 2 * t), scale: 1 - inset, translateY: size * inset / 2 };
}

export type PortraitBounds = { y: number; height: number };

// Inverted cells measure up from the bottom. Native hit tests stop at
// cell boundaries, even when the portrait is drawn across two rows.
// Place a target in each intersected cell but only paint the one that
// owns the lower edge. Both cells belong to the same sender's run.
export function portraitPlacement(limit: number, cell: PortraitBounds, bubble: PortraitBounds,
  first: boolean, last: boolean, size: number, reduced: boolean) {
  'worklet';
  const edge = limit - cell.y;
  if (edge >= cell.height) return null;
  if (!last && edge < 0) {
    return edge <= -size ? null : { translateY: -edge, scale: 1, opacity: 0 };
  }
  const inset = last ? Math.max(cell.height - bubble.y - bubble.height, edge) : edge;
  const motion = first ? portraitMotion(cell.height - bubble.y - inset, size, reduced) : null;
  if (motion?.opacity === 0) return null;
  return { translateY: -inset + (motion?.translateY ?? 0), scale: motion?.scale ?? 1, opacity: motion?.opacity ?? 1 };
}
