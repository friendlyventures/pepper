import { planMediaExport, type MediaQuality } from '../../../mobile/mediaQuality';

function hasTransparency(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

// Decode only the selected still. Chromium applies EXIF orientation, and
// drawing into a fresh sRGB canvas drops EXIF, location, XMP and thumbnails.
export async function renderPhoto(file: File, quality?: MediaQuality, signal?: AbortSignal) {
  if (!/^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(file.type) || !file.size || file.size > 40 * 1024 * 1024) {
    throw new Error('Choose a PNG, JPEG, WebP, AVIF, BMP or GIF under 40 MB.');
  }
  signal?.throwIfAborted();
  const image = new Image();
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Couldn’t open this photo.'));
      image.src = url;
    });
    signal?.throwIfAborted();
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width * height > 72_000_000 || Math.max(width, height) > 32_768) {
      throw new Error('Choose a smaller photo or attach it as a file.');
    }
    const plan = planMediaExport({ width, height }, quality ?? 'standard');
    // The preview is disposable. The selected quality always renders again
    // from the File, never from this preview or the last compressed export.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Couldn’t prepare this photo.');
    const scale = quality ? 1 : Math.min(1, 640 / Math.max(plan.width, plan.height));
    canvas.width = Math.max(1, Math.round(plan.width * scale));
    canvas.height = Math.max(1, Math.round(plan.height * scale));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const hasAlpha = hasTransparency(ctx);
    const result = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,
      hasAlpha ? 'image/png' : 'image/jpeg', quality ? plan.jpegQuality : 0.8));
    signal?.throwIfAborted();
    if (!result) throw new Error('Couldn’t prepare this photo.');
    return { source: { width, height, hasAlpha }, data: result, width: canvas.width, height: canvas.height };
  } finally {
    canvas.width = canvas.height = 0;
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
