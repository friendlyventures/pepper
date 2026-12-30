type Size = { width: number; height: number };

// Offsets are fractions of the shared image. Keep the same point in view
// through window resizes and changes to the sender's encoding resolution.
export const fitScreen = { scale: 1, x: 0, y: 0 };
export type ScreenZoom = typeof fitScreen;
export const maxScreenZoom = 4;

function projected(port: Size, image: Size, zoom: ScreenZoom) {
  if (![port.width, port.height, image.width, image.height].every(n => Number.isFinite(n) && n > 0)) return;
  const fit = Math.min(port.width / image.width, port.height / image.height);
  const width = image.width * fit * zoom.scale;
  const height = image.height * fit * zoom.scale;
  return { width, height, x: bound(zoom.x, width, port.width), y: bound(zoom.y, height, port.height) };
}

export function presentationFrame(port: Size, image: Size, zoom: ScreenZoom) {
  const frame = projected(port, image, zoom);
  if (!frame) return;
  const { width, height, x, y } = frame;
  return { width, height, left: (port.width - width) / 2 + x * width, top: (port.height - height) / 2 + y * height };
}

// Native Windows video shares Mac's aspect fit. Only hand it the additional
// scale and translation in client coordinates, never image data.
export function sceneTransform(port: Size, image: Size, zoom: ScreenZoom) {
  const frame = projected(port, image, zoom);
  return frame ? { zoom: zoom.scale, panX: frame.x * frame.width, panY: frame.y * frame.height }
    : { zoom: 1, panX: 0, panY: 0 };
}

// Letterboxing is centered. An overflowing edge may reach, but never
// cross, its corresponding edge of the viewport.
function bound(offset: number, length: number, available: number) {
  const limit = Math.max(0, (length - available) / (2 * length));
  return Math.max(-limit, Math.min(limit, offset));
}

export function panScreen(port: Size, image: Size, zoom: ScreenZoom, dx: number, dy: number): ScreenZoom {
  const frame = projected(port, image, zoom);
  if (!frame || zoom.scale === 1) return fitScreen;
  const { width, height } = frame;
  return {
    scale: zoom.scale,
    x: bound(frame.x + dx / width, width, port.width),
    y: bound(frame.y + dy / height, height, port.height),
  };
}

export function presentationKey(port: Size, image: Size, zoom: ScreenZoom, key: string): ScreenZoom | undefined {
  switch (key) {
    case 'Escape': return zoom.scale > 1 ? fitScreen : undefined;
    case '0': return fitScreen;
    case '+':
    case '=':
    case '-': {
      const scale = Math.min(maxScreenZoom, zoom.scale + (key === '-' ? -0.5 : 0.5));
      return scale <= 1 ? fitScreen : panScreen(port, image, { ...zoom, scale }, 0, 0);
    }
    case 'ArrowLeft': return panScreen(port, image, zoom, 48, 0);
    case 'ArrowRight': return panScreen(port, image, zoom, -48, 0);
    case 'ArrowUp': return panScreen(port, image, zoom, 0, 48);
    case 'ArrowDown': return panScreen(port, image, zoom, 0, -48);
  }
}
