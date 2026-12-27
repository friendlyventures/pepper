// WebCodecs sees audio packets, not the movie editor's playback intent.
// Read only the ISO BMFF box headers needed to honor it. Avoid guessing
// which track to send for alternate-language or otherwise ambiguous edits.
export async function movieAudioEnabled(file: Blob, signal: AbortSignal) {
  const invalid = new Error('Couldn’t verify the audio in this video.');
  let budget = 256;
  async function children(parent: Blob) {
    const boxes = new Map<string, Blob[]>();
    for (let offset = 0; offset < parent.size;) {
      signal.throwIfAborted();
      if (--budget < 0) throw invalid;
      const header = new DataView(await parent.slice(offset, offset + 16).arrayBuffer());
      const type = String.fromCharCode(...new Uint8Array(header.buffer, 4, 4));
      const size = header.getUint32(0);
      const length = size === 1 ? Number(header.getBigUint64(8)) : size || parent.size - offset;
      const start = size === 1 ? 16 : 8;
      if (length < start || length > parent.size - offset) throw invalid;
      const matches = boxes.get(type) ?? [];
      matches.push(parent.slice(offset + start, offset + length));
      boxes.set(type, matches);
      offset += length;
    }
    return boxes;
  }
  function one(boxes: Map<string, Blob[]>, type: string) {
    const all = boxes.get(type);
    if (all?.length !== 1) throw invalid;
    return all[0];
  }
  async function enabled(box: Blob, movie: boolean) {
    const data = new DataView(await box.slice(0, 50).arrayBuffer());
    const version = data.getUint8(0);
    if (version > 1) throw invalid;
    // v1 adds four bytes each to creation time, modification time and duration.
    const volume = data.getInt16((movie ? 24 : 36) + 12 * version);
    // Both enabled and in-movie are required. A preview-only track must
    // stay silent. Never normalize a deliberately quiet track to full gain.
    if (volume <= 0 || (!movie && (data.getUint8(3) & 3) !== 3)) return false;
    if (volume !== 0x100) throw invalid;
    return true;
  }
  const movie = await children(one(await children(file), 'moov'));
  const tracks: Blob[] = [];
  for (const track of movie.get('trak') ?? []) {
    const parts = await children(track);
    const media = await children(one(parts, 'mdia'));
    if (await one(media, 'hdlr').slice(8, 12).text() === 'soun') tracks.push(one(parts, 'tkhd'));
  }
  if (tracks.length !== 1) throw invalid;
  return await enabled(one(movie, 'mvhd'), true) && await enabled(tracks[0], false);
}
