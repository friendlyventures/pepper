import type { ChatsProps, Message } from '../../../mobile/model';
import { receiveVideo } from '../../../mobile/receivedVideo';
import { inlineMediaLimits } from '../../../mobile/mediaQuality';
import { largeFiles, saveFile } from './shell';
import './receivedVideo.css';

// Never construct a multi-megabyte data URI for an on-demand MP4. Chromium
// can page a Blob out to disk, and only one gallery page owns its object URL.
export async function videoBlob(message: Message, loadVideo: ChatsProps['loadVideo'], active: () => boolean) {
  const chunks: Blob[] = [];
  await receiveVideo(message, loadVideo, {
    active,
    async write(_, data) {
      chunks.push(new Blob([Uint8Array.fromBase64(data)]));
    },
  });
  return new Blob(chunks, { type: 'video/mp4' });
}

export async function saveVideo(blob: Blob) {
  // Removing the HDR rendition can take a chunked download back under the
  // large-file bridge's 4 MiB minimum. Save the exact AVC base either way.
  if (blob.size <= inlineMediaLimits.video.maxBytes) {
    return saveFile('Video.mp4', (await blob.bytes()).toBase64());
  }
  const id = await largeFiles.begin('Video.mp4', blob.size);
  if (!id) return;
  try {
    const chunk = 1024 ** 2;
    for (let offset = 0; offset < blob.size; offset += chunk) {
      const bytes = await blob.slice(offset, offset + chunk).arrayBuffer();
      await largeFiles.write(id, offset, new Uint8Array(bytes).toBase64());
    }
    await largeFiles.finish(id);
  } catch (error) {
    await largeFiles.abort(id).catch(() => {});
    throw error;
  }
}
