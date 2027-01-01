import { toByteArray } from 'base64-js';

export const columns = 48;

// Pepper voice attachments use a 44-byte header and 16-bit little-endian mono
// PCM. Read a distributed sample of each column without expanding a 4 MiB file
// on the JS thread. Do not fetch anything for the sake of drawing the waveform.
export function memoPeaks(wav: string) {
  const bytes = Math.floor(wav.length / 4) * 3 - (wav.endsWith('==') ? 2 : wav.endsWith('=') ? 1 : 0);
  const samples = Math.floor((bytes - 44) / 2);
  if (samples < 1 || samples > 120 * 16000) return [];
  const peaks = Array.from({ length: columns }, (_, index) => {
    const start = Math.floor(samples * index / columns);
    const end = Math.floor(samples * (index + 1) / columns);
    const width = Math.max(1, Math.floor((end - start) / 8));
    let sum = 0;
    let sampled = 0;
    for (let i = start; i < end; i += width) {
      const offset = 44 + 2 * i;
      const count = Math.min(128, width, end - i);
      const data = toByteArray(wav.slice(Math.floor(offset / 3) * 4, Math.ceil((offset + count * 2) / 3) * 4));
      for (let p = offset % 3; p < offset % 3 + 2 * count; p += 2) {
        const sample = (data[p] << 16 | data[p + 1] << 24) >> 16;
        sum += Math.abs(sample);
        sampled++;
      }
    }
    return sampled ? sum / sampled : 0;
  });
  // Mean magnitude distinguishes phrases even when each contains a loud
  // transient. Keep the noise floor of an otherwise silent memo quiet.
  const max = Math.max(128, ...peaks);
  return peaks.map(peak => Math.sqrt(peak / max));
}
