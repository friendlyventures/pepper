import { requireNativeModule } from 'expo';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import { hdrHeaderSize, validHdrHeader } from './hdrVideo';
import { maxPairedVideoBytes } from './mediaQuality';
import type { Message } from './model';
import { removeClip, temporaryClip } from './receivedVideoFile';

const actions = requireNativeModule<{
  canPlayHdrVideo?: (width: number, height: number) => Promise<boolean>;
}>('PepperActions');

// The base MP4 belongs to the existing player/download. Never rewrite it.
// Only the selected viewer page needs a private copy of the HLG movie.
export async function hdrPlaybackClip(uri: string, image: Message['image'], active: () => boolean) {
  if (image?.kind !== 'video' || !image.hdrSize || !image.size) return;
  const { width, height, hdrSize, size } = image;
  const offset = size - hdrSize;
  if (!Number.isSafeInteger(size) || !Number.isSafeInteger(hdrSize) || hdrSize < 16 ||
      offset < hdrHeaderSize + 16 || size > maxPairedVideoBytes) return;
  let file: File | undefined;
  let complete = false;
  try {
    if (!await actions.canPlayHdrVideo?.(width, height) || !active()) return;
    const source = new File(uri);
    const parent = source.parentDirectory.uri;
    if (parent !== new Directory(Paths.cache, 'transcript-clips').uri &&
        parent !== new Directory(Paths.cache, 'video-replay').uri) return;
    if (source.size !== size || Paths.availableDiskSpace < hdrSize) return;
    const input = source.open(FileMode.ReadOnly);
    try {
      input.offset = offset - hdrHeaderSize;
      if (!validHdrHeader(await input.readBytes(hdrHeaderSize), hdrSize) || !active()) return;
      file = temporaryClip();
      file.create();
      const output = file.open(FileMode.WriteOnly);
      try {
        for (let written = 0; written < hdrSize;) {
          const length = Math.min(1024 * 1024, hdrSize - written);
          const bytes = await input.readBytes(length);
          if (!active() || bytes.length !== length ||
              (!written && String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp')) return;
          await output.writeBytes(bytes);
          if (!active()) return;
          written += length;
        }
      } finally { output.close(); }
    } finally { input.close(); }
    complete = file.size === hdrSize;
    if (complete) return file;
  } catch {
    // The SDR movie remains playable if hardware probing, seeking or staging fails.
  } finally { if (!complete) removeClip(file); }
}
