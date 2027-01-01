export type PinFrame = { left: number; top: number; width: number; height: number };
type Screen = {
  paddingLeft: number; paddingRight: number; paddingTop: number; bottom: number;
  fold: { start: number; gap: number } | null;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

// Pin and overlay bounds are window-relative. A compact sidebar can be
// narrower than the menu, so place it in the full scene, clear of any hinge.
export function pinActionLayout(pin: PinFrame, overlay: PinFrame, screen: Screen,
  window: { width: number; height: number; fontScale: number }, rows: 2 | 3 = 2) {
  const cx = pin.left + pin.width / 2;
  const cy = pin.top + pin.height / 2;
  let left = Math.max(overlay.left, screen.paddingLeft);
  let right = Math.min(overlay.left + overlay.width, window.width - screen.paddingRight);
  if (screen.fold) {
    const hinge = screen.paddingLeft + screen.fold.start;
    if (cx < hinge) right = Math.min(right, hinge);
    else left = Math.max(left, hinge + screen.fold.gap);
  }
  left += 12;
  right -= 12;
  const top = Math.max(overlay.top, screen.paddingTop) + 10;
  const bottom = Math.min(overlay.top + overlay.height, window.height - screen.bottom) - 10;
  const scale = clamp(window.fontScale, 1, 1.5);
  const width = Math.min(78 + 132 * scale, right - left);
  const rowHeight = Math.round(24 + 24 * scale);
  const height = rows * rowHeight + 8;
  const gap = 6;
  const beside = pin.width <= 72 && pin.left + pin.width + gap + width <= right;
  const above = pin.top + pin.height + gap + height > bottom && cy > (top + bottom) / 2;
  const x = beside ? pin.left + pin.width + gap : clamp(cx - width / 2, left, right - width);
  const y = beside ? cy - height / 2 : above ? pin.top - height - gap : pin.top + pin.height + gap;
  const placedY = clamp(y, top, bottom - height);
  return {
    left: x - overlay.left, top: placedY - overlay.top, width, rowHeight,
    origin: [clamp(cx - x, 0, width), clamp(cy - placedY, 0, height), 0],
  };
}
