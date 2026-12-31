type Frame = { x: number; y: number; width: number; height: number };

// Keep all glyphs and artwork at their measured transcript width. Move a
// single clipping window from the draft preview to the final bubble, on
// the same clock as the space opening in the transcript.
export function linkFlight(from: Frame, to: Frame & { quoteHeight: number; footerHeight: number }, progress: number) {
  'worklet';
  const p = Math.max(0, Math.min(1, progress));
  const width = Math.max(1, to.width);
  const scale = 1 + (from.width / width - 1) * (1 - p);
  const header = to.quoteHeight;
  const y = from.y + (to.y - from.y) * p - header * scale;
  const body = from.height * (1 - p) + (to.height + to.footerHeight) * p;
  return { x: from.x + (to.x - from.x) * p, y, width, height: header + body / scale, scale };
}
