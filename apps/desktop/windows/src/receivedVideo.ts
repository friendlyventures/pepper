import type { ChatsProps, Message } from '../../../mobile/model';
import { receiveVideo } from '../../../mobile/receivedVideo';
import { videoReplayKey } from '../../../mobile/videoReplay';
import { inlineMediaLimits } from '../../../mobile/mediaQuality';
import { copyClip, largeFiles, saveFile } from './shell';
import { temporaryVideo } from './videoStorage';
import { cachedVideo, keepVideo } from './replayCache';
import './receivedVideo.css';

// Clipboard IPC makes a contiguous copy. Apply the shell's limit before
// downloading for a copy and again before allocating the ArrayBuffer.
export const videoCopyLimit = 64 * 1024 ** 2;

export async function copyVideo(blob: Blob, active: () => boolean) {
  if (!active()) return;
  if (blob.size > videoCopyLimit) throw new Error('Video too large to copy.');
  const data = await blob.arrayBuffer();
  if (active()) await copyClip(data, 'video');
}

export async function downloadVideo(message: Message, loadVideo: ChatsProps['loadVideo'], active: () => boolean) {
  const key = videoReplayKey(message, loadVideo);
  const valid = () => active() && (!key || videoReplayKey(message, loadVideo) === key);
  let result = key ? await cachedVideo(key, message.image!.size!, valid, 'play') : undefined;
  if (!result) {
    // The mailbox already checks every chunk while writing. Resolve the
    // persistent cache identity only at the lookup and commit boundaries.
    const clip = await temporaryVideo(stream => receiveVideo(message, loadVideo, {
      active,
      write: (_, data) => stream.write(Uint8Array.fromBase64(data)),
    }), size => size === message.image?.size && valid());
    result = key ? await keepVideo(key, clip, valid) : clip;
  }
  if (!valid()) {
    await result.release();
    throw new Error('Video unavailable.');
  }
  return result;
}

export async function saveVideo(blob: Blob, active: () => boolean) {
  if (!active()) return;
  // Removing the HDR rendition can take a chunked download back under the
  // large-file bridge's 4 MiB minimum. Save the exact AVC base either way.
  if (blob.size <= inlineMediaLimits.video.maxBytes) {
    const data = await blob.bytes();
    if (active()) await saveFile('Video.mp4', data.toBase64());
    return;
  }
  const id = await largeFiles.begin('Video.mp4', blob.size);
  if (!id) return;
  try {
    const chunk = 1024 ** 2;
    for (let offset = 0; offset < blob.size; offset += chunk) {
      if (!active()) throw new Error('Save cancelled.');
      const bytes = await blob.slice(offset, offset + chunk).arrayBuffer();
      if (!active()) throw new Error('Save cancelled.');
      await largeFiles.write(id, offset, new Uint8Array(bytes).toBase64());
    }
    if (!active()) throw new Error('Save cancelled.');
    await largeFiles.finish(id);
  } catch (error) {
    await largeFiles.abort(id).catch(() => {});
    throw error;
  }
}
