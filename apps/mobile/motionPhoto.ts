import { fromByteArray, toByteArray } from 'base64-js';

export const motionPhotoLimits = {
  maxBytes: 8 * 1024 * 1024,
  maxMotionBytes: 4 * 1024 * 1024,
  maxDurationUs: 4_000_000,
  maxEdge: 1920,
} as const;

export type MotionPhotoInfo = { offset: number; length: number; timestampUs: number };

// Only the compact Motion Photo v1 directory emitted by Pepper is accepted.
// Like the node, allow reordered attributes but no extra resources or metadata.
function directory(xml: string) {
  const timestamp = /Camera:MotionPhotoPresentationTimestampUs=["'](-1|\d{1,7})["']/.exec(xml)?.[1];
  const length = /Item:Length=["']([1-9]\d{0,6})["']/.exec(xml)?.[1];
  if (!timestamp || !length || Number(length) > motionPhotoLimits.maxMotionBytes) return;
  const tags = xml.trim().replace(/='([^'"]*)'/g, '="$1"').replace(/\s*\/>/g, ' />').split(/>\s*</);
  function tag(name: string, ...fields: string[]) {
    const [key, ...attrs] = (tags.shift() ?? '').trim().split(/\s+/);
    return key === name && attrs.sort().join(' ') === fields.sort().join(' ');
  }
  if (tag('<x:xmpmeta', 'xmlns:x="adobe:ns:meta/"') &&
      tag('rdf:RDF', 'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"') &&
      tag('rdf:Description', 'xmlns:Camera="http://ns.google.com/photos/1.0/camera/"',
        'xmlns:Container="http://ns.google.com/photos/1.0/container/"',
        'xmlns:Item="http://ns.google.com/photos/1.0/container/item/"',
        'Camera:MotionPhoto="1"', 'Camera:MotionPhotoVersion="1"',
        'Camera:MotionPhotoPresentationTimestampUs="' + timestamp + '"') &&
      tag('Container:Directory') && tag('rdf:Seq') && tag('rdf:li', 'rdf:parseType="Resource"') &&
      tag('Container:Item', 'Item:Mime="image/jpeg"', 'Item:Semantic="Primary"', 'Item:Padding="0"', '/') &&
      tag('/rdf:li') && tag('rdf:li', 'rdf:parseType="Resource"') &&
      tag('Container:Item', 'Item:Mime="video/mp4"', 'Item:Semantic="MotionPhoto"', 'Item:Length="' + length + '"', '/') &&
      tags.join(' ') === '/rdf:li /rdf:Seq /Container:Directory /rdf:Description /rdf:RDF /x:xmpmeta>') {
    return { length: Number(length), timestampUs: Number(timestamp) };
  }
}

// Walk just the box tables, never sample data. The node additionally verifies
// decode timelines and codec configurations before publishing a clip.
function validMovie(bytes: Uint8Array, timestampUs: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (i: number) => view.getUint32(i);
  const name = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4));
  type Box = { type: string; start: number; end: number };
  function boxes({ start, end }: Box, skip = 0) {
    const result: Box[] = [];
    for (let i = start + skip; i < end;) {
      if (end - i < 8 || result.length >= 128) return [];
      let size = u32(i);
      const header = size === 1 ? 16 : 8;
      if (size === 1) {
        if (end - i < 16 || u32(i + 8)) return [];
        size = u32(i + 12);
      }
      if (size < header || size > end - i) return [];
      result.push({ type: name(i + 4), start: i + header, end: i + size });
      i += size;
    }
    return result;
  }
  function child(parent: Box | undefined, type: string) {
    if (!parent) return;
    const matches = boxes(parent).filter(b => b.type === type);
    return matches.length === 1 ? matches[0] : undefined;
  }
  function durationUs(box?: Box) {
    if (!box || box.start === box.end || bytes[box.start] > 1) return 0;
    const long = bytes[box.start] === 1;
    const scaleAt = box.start + (long ? 20 : 12);
    const durationAt = scaleAt + (long ? 8 : 4);
    if (durationAt + 4 > box.end || (long && u32(durationAt - 4))) return 0;
    const duration = u32(durationAt) * 1_000_000 / u32(scaleAt);
    return duration > 0 && duration <= motionPhotoLimits.maxDurationUs ? duration : 0;
  }
  const root = { type: '', start: 0, end: bytes.length };
  const top = boxes(root);
  const movie = child(root, 'moov');
  if (!movie || top[0]?.type !== 'ftyp' || top[0].end - top[0].start < 8 ||
      top.some(b => b.type === 'moof') || !top.some(b => b.type === 'mdat' && b.end > b.start) ||
      !durationUs(child(movie, 'mvhd'))) return false;
  let video = false;
  let audio = false;
  for (const track of boxes(movie).filter(b => b.type === 'trak')) {
    const media = child(track, 'mdia');
    const handler = child(media, 'hdlr');
    const duration = durationUs(child(media, 'mdhd'));
    const description = child(child(child(media, 'minf'), 'stbl'), 'stsd');
    if (!duration || !handler || handler.end - handler.start < 12 ||
        !description || description.end - description.start < 8 || u32(description.start + 4) !== 1) return false;
    const [entry, extra] = boxes(description, 8);
    if (!entry || extra) return false;
    const kind = name(handler.start + 8);
    if (!video && kind === 'vide' && (entry.type === 'avc1' || entry.type === 'avc3')) {
      if (timestampUs > duration || entry.end - entry.start < 78) return false;
      const width = view.getUint16(entry.start + 24);
      const height = view.getUint16(entry.start + 26);
      if (!width || !height || Math.max(width, height) > motionPhotoLimits.maxEdge) return false;
      video = true;
    } else if (!audio && kind === 'soun' && entry.type === 'mp4a') {
      audio = true;
    } else return false;
  }
  return video;
}

// SOI + APP1 + two length bytes, then the Adobe XMP namespace (byte 6).
// Ordinary stills, including EXIF JPEGs, don't need a decode or a full scan.
function hasXmp(jpeg: string) {
  // Byte 4 shares a base64 character with the marker. Check only the marker
  // bits here so even a damaged APP1 length is caught in the copy path.
  return jpeg.startsWith('/9j/4') && 'QRSTUVWXYZabcdef'.includes(jpeg[5]) &&
    jpeg.startsWith('aHR0cDovL25zLmFkb2JlLmNvbS94YXAvMS4wLwA', 8);
}

// A forged offset could put another still, XMP directory or clip between the
// first EOI and the declared MP4. Skip JPEG segments by length and accept
// exactly one scan stream ending at the declared boundary.
function validPrimary(data: Uint8Array, start: number, end: number) {
  let scanned = false;
  for (let i = start; i < end;) {
    if (data[i++] !== 0xff) return false;
    while (i < end && data[i] === 0xff) i++;
    const tag = data[i++];
    if (tag === 0xd9) return scanned && i === end;
    if (tag === 0xd8 || tag === 0xe1 || i + 2 > end) return false;
    const length = data[i] * 256 + data[i + 1];
    if (length < 2 || length > end - i) return false;
    i += length;
    if (tag === 0xda) {
      scanned = true;
      do {
        i = data.indexOf(0xff, i);
        if (i < 0 || i + 1 >= end) return false;
        const next = data[i + 1];
        if (next !== 0 && (next < 0xd0 || next > 0xd7)) break;
        i += 2;
      } while (i < end);
    }
  }
  return false;
}

function parse(jpeg: string) {
  if (!hasXmp(jpeg) || jpeg.length > Math.ceil(motionPhotoLimits.maxBytes / 3) * 4 ||
      jpeg.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) return;
  const data = toByteArray(jpeg);
  const end = 4 + data[4] * 256 + data[5];
  const start = 6 + 'http://ns.adobe.com/xap/1.0/\0'.length;
  if (data.length > motionPhotoLimits.maxBytes || end <= start || end > start + 4096 || end >= data.length) return;
  const fields = directory(String.fromCharCode(...data.subarray(start, end)));
  if (!fields) return;
  const offset = data.length - fields.length;
  if (!validPrimary(data, end, offset) ||
      !validMovie(data.subarray(offset), fields.timestampUs)) return;
  return { data, end, info: { offset, ...fields } };
}

export function motionPhotoInfo(jpegBase64: string): MotionPhotoInfo | undefined {
  return parse(jpegBase64)?.info;
}

function still({ data, end, info }: NonNullable<ReturnType<typeof parse>>) {
  // Reuse the last two discarded APP1 bytes to restore the JPEG SOI.
  data[end - 2] = 0xff;
  data[end - 1] = 0xd8;
  return fromByteArray(data.subarray(end - 2, info.offset));
}

export function motionPhotoParts(jpegBase64: string) {
  const photo = parse(jpegBase64);
  if (photo) return { info: photo.info, still: still(photo), video: fromByteArray(photo.data.subarray(photo.info.offset)) };
}

export function motionVideoBase64(jpegBase64: string, expectedMotionSize?: number): string | undefined {
  const photo = parse(jpegBase64);
  if (photo && (expectedMotionSize === undefined || expectedMotionSize === photo.info.length)) {
    return fromByteArray(photo.data.subarray(photo.info.offset));
  }
}

export function stillPhotoBase64(jpegBase64: string, expectedMotionSize?: number): string {
  const photo = parse(jpegBase64);
  if (expectedMotionSize !== undefined && expectedMotionSize !== photo?.info.length) {
    throw new Error('This Live Photo is incomplete.');
  }
  if (!hasXmp(jpegBase64)) return jpegBase64;
  if (!photo) {
    const prefix = toByteArray(jpegBase64.slice(0, Math.min(5520, jpegBase64.length - jpegBase64.length % 4)));
    if (/MotionPhoto|MicroVideo/.test(String.fromCharCode(...prefix))) throw new Error('Invalid Motion Photo.');
    return jpegBase64;
  }
  return still(photo);
}
