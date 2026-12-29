type Frame = { x: number; y: number; w: number; h: number };

// The crop and its page stay window-sized so the native image, player and
// gesture targets do not have to lay out again on every frame.
export function lightboxPose(from: Frame | null, p: number, width: number, height: number,
  w: number, h: number, zoom: number, x: number, y: number) {
  'worklet';
  if (!from || (p === 1 && (zoom !== 1 || y === 0))) {
    return { tx: 0, ty: 0, sx: 1, sy: 1, left: 0, bottom: height, panX: x, panY: y, imageX: zoom, imageY: zoom };
  }
  const tx = (from.x - width / 2) * (1 - p) + x * p;
  const ty = (from.y - height / 2) * (1 - p) + y * p;
  const cw = from.w * (1 - p) + w * zoom * p;
  const ch = from.h * (1 - p) + h * zoom * p;
  const sx = cw / width;
  const sy = ch / height;
  // Undo the crop's nonuniform stretch and fill it with the same centered
  // cover as the thumbnail. At full size this is the letterboxed image.
  const scale = Math.max(cw / w, ch / h);
  return { tx, ty, sx, sy, left: tx + (width - cw) / 2, bottom: ty + (height + ch) / 2,
    panX: 0, panY: 0, imageX: scale / sx, imageY: scale / sy };
}
