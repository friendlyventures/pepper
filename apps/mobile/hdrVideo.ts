import { fromByteArray, toByteArray } from 'base64-js';

// The last top-level box is uuid 7b49453e-797b-4704-8918-4562ac3e31f0.
// Its payload alone is a complete HDR movie. The preceding boxes are SDR.
const signature = [0x75, 0x75, 0x69, 0x64, 0x7b, 0x49, 0x45, 0x3e, 0x79, 0x7b,
  0x47, 0x04, 0x89, 0x18, 0x45, 0x62, 0xac, 0x3e, 0x31, 0xf0];
export const hdrHeaderSize = 24;

export function validHdrHeader(header: Uint8Array, expectedHdrSize: number): boolean {
  return header.byteLength === hdrHeaderSize && Number.isSafeInteger(expectedHdrSize) && expectedHdrSize > 0 &&
    expectedHdrSize + hdrHeaderSize < 64 * 1024 * 1024 &&
    new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(0) === expectedHdrSize + hdrHeaderSize &&
    signature.every((value, i) => header[i + 4] === value);
}

// Ensure that the signed split is a top-level box boundary and neither
// rendition contains another extension. The node checks tracks and colors.
function standalone(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let movie = false;
  let samples = false;
  let boxes = 0;
  for (let i = 0; i < data.length;) {
    if (++boxes > 128 || data.length - i < 8) return false;
    let size = view.getUint32(i);
    const type = String.fromCharCode(...data.subarray(i + 4, i + 8));
    const header = size === 1 ? 16 : 8;
    if (size === 1) {
      if (data.length - i < 16 || view.getUint32(i + 8)) return false;
      size = view.getUint32(i + 12);
    }
    if (size < header || size > data.length - i || type === 'uuid') return false;
    if (i === 0 ? type !== 'ftyp' || size < header + 8 : type === 'ftyp') return false;
    if (type === 'moov') {
      if (movie || size <= header) return false;
      movie = true;
    }
    if (type === 'mdat' && size > header) samples = true;
    i += size;
  }
  return movie && samples;
}

// Inline exports only. Delay encoding until the caller selects a rendition
// so copying the SDR movie does not also allocate a base64 HDR movie.
export function hdrVideoParts(videoBase64: string, expectedHdrSize: number) {
  const limit = 4 * 1024 * 1024;
  if (videoBase64.length > Math.ceil(limit / 3) * 4 || videoBase64.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(videoBase64)) return;
  const data = toByteArray(videoBase64);
  const offset = data.length - expectedHdrSize;
  const end = offset - hdrHeaderSize;
  if (data.length > limit || end <= 0 || !validHdrHeader(data.subarray(end, offset), expectedHdrSize)) return;
  const sdr = data.subarray(0, end);
  const hdr = data.subarray(offset);
  if (!standalone(sdr) || !standalone(hdr)) return;
  return {
    get sdr() { return fromByteArray(sdr); },
    get hdr() { return fromByteArray(hdr); },
  };
}
