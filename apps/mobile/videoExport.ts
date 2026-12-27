import { byteLength, fromByteArray, toByteArray } from 'base64-js';
import { hdrHeaderSize, hdrVideoParts, validHdrHeader } from './hdrVideo';
import { inlineMediaLimits } from './mediaQuality';
import type { ChatsProps, Message } from './model';
import { receiveVideo } from './receivedVideo';

// External apps should receive a single, unmodified, widely playable MP4.
export function inlineVideoForExport(base64: string, hdrSize?: number) {
  if (hdrSize === undefined) return base64;
  const parts = hdrVideoParts(base64, hdrSize);
  if (!parts) throw new Error('Incomplete video.');
  return parts.sdr;
}

export function primaryVideoInfo(message: Message) {
  const { hdrSize, size } = message.image ?? {};
  if (!size || !hdrSize || !Number.isSafeInteger(hdrSize) || hdrSize < 8) throw new Error('Invalid video.');
  const end = size - hdrHeaderSize - hdrSize;
  if (end < 8 || !Number.isSafeInteger(end)) throw new Error('Invalid video.');
  return { end, hdrSize };
}

// A streamed pair can have an inline-sized primary. Native staging APIs
// require that case in one piece. Otherwise keep the original chunk offsets.
export async function receivePrimaryVideo(message: Message, load: ChatsProps['loadVideo'], active: () => boolean,
  write: (offset: number, base64: string, size: number) => Promise<void> = unexpectedChunk) {
  const { end, hdrSize } = primaryVideoInfo(message);
  const inline = end <= inlineMediaLimits.video.maxBytes ? new Uint8Array(end) : undefined;
  // The extension header and the second ftyp can straddle a chunk boundary.
  const boundary = new Uint8Array(hdrHeaderSize + 8);
  await receiveVideo(message, load, {
    active,
    async write(offset, data) {
      if (offset >= end + boundary.length) return;
      if (!inline && offset + byteLength(data) <= end) return write(offset, data, end);
      const bytes = toByteArray(data);
      const split = Math.min(bytes.length, Math.max(0, end - offset));
      if (split) {
        const part = bytes.subarray(0, split);
        if (inline) inline.set(part, offset);
        else await write(offset, fromByteArray(part), end);
      }
      if (split < bytes.length) {
        const start = Math.max(0, offset - end);
        boundary.set(bytes.subarray(split, split + boundary.length - start), start);
      }
    },
  });
  if (!validHdrHeader(boundary.subarray(0, hdrHeaderSize), hdrSize) ||
      String.fromCharCode(...boundary.subarray(hdrHeaderSize + 4)) !== 'ftyp') throw new Error('Invalid video.');
  return inline && fromByteArray(inline);
}

async function unexpectedChunk(): Promise<never> {
  throw new Error('Unexpected video size.');
}
