// Coordinates are local to the usable video stage, after controls and
// safe-area insets. Only remember the corner, never stale pixel offsets.
export type Corner = 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

// Fill small differences between a camera and its viewport. A desktop
// landscape camera on a portrait phone needs the entire frame by default.
// Screen shares have separate zoom controls and always start fitted.
export function cameraFit(stage: Size, width?: number, height?: number) {
  return width && height && stage.width > 0 && stage.height > 0 &&
    Math.abs(stage.width / stage.height - width / height) < 0.15 ? 'cover' : 'contain';
}

export function previewSize(stage: Size, landscape = false): Size {
  if (stage.width <= 0 || stage.height <= 0) return { width: 0, height: 0 };
  const ratio = landscape ? 4 / 3 : 3 / 4;
  const preferred = Math.min(stage.width * 0.29, stage.height * 0.4 * ratio);
  const minimum = Math.max(48, 48 * ratio);
  const width = Math.floor(Math.min(stage.width, stage.height * ratio,
    landscape ? 192 : 144, Math.max(minimum, preferred)));
  return { width, height: Math.round(width / ratio) };
}

export function clampPoint(stage: Size, tile: Size, point: Point): Point {
  'worklet';
  return {
    x: Math.max(0, Math.min(stage.width - tile.width, point.x)),
    y: Math.max(0, Math.min(stage.height - tile.height, point.y)),
  };
}

export function cornerPoint(stage: Size, tile: Size, corner: Corner): Point {
  'worklet';
  return {
    x: corner === 'topLeft' || corner === 'bottomLeft' ? 0 : Math.max(0, stage.width - tile.width),
    y: corner === 'topLeft' || corner === 'topRight' ? 0 : Math.max(0, stage.height - tile.height),
  };
}

export function nearestCorner(stage: Size, tile: Size, point: Point): Corner {
  'worklet';
  const right = point.x * 2 + tile.width >= stage.width;
  const bottom = point.y * 2 + tile.height >= stage.height;
  if (bottom) return right ? 'bottomRight' : 'bottomLeft';
  return right ? 'topRight' : 'topLeft';
}
