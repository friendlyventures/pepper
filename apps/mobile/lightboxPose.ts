type Frame = { x: number; y: number; w: number; h: number };

// The page, player and gesture targets stay window-sized. Change only the mask
// bounds to crop, and scale the mask and its contents together. Stretching a
// window-shaped mask on each axis turns the thumbnail’s circular corners oval.
export function lightboxPose(from: Frame | null, p: number, width: number, height: number,
  w: number, h: number, zoom: number, x: number, y: number) {
  'worklet';
  if (!from || (p === 1 && (zoom !== 1 || y === 0))) {
    return { tx: 0, ty: 0, width, height, scale: 1, round: 0, left: 0, bottom: height, panX: x, panY: y, zoom };
  }
  const tx = (from.x - width / 2) * (1 - p) + x * p;
  const ty = (from.y - height / 2) * (1 - p) + y * p;
  const cw = from.w * (1 - p) + w * zoom * p;
  const ch = from.h * (1 - p) + h * zoom * p;
  // Match the centered cover of the thumbnail, including cropped album cards.
  const scale = Math.max(cw / w, ch / h);
  // A drag begins rounding the image. Continue from the exact release shape
  // on the same curve as the return, reaching the real radii only at landing.
  const drag = zoom === 1 ? Math.min(0.5, Math.abs(y) / height) : 0;
  const round = (1 - p + p * drag) / scale;
  return { tx, ty, width: cw / scale, height: ch / scale, scale, round,
    left: tx + (width - cw) / 2, bottom: ty + (height + ch) / 2, panX: 0, panY: 0, zoom: 1 };
}
