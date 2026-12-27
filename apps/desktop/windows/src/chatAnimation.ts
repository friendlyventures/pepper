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
      const mp4 = pack(canvas.width, canvas.height, Math.round(timestamp / 1000), config, frames);
      if (mp4.size > maxVideoBytes) throw limit;
      return { mp4, width: canvas.width, height: canvas.height };
    } finally {
      if (encoder.state !== 'closed') encoder.close();
    }
  } finally { decoder.close(); }
}

type Sample = { time: number; key: boolean; data: Uint8Array };

// Single-track ISO BMFF. Baseline AVC has no reordered frames. A single
// chunk at a fixed offset avoids seeking or buffering a second media copy.
function pack(width: number, height: number, duration: number, config: Uint8Array, frames: Sample[]) {
  const text = (s: string) => new TextEncoder().encode(s);
  const u16 = (x: number) => new Uint8Array([x >>> 8, x]);
  const u32 = (x: number) => new Uint8Array([x >>> 24, x >>> 16, x >>> 8, x]);
  const zero = (n: number) => new Uint8Array(n);
  const box = (type: string, ...parts: Uint8Array[]) => {
    const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 8));
    let offset = 0;
    for (const part of [u32(bytes.length), text(type), ...parts]) {
      bytes.set(part, offset);
      offset += part.length;
    }
    return bytes;
  };
  const ftyp = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41'));
  const matrix = [u32(65536), zero(12), u32(65536), zero(12), u32(1 << 30)];
  const mvhd = box('mvhd', zero(12), u32(1000), u32(duration), u32(65536), u16(256), zero(10), ...matrix, zero(24), u32(2));
  const tkhd = box('tkhd', u32(7), zero(8), u32(1), zero(4), u32(duration), zero(16), ...matrix, u32(width << 16), u32(height << 16));
  const mdhd = box('mdhd', zero(12), u32(1000), u32(duration), u16(0x55c4), zero(2));
  const hdlr = box('hdlr', zero(8), text('vide'), zero(12), text('Video\0'));
  const vmhd = box('vmhd', u32(1), zero(8));
  const dinf = box('dinf', box('dref', zero(4), u32(1), box('url ', u32(1))));
  const avc = box('avc1', zero(6), u16(1), zero(16), u16(width), u16(height),
    u32(72 << 16), u32(72 << 16), zero(4), u16(1), zero(32), u16(24), u16(0xffff), box('avcC', config));
  const count = u32(frames.length);
  const times = frames.flatMap(({ time }, i) => {
    const interval = (frames[i + 1]?.time ?? duration) - time;
    if (interval <= 0) throw new Error('Couldn’t encode GIF timing.');
    return [u32(1), u32(interval)];
  });
  const keys = frames.flatMap(({ key }, i) => key ? [u32(i + 1)] : []);
  const stbl = box('stbl',
    box('stsd', zero(4), u32(1), avc),
    box('stts', zero(4), count, ...times),
    box('stss', zero(4), u32(keys.length), ...keys),
    box('stsc', zero(4), u32(1), u32(1), count, u32(1)),
    box('stsz', zero(8), count, ...frames.map(f => u32(f.data.byteLength))),
    box('stco', zero(4), u32(1), u32(ftyp.length + 8)));
  const moov = box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', vmhd, dinf, stbl))));
  return new File([ftyp, box('mdat', ...frames.map(f => f.data)), moov], 'Animation.mp4', { type: 'video/mp4' });
}
