import { byteLength, fromByteArray, toByteArray } from 'base64-js';
import { avcMovie } from './mp4';

type Box = { type: string; start: number; end: number };
const chunk = 1024 ** 2;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Video preview unavailable.');
}

function one(boxes: Box[], type: string) {
  const matches = boxes.filter(b => b.type === type);
  check(matches.length === 1);
  return matches[0];
}

function fourCC(bytes: Uint8Array) {
  return String.fromCharCode(...bytes);
}

// Pepper validates a single AVC track in an unfragmented MP4. Seek only to
// its first sample and headers, including when the encoder put moov last.
// size excludes the HDR extension, which may share the final transport chunk.
async function openMovie(size: number, read: (offset: number) => Promise<string>, pageSize = chunk) {
  check(Number.isSafeInteger(size) && size >= 8 && size <= 4096 * chunk);
  const pages = new Map<number, string>();
  async function bytes(parent: Box, skip: number, length: number) {
    const start = parent.start + skip;
    check(start + length <= parent.end && length > 0 && length <= 2 * chunk);
    const result = new Uint8Array(length);
    for (let pos = start; pos < start + length;) {
      const offset = pos % pageSize;
      const base = pos - offset;
      let page = pages.get(base);
      if (!page) {
        check(pages.size < 4);
        page = await read(base);
        check(page.length <= Math.ceil(pageSize / 3) * 4);
        const count = byteLength(page);
        check(count >= Math.min(size - base, pageSize) && count <= pageSize);
        pages.set(base, page);
      }
      // Decode only the base64 quartets containing this range.
      const take = Math.min(pageSize - offset, start + length - pos);
      const part = toByteArray(page.slice(Math.floor(offset / 3) * 4, Math.ceil((offset + take) / 3) * 4));
      result.set(part.subarray(offset % 3, offset % 3 + take), pos - start);
      pos += take;
    }
    return result;
  }
  async function word(box: Box, skip: number, wide = false) {
    const data = new DataView((await bytes(box, skip, wide ? 8 : 4)).buffer);
    return wide ? data.getUint32(0) * 2 ** 32 + data.getUint32(4) : data.getUint32(0);
  }
  let boxes = 0;
  async function children(parent: Box, skip = 0) {
    const result: Box[] = [];
    const length = parent.end - parent.start;
    while (skip < length) {
      check(++boxes <= 512);
      const type = fourCC(await bytes(parent, skip + 4, 4));
      let size = await word(parent, skip);
      const header = size === 1 ? 16 : 8;
      if (size === 1) size = await word(parent, skip + 8, true);
      else if (size === 0) size = length - skip;
      check(size >= header && size <= length - skip);
      result.push({ type, start: parent.start + skip + header, end: parent.start + skip + size });
      skip += size;
    }
    return result;
  }

  const root = { type: '', start: 0, end: size };
  const top = await children(root);
  check(top[0]?.type === 'ftyp' && !top.some(b => b.type === 'moof'));
  const movie = await children(one(top, 'moov'));
  const header = movie.find(box => box.type === 'mvhd');
  let seconds: number | undefined;
  if (header && header.end - header.start >= 20) {
    // Read time only from a page already fetched for the poster. An unusual
    // layout must never spend an extra request or displace a sample page.
    const n = Math.min(header.end - header.start, 32);
    if (pages.has(Math.floor(header.start / pageSize) * pageSize) &&
        pages.has(Math.floor((header.start + n - 1) / pageSize) * pageSize)) {
      const data = new DataView((await bytes(header, 0, n)).buffer);
      const version = data.getUint8(0);
      if (!version || (version === 1 && n >= 32)) {
        const scale = data.getUint32(version ? 20 : 12);
        const ticks = version ? data.getUint32(24) * 2 ** 32 + data.getUint32(28) : data.getUint32(16);
        if (scale && ticks && Number.isSafeInteger(ticks) && (version || ticks !== 0xffffffff)) {
          const value = ticks / scale;
          if (value <= Number.MAX_SAFE_INTEGER / 1000) seconds = value;
        }
      }
    }
  }
  return { seconds, movie, children, bytes, word, top, root };
}

// Inline clips have already been downloaded. Decode just the header ranges,
// skipping media samples even when the movie header follows them.
export async function inlineVideoDuration(uri: string) {
  const prefix = 'data:video/mp4;base64,';
  if (!uri.startsWith(prefix)) return;
  const base64 = uri.slice(prefix.length);
  try {
    const size = byteLength(base64);
    if (size <= 4 * chunk) return (await openMovie(size, async () => base64, size)).seconds;
  } catch { /* Unknown duration does not prevent playback. */ }
}

export async function buildVideoPreview(size: number, read: (offset: number) => Promise<string>,
  duration?: (seconds: number) => void) {
  const { seconds, movie, children, bytes, word, top, root } = await openMovie(size, read);
  if (seconds) duration?.(seconds);
  for (const track of movie.filter(b => b.type === 'trak')) {
    const headers = await children(track);
    const media = await children(one(headers, 'mdia'));
    if (fourCC(await bytes(one(media, 'hdlr'), 8, 4)) !== 'vide') continue;
    const tkhd = one(headers, 'tkhd');
    const version = (await bytes(tkhd, 0, 1))[0];
    check(version <= 1);
    const transform = await bytes(tkhd, version ? 52 : 40, 36);

    const table = await children(one(await children(one(media, 'minf')), 'stbl'));
    const description = one(table, 'stsd');
    check(await word(description, 4) === 1);
    const [entry, extra] = await children(description, 8);
    check(entry && !extra && (entry.type === 'avc1' || entry.type === 'avc3'));
    const dimensions = await word(entry, 24);
    const width = dimensions >>> 16;
    const height = dimensions & 0xffff;
    check(width && height && Math.max(width, height) <= 1920);
    const config = one(await children(entry, 78), 'avcC');
    const length = config.end - config.start;
    check(length >= 7 && length <= 65536);
    const avc = await bytes(config, 0, length);

    // The first sample starts at the first video chunk, even for interleaved
    // audio. Never forward the source's paths, edit lists or data references.
    const sync = table.find(b => b.type === 'stss');
    if (sync) check(await word(sync, 4) > 0 && await word(sync, 8) === 1);
    const sizes = one(table, 'stsz');
    check(await word(sizes, 8) > 0);
    const sampleSize = await word(sizes, 4) || await word(sizes, 12);
    const offsets = table.find(b => b.type === 'stco') ?? one(table, 'co64');
    check(await word(offsets, 4) > 0);
    const offset = await word(offsets, 8, offsets.type === 'co64');
    check(top.some(b => b.type === 'mdat' && b.start <= offset && offset + sampleSize <= b.end));
    const data = await bytes(root, offset, sampleSize);
    const parts = avcMovie(width, height, 1000, avc, [{ time: 0, key: true, data }], transform, entry.type);
    const clip = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
      clip.set(part, at);
      at += part.length;
    }
    return 'data:video/mp4;base64,' + fromByteArray(clip);
  }
  throw new Error('Video preview unavailable.');
}
