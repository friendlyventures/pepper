// Keep enough time to cross a wide composer. Lift while the text is
// gathering and spend less of the flight expanding at the destination.
export const glassDuration = 375;
export const glassLiftDelay = 40;
const gatherDuration = 160;
const receiptStart = glassDuration * 0.7;

// A slow mount is not a sample of the display rate. Never borrow time
// from it or a missed frame. Limit only the first longer interval, using
// the actual previous delta so sustained refresh changes take effect.
export function glassStep(previousDelta: number, delta: number) {
  'worklet';
  if (!previousDelta) return Math.min(delta, 1000 / 60);
  const interval = Math.max(previousDelta, 1000 / 120);
  return Math.min(delta, 1000 / 30, interval * 1.25);
}

function smooth(t: number) {
  'worklet';
  return t * t * (3 - 2 * t);
}

// The receipt already occupies its final slot behind the rising fill.
// Keep it transparent until the bubble has cleared that slot.
export function receiptOpacity(ms: number) {
  'worklet';
  return smooth(Math.max(0, (ms - receiptStart) / (glassDuration - receiptStart)));
}

// Only the fill changes width. Both layers scale around their top left,
// keeping the glyphs laid out at the landed width throughout the flight.
export function glassFrame(ms: number,
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number; footerHeight: number },
  glass: { leading: boolean; space: number; insetDelta?: number; pivotHeight?: number },
  maxRecoil?: number) {
  'worklet';
  const gather = smooth(Math.min(1, ms / gatherDuration));
  const settle = smooth(Math.max(0, (ms - gatherDuration) / (glassDuration - gatherDuration)));
  // Scaling from the trailing edge also shifts the first glyph. Bound the
  // return trip on wide messages without changing their line breaks.
  const shrink = maxRecoil === undefined ? 0.24 : Math.min(0.24, maxRecoil / Math.max(1, to.width));
  const scale = 1 - shrink * (gather - settle);
  const width = to.width + (from.width + glass.space - to.width) * (1 - gather);
  const finalHeight = to.height + to.footerHeight;
  const right = from.x + from.width + (glass.leading ? 0 : glass.space);
  const x = right + (to.x + to.width - right) * gather - width * scale;

  // Stay inside the real composer glass for the first few frames, then
  // lift through its edge. Account for the editor and bubble padding.
  const inset = glass.insetDelta ?? 2;
  const t = Math.max(0, (ms - glassLiftDelay) / (glassDuration - glassLiftDelay));
  const lift = 1 - (1 - t) ** 4 * (1 + 4 * t);
  // Reveal the offscreen part of a tall draft upward as space opens.
  // The glyph clip and scroll offset must reveal that same slice.
  const hidden = Math.max(0, to.height - from.height + 2 * inset);
  const textHeight = to.height - hidden * (1 - lift);
  const height = from.height + (finalHeight - hidden - from.height) * gather + hidden * lift;
  const center = from.y - inset + from.height / 2;
  // Contract around at most the first three lines (21pt each + 9pt insets).
  // Otherwise the first line dips further down with every extra line.
  const pivotShift = Math.max(0, from.height - (glass.pivotHeight ?? 3 * 21 + 2 * 9)) / 2;
  const y = center + (to.y + finalHeight / 2 - center) * lift - height * scale / 2 - pivotShift * (1 - scale);
  return { x, y, width, height, scale, gather, textHeight, lift,
    textX: x + (glass.leading ? glass.space * (1 - gather) * scale : 0),
    textY: y + inset * (1 - gather) * scale };
}
