/// <reference lib="esnext.typedarrays" />
import { stageDesktopMedia, type DesktopMediaSource } from '../../shared/desktopMedia';
import { inlineMediaLimits, maxPairedVideoBytes, mediaRouteFor, planMediaExport, type MediaQualityDefaults } from '../../../mobile/mediaQuality';
import type { ChatImage } from '../../../mobile/model';
import { prepareFile } from './attachmentIO';
import { animationClip } from './chatAnimation';
import { renderPhoto } from './mediaPhotoExport';

type Options = {
  defaults?: Partial<MediaQualityDefaults>;
  originals?: boolean;
  signal?: AbortSignal;
  extended?: boolean;
};

const previews = new WeakMap<ChatImage, string>();

export function previewVideoUrl(image: ChatImage) {
  return previews.get(image);
}

async function base64(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer()).toBase64();
}

async function preparedImage(blob: Blob, width: number, height: number, signal: AbortSignal, extended: boolean, video = false, canSendLargeVideo = false): Promise<ChatImage> {
  signal.throwIfAborted();
  const route = mediaRouteFor({ width, height, bytes: blob.size, kind: video ? 'video' : 'photo' },
    { canSendExtendedMedia: extended, canSendLargeVideo });
  if (route === 'unavailable') {
    throw new Error('This quality is too large for this chat. Choose a lower quality or a smaller item.');
  }
  const info = { width, height, ...(video ? { kind: 'video' as const } : {}) };
  if (route === 'chunked') {
    // Reuse the bounded IPC transfer and durable large-file spool. Only
    // the opaque ID crosses the draft boundary, never a local path.
    const file = await prepareFile(new File([blob], 'Media'), true, () => !signal.aborted);
    if (!file.localFileId) throw new Error('Couldn’t save this attachment.');
    return { ...info, jpeg: '', localFileId: file.localFileId, size: blob.size };
  }
  return { ...info, jpeg: await base64(blob) };
}

async function stageVideo(file: File, options: Options, original?: DesktopMediaSource['original']): Promise<ChatImage> {
  const { inspectVideo, encodeVideo } = await import('./mediaVideoExport');
  const { source, poster, silent } = await inspectVideo(file, options.signal);
  // A filename may restore looping for a short silent GIF, never bypass
  // inspection or disclose the original file's metadata.
  if (silent && /^Pepper-GIF-[0-9a-f-]{36}\.mp4$/i.test(file.name) &&
      Math.max(source.width, source.height) <= 640 && (source.durationMs ?? Infinity) <= 30_000) {
    const signal = options.signal ?? new AbortController().signal;
    const encoded = await encodeVideo(file, source, 'standard', signal, inlineMediaLimits.video.maxBytes);
    const { width, height } = planMediaExport(source, 'standard');
    try {
      return { kind: 'gif', width, height, jpeg: await base64(encoded.file) };
    } finally {
      await encoded.release();
    }
  }
  const jpeg = await base64(poster);
  options.signal?.throwIfAborted();
  const url = URL.createObjectURL(file);
  const image = stageDesktopMedia({ width: source.width, height: source.height, jpeg }, {
    ...source, original,
    async prepare(quality, signal, currentExtended, _includeHDR, videoLimit) {
      const extended = options.extended !== false && currentExtended;
      const { width, height } = planMediaExport(source, quality);
      const encoded = await encodeVideo(file, source, quality, signal, extended ? videoLimit : inlineMediaLimits.video.maxBytes);
      try {
        return await preparedImage(encoded.file, width, height, signal, extended, true, videoLimit > maxPairedVideoBytes);
      } finally {
        await encoded.release();
      }
    },
    release() {
      URL.revokeObjectURL(url);
      previews.delete(image);
    },
  }, options.defaults);
  previews.set(image, url);
  return image;
}

// Prefer the actual bytes to generic or misleading paste MIME types.
export async function prepareAttachment(file: File, videos: boolean, stillOnly = false, options: Options = {}): Promise<ChatImage> {
  const { signal } = options;
  signal?.throwIfAborted();
  const head = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const animated = /^GIF8[79]a/.test(head) ? 'image/gif' :
    head.startsWith('RIFF') && head.endsWith('WEBP') ? 'image/webp' : undefined;
  const type = animated ?? (head.startsWith('\x89PNG\r\n\x1a\n') ? 'image/png'
    : head.startsWith('\xff\xd8\xff') ? 'image/jpeg' : file.type);
  if (file.type !== type) file = new File([file], file.name, { type });
  const original = !stillOnly && options.originals
    ? (controller: AbortSignal) => prepareFile(file, true, () => !controller.aborted) : undefined;
  const update = new Error('Update your node to send GIFs and videos.');
  if (stillOnly) {
    if (!/^image\/(png|jpeg|webp|bmp|avif)$/.test(type) || file.size > 40 * 1024 * 1024) {
      throw new Error('Choose one still photo under 40 MB.');
    }
    if (type === 'image/webp' || type === 'image/png' || type === 'image/avif') {
      const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type, preferAnimation: true });
      try {
        await decoder.tracks.ready;
        if (decoder.tracks.selectedTrack?.frameCount !== 1) throw new Error('Choose one still photo.');
      } finally { decoder.close(); }
    }
  } else if (animated) {
    const clip = await animationClip(file, animated);
    if (clip) {
      if (!videos) throw update;
      return { kind: 'gif', width: clip.width, height: clip.height, jpeg: await base64(clip.mp4) };
    }
  } else if ((head.slice(4, 8) === 'ftyp' && !/^image\//.test(type)) ||
      type.startsWith('video/') || /\.(mp4|mov|m4v)$/i.test(file.name)) {
    if (!videos) throw update;
    return stageVideo(file, options, original);
  }
  const preview = await renderPhoto(file, undefined, signal);
  const jpeg = await base64(preview.data);
  signal?.throwIfAborted();
  return stageDesktopMedia({ width: preview.width, height: preview.height, jpeg }, {
    ...preview.source, original,
    async prepare(quality, controller, extended) {
      const { data, width, height } = await renderPhoto(file, quality, controller);
      return preparedImage(data, width, height, controller, extended && options.extended !== false && !stillOnly);
    },
  }, options.defaults);
}
