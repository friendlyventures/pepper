export const darkPinShade = '#000000';

export function pinDiameter(stride: number) {
  return Math.max(52, Math.min(88, Math.round(stride * 0.73)));
}

// A smaller disc casts a soft pool of color below the portrait, leaving the
// sides clean. Use the initials' fill when available, never decode a photo.
export function pinShadow(size: number, light: boolean, tint?: string) {
  const scale = size / 83;
  const geometry = {
    inset: Math.round(6 * scale),
    offset: Math.round(12 * scale),
    radius: Math.round(7 * scale),
  };
  if (!light) return { ...geometry, color: darkPinShade, opacity: 0.28 };
  if (!tint) return { ...geometry, color: '#222033', opacity: 0.14 };

  // Deepen pastel avatar fills so their hue survives the blur on light panels.
  const color = tint.replace(/[a-f0-9]{2}/gi, channel =>
    Math.round(parseInt(channel, 16) * 0.68).toString(16).padStart(2, '0'));
  return { ...geometry, color, opacity: 0.20 };
}

export function pinBoxShadow(size: number, light: boolean, tint?: string) {
  const { inset, offset, radius, color, opacity } = pinShadow(size, light, tint);
  const alpha = Math.round(255 * opacity).toString(16).padStart(2, '0');
  return `0 ${offset}px ${2 * radius}px -${inset}px ${color}${alpha}`;
}
