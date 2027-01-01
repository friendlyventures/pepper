import { fromByteArray, toByteArray } from 'base64-js';

const bigEndian = (n: number) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];

function chunk(tag: string, bytes: number[]) {
  const body = [...Array.from(tag, ch => ch.charCodeAt(0)), ...bytes];
  let crc = -1;
  for (const byte of body) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return [...bigEndian(bytes.length), ...body, ...bigEndian(~crc)];
}

// The validated mask supplies only four coverage levels. Construct a fixed 120px
// indexed PNG locally so even native views without template tint use the theme.
export function tileMaskUri(mask: string, tint: string) {
  const runs = toByteArray(mask);
  const rgb = /^#[0-9a-f]{6}$/i.test(tint) ? parseInt(tint.slice(1), 16) : 0;
  const color = bigEndian(rgb).slice(1);
  // Each scanline starts with a zero filter byte, followed by 30 bytes
  // of palette indices. A coverage run can cross one scanline boundary.
  const rows = new Uint8Array(120 * 31);
  let pixel = 0;
  for (const run of runs) {
    const end = pixel + (run & 63) + 1;
    const level = run >> 6;
    for (; pixel < end; pixel++) {
      const offset = 1 + Math.floor(pixel / 120) + (pixel >> 2);
      rows[offset] |= level << (6 - (pixel % 4) * 2);
    }
  }

  // A single uncompressed zlib block and its Adler-32 trailer.
  let a = 1, b = 0;
  for (const byte of rows) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const n = rows.length;
  const data = [0x78, 1, 1, n & 255, n >> 8, ~n & 255, ~n >> 8 & 255, ...rows, ...bigEndian(b << 16 | a)];
  return 'data:image/png;base64,' + fromByteArray(Uint8Array.from([
    137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', [...bigEndian(120), ...bigEndian(120), 2, 3, 0, 0, 0]),
    ...chunk('PLTE', [...color, ...color, ...color, ...color]),
    ...chunk('tRNS', [0, 85, 170, 255]),
    ...chunk('IDAT', data),
    ...chunk('IEND', []),
  ]));
}
