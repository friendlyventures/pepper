export type Sample = { time: number; key: boolean; data: Uint8Array };

// Single-track ISO BMFF. For a still or GIF without reordered frames, a single
// chunk at a fixed offset avoids seeking or buffering a second media copy.
export function avcMovie(width: number, height: number, duration: number, config: Uint8Array,
  frames: Sample[], transform?: Uint8Array, codec = 'avc1') {
  const text = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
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
  const tkhd = box('tkhd', u32(7), zero(8), u32(1), zero(4), u32(duration), zero(16), ...(transform ? [transform] : matrix), u32(width << 16), u32(height << 16));
  const mdhd = box('mdhd', zero(12), u32(1000), u32(duration), u16(0x55c4), zero(2));
  const hdlr = box('hdlr', zero(8), text('vide'), zero(12), text('Video\0'));
  const vmhd = box('vmhd', u32(1), zero(8));
  const dinf = box('dinf', box('dref', zero(4), u32(1), box('url ', u32(1))));
  const avc = box(codec, zero(6), u16(1), zero(16), u16(width), u16(height),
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
  return [ftyp, box('mdat', ...frames.map(f => f.data)), moov];
}
