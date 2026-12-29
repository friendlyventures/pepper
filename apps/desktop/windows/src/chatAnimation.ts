import { avcMovie, type Sample } from '../../../mobile/mp4';
import { maxVideoBytes } from '../../../mobile/model';

// The node stores looping animations as silent H.264, like inline GIFs.
// Decode complete composited frames so transparency, frame disposal and
// unequal delays survive the conversion. Only one bitmap is held per step.
export async function animationClip(file: File, type: 'image/gif' | 'image/webp') {
  if (file.size > 20 * 1024 * 1024) throw new Error('Choose a GIF under 20 MB.');
  const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type, preferAnimation: true });
  try {
    await decoder.tracks.ready;
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (count < 2) return;
    const limit = new Error('Choose a shorter or smaller GIF.');
    if (count > 600) throw limit;

    const frames: Sample[] = [];
    let config: Uint8Array | undefined;
    let error: Error | undefined;
    let bytes = 0;
    let timestamp = 0;
    const encoder = new VideoEncoder({
      error: cause => { error = cause; },
      output: (chunk, metadata) => {
        if (error) return;
        bytes += chunk.byteLength;
        if (bytes > maxVideoBytes) { error = limit; return; }
        const description = metadata?.decoderConfig?.description;
        if (description) config = new Uint8Array(description as ArrayBuffer);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        frames.push({ data, time: Math.round(chunk.timestamp / 1000), key: chunk.type === 'key' });
      },
    });
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { alpha: false })!;
      for (let index = 0; index < count; index++) {
        const { image } = await decoder.decode({ frameIndex: index });
        try {
          if (!index) {
            if (image.displayWidth * image.displayHeight * count > 240_000_000) throw limit;
            const scale = Math.min(1, 640 / Math.max(image.displayWidth, image.displayHeight));
            const even = (size: number) => Math.max(2, Math.round(size * scale / 2) * 2);
            const width = canvas.width = even(image.displayWidth);
            const height = canvas.height = even(image.displayHeight);
            encoder.configure({
              codec: 'avc1.42001f', avc: { format: 'avc' }, width, height,
              bitrate: 1_300_000, framerate: 24, latencyMode: 'quality',
            });
          }
          const duration = image.duration || 100_000;
          if (timestamp + duration > 30_000_000) throw limit;
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          const frame = new VideoFrame(canvas, { timestamp, duration });
          try { encoder.encode(frame, { keyFrame: index % 60 === 0 }); }
          finally { frame.close(); }
          timestamp += duration;
        } finally { image.close(); }
        if (encoder.encodeQueueSize >= 8) await encoder.flush();
        if (error) throw error;
      }
      await encoder.flush();
      if (error) throw error;
      if (!config || frames.length !== count || !frames[0].key) throw new Error('Couldn’t encode this GIF.');
      const parts = avcMovie(canvas.width, canvas.height, Math.round(timestamp / 1000), config, frames);
      const mp4 = new File(parts, 'Animation.mp4', { type: 'video/mp4' });
      if (mp4.size > maxVideoBytes) throw limit;
      return { mp4, width: canvas.width, height: canvas.height };
    } finally {
      if (encoder.state !== 'closed') encoder.close();
    }
  } finally { decoder.close(); }
}
