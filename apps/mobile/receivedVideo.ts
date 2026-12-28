import { toByteArray } from 'base64-js';
import type { DownloadSink } from './largeFiles';
import { inlineMediaLimits, maxPairedVideoBytes, mediaExportLimits } from './mediaQuality';
import type { ChatsProps, Message } from './model';

// Large videos have no inline poster. Only the selected gallery page (or an
// explicit export) may request them. Never read a path or URL out of history.
export function deferredVideo(message: Message): message is Message & { image: { kind: 'video'; size: number } } {
  return message.image?.kind === 'video' && (message.image.size ?? 0) > inlineMediaLimits.video.maxBytes;
}

export async function receiveVideo(message: Message, loadVideo: ChatsProps['loadVideo'], sink: DownloadSink) {
  const size = message.image?.size;
  const limit = message.image?.hdrSize === undefined ? mediaExportLimits.video.maxBytes : maxPairedVideoBytes;
  if (!loadVideo || !deferredVideo(message) || !size || !Number.isSafeInteger(size) ||
      size > limit || !sink.active()) throw new Error('Video unavailable.');
  let written = 0;
  await loadVideo(message, {
    active: sink.active,
    async write(offset, data) {
      const length = Math.min(size - written, 1024 ** 2);
      if (!sink.active() || offset !== written || length <= 0 || data.length !== Math.ceil(length / 3) * 4 ||
          data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0) !== length) {
        throw new Error('Unexpected video chunk.');
      }
      // Validate the container signature before any platform writes to its
      // player or clipboard. The transport already checks base64 per chunk.
      if (!offset && String.fromCharCode(...toByteArray(data.slice(0, 12)).subarray(4, 8)) !== 'ftyp') {
        throw new Error('Invalid video.');
      }
      await sink.write(offset, data);
      written += length;
    },
  });
  if (!sink.active() || written !== size) throw new Error('Incomplete video.');
}
