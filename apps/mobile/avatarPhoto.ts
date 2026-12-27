import { decode, encode } from 'fast-png';

type Size = { width: number; height: number };

// Convert the native zoom viewport to the original, oriented image pixels.
export function avatarCrop({ width, height }: Size, zoom = 1, x?: number, y?: number) {
  const side = Math.max(1, Math.round(Math.min(width, height) / Math.max(1, zoom)));
  function origin(extent: number, offset?: number) {
    const start = offset === undefined ? (extent - side) / 2 : offset * side;
    return Math.min(extent - side, Math.max(0, Math.round(start)));
  }
  return { originX: origin(width, x), originY: origin(height, y), width: side, height: side };
}

// Only inspect our own small, rasterized PNG. Both system encoders can emit
// RGBA even when every pixel is opaque. Keep the full 160px JPEG in that case.
export function transparentAvatar(bytes: Uint8Array) {
  const { channels, data, depth, height, width, palette, transparency } = decode(bytes);
  if (palette || transparency) return bytes;
  if (channels !== 4 && channels !== 2) return;
  const max = 2 ** depth - 1;
  for (let i = channels - 1; i < data.length; i += channels) {
    if (data[i] < max) {
      if (depth === 8) return bytes;
      // Extended-range iPhone images can carry 16 bits per component.
      return encode({ width, height, channels, data: Uint8Array.from(data, v => Math.round(v * 255 / max)) });
    }
  }
}
