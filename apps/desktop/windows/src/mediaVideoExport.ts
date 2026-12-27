import { BlobSource, BufferTarget, CanvasSink, Conversion, Input, MP4, Mp4OutputFormat, Output, QTFF, Quality } from 'mediabunny';
import { inlineMediaLimits, mediaExportLimits, planMediaExport, type MediaQuality, type MediaQualitySource } from '../../../mobile/mediaQuality';
import { movieAudioEnabled } from './movieAudio';

const unsupported = 'Choose a playable video or attach it as a file.';
const tooLarge = 'This video is too large at this quality. Choose a shorter video, reduce quality or attach it as a file.';

// Only renderer File objects from the picker, clipboard or drop. No network,
// user-supplied filesystem path or access to Electron's privileged process.
function open(file: File) {
  return new Input({ formats: [MP4, QTFF], source: new BlobSource(file, { maxCacheSize: 4 * 1024 * 1024 }) });
}

export async function inspectVideo(file: File, signal?: AbortSignal) {
  if (!file.size || file.size > 512 * 1024 * 1024) throw new Error('Choose a video up to 512 MB or attach it as a file.');
  const input = open(file);
  const tooLong = new Error('Choose a video up to 10 minutes long or attach it as a file.');
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || await track.canBeTransparent()) throw new Error();
    const width = await track.getDisplayWidth();
    const height = await track.getDisplayHeight();
    const durationMs = Math.round(await track.computeDuration() * 1000);
    if (durationMs > 600_000) throw tooLong;
    if (Math.min(width, height) < 2 || Math.max(width, height) > 8192 ||
        await track.getCodedWidth() * await track.getCodedHeight() > 8192 * 4320 ||
        !Number.isSafeInteger(durationMs) || durationMs <= 0) throw new Error();
    const bitrate = await track.getAverageBitrate();
    const source: MediaQualitySource = {
      width, height, durationMs, kind: 'video',
      sourceVideoBitrate: bitrate && bitrate > 0 ? Math.round(bitrate) : undefined,
    };
    signal?.throwIfAborted();
    const sink = new CanvasSink(track, width >= height ? { width: Math.min(width, 480) } : { height: Math.min(height, 480) });
    const frame = await sink.getCanvas(await track.getFirstTimestamp());
    if (!frame) throw new Error();
    const { canvas } = frame;
    const poster = canvas instanceof HTMLCanvasElement
      ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8))
      : await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    if (!poster) throw new Error();
    const silent = !(await input.getPrimaryAudioTrack());
    return { source, poster, silent };
  } catch (error) {
    signal?.throwIfAborted();
    if (error === tooLong) throw error;
    throw new Error(unsupported);
  } finally {
    input.dispose();
  }
}

export async function encodeVideo(file: File, source: MediaQualitySource, quality: MediaQuality, signal: AbortSignal, extended: boolean) {
  signal.throwIfAborted();
  const input = open(file);
  const { width, height, videoBitrate, audioBitrate } = planMediaExport(source, quality);
  const limit = (extended ? mediaExportLimits : inlineMediaLimits).video.maxBytes;
  let overflow = false;
  const unclearAudio = new Error('Couldn’t preserve this video’s audio settings. Choose another video or attach it as a file.');
  try {
    const tracks = await input.getAudioTracks();
    if (tracks.length > 1) throw unclearAudio;
    const audible = tracks.length === 1 && await movieAudioEnabled(file, signal).catch(() => { throw unclearAudio; });
    signal.throwIfAborted();
    const target = new BufferTarget();
    // Write mdat progressively. In-memory fast start would retain the entire
    // encoded stream before our byte-limit check could stop the encoder.
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
    // A same-size conversion normally forwards the decoded frame straight to
    // the encoder. HLG/PQ must pass through Chromium's SDR tone mapper even
    // when no resizing or rotation is necessary. Reuse a single SDR surface.
    const video = await input.getPrimaryVideoTrack();
    const sdr = await video?.hasHighDynamicRange()
      ? new OffscreenCanvas(width, height).getContext('2d', { colorSpace: 'srgb', alpha: false })
      : undefined;
    if (sdr === null) throw new Error();
    const conversion = await Conversion.init({
      input, output, tracks: 'primary', tags: {}, showWarnings: false,
      video: {
        codec: 'avc', quality: new Quality({ bitrate: videoBitrate }),
        width, height, fit: 'contain', allowTransformationMetadata: false, forceTranscode: true,
        process: sdr ? sample => {
          sample.draw(sdr, 0, 0, width, height);
          if (sdr.isContextLost()) throw new Error();
          return sdr.canvas;
        } : undefined,
      },
      audio: audible ? { codec: 'aac', quality: new Quality({ bitrate: audioBitrate }) } : { discard: true },
    });
    const lostTrack = conversion.discardedTracks.some(({ reason, track }) =>
      reason !== 'discarded_by_user' || !track.isAudioTrack() || audible);
    if (!conversion.isValid || lostTrack || !output.tracks.some(t => t.type === 'video') ||
        audible !== output.tracks.some(t => t.type === 'audio')) {
      throw new Error();
    }
    // Conversion otherwise carries track labels (including arbitrary names)
    // across the transcode independently of the top-level metadata tags.
    for (const track of output.tracks) delete track.metadata.name;
    const stop = () => { void conversion.cancel().catch(() => {}); };
    target.on('write', ({ end }) => {
      if (!overflow && end > limit) {
        overflow = true;
        stop();
      }
    });
    signal.throwIfAborted();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await conversion.execute();
    } finally {
      signal.removeEventListener('abort', stop);
    }
    signal.throwIfAborted();
    if (overflow || !target.buffer?.byteLength || target.buffer.byteLength > limit) throw new Error();
    return new File([target.buffer], 'Video.mp4', { type: 'video/mp4' });
  } catch (error) {
    signal.throwIfAborted();
    if (error === unclearAudio) throw error;
    throw new Error(overflow ? tooLarge : unsupported);
  } finally {
    input.dispose();
  }
}
