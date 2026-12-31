type Frame = { x: number; y: number; width: number; height: number };

// Reveal the card from the host line first, then open the caption at its
// final edge. A taller draft must not expose the last line of a caption
// above the artwork before the rest of the text fits.
export function captionFlight(height: number, targetHeight: number, textHeight: number, progress: number, after: boolean) {
  'worklet';
  if (!textHeight) return { height: Math.min(targetHeight, height), shift: 0, portion: 0 };
  const caption = textHeight + 8;
  const card = targetHeight - caption;
  const visible = Math.min(height, card + progress * caption);
  const portion = Math.max(0, (visible - card) / caption);
  // Move only the contents inside their clip. A compact send can have a
  // quoted message directly above this viewport that must stay uncovered.
  return { height: visible, shift: after ? (1 - portion) * caption : 0, portion };
}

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
