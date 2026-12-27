import { BlobSource, Input, MP4 } from 'mediabunny';
import { hdrHeaderSize, validHdrHeader } from '../../../mobile/hdrVideo';
import type { MediaInfo } from '../../../mobile/model';

const mp4 = 'video/mp4';
const prefix = 'data:video/mp4;base64,';

export function inlineVideo(uri: string) {
  if (!uri.startsWith(prefix)) throw new Error('Invalid video.');
  return new Blob([Uint8Array.fromBase64(uri.slice(prefix.length))], { type: mp4 });
}

// The node validates both movies. Check the signed boundaries again before
// handing a slice to a decoder, the clipboard or a save dialog. Blob.slice
// shares backing storage, even for an on-demand 64 MiB video.
export async function videoRenditions(file: Blob, image: MediaInfo): Promise<{ sdr: Blob; hdr?: Blob }> {
  if (image.hdrSize === undefined) return { sdr: file };
  const size = image.hdrSize;
  const offset = file.size - size;
  const end = offset - hdrHeaderSize;
  if (image.kind !== 'video' || file.size !== image.size || !Number.isSafeInteger(size) || end < 8 || size < 8) {
    throw new Error('Invalid video.');
  }
  const [start, extension] = await Promise.all([file.slice(0, 8).bytes(), file.slice(end, offset + 8).bytes()]);
  if (String.fromCharCode(...start.subarray(4)) !== 'ftyp' ||
      !validHdrHeader(extension.subarray(0, hdrHeaderSize), size) ||
      String.fromCharCode(...extension.subarray(hdrHeaderSize + 4)) !== 'ftyp') throw new Error('Invalid video.');
  return { sdr: file.slice(0, end, mp4), hdr: file.slice(offset, file.size, mp4) };
}

// HEVC support varies with the installed decoder and the current monitor.
// Query the actual track profile and color transfer only on HDR displays.
export async function canPlayHdr(hdr: Blob) {
  const display = matchMedia('(dynamic-range: high)');
  if (!display.matches || !navigator.mediaCapabilities?.decodingInfo) return false;
  const input = new Input({ formats: [MP4], source: new BlobSource(hdr, { maxCacheSize: 1024 ** 2 }) });
  async function probe() {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return false;
    const codec = await track.getCodecParameterString();
    const color = await track.getColorSpace();
    if (!codec?.startsWith('hvc1.2.') || String(color.transfer) !== 'hlg' || String(color.primaries) !== 'bt2020') return false;
    const stats = await track.computePacketStats(60);
    const video: VideoConfiguration = {
      contentType: mp4 + '; codecs="' + codec + '"', colorGamut: 'rec2020', transferFunction: 'hlg',
      width: await track.getCodedWidth(), height: await track.getCodedHeight(),
      framerate: stats.averagePacketRate, bitrate: Math.ceil(stats.averageBitrate),
    };
    const result = await navigator.mediaCapabilities.decodingInfo({ type: 'file', video });
    return result.supported && result.smooth && display.matches;
  }
  // Keep the base immediately usable if the platform stalls during a probe.
  let timer: number | undefined;
  try {
    return await Promise.race([probe(), new Promise<boolean>(resolve => {
      timer = window.setTimeout(() => resolve(false), 500);
    })]);
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
    input.dispose();
  }
}
