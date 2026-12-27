import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { hdrHeaderSize, hdrVideoParts, validHdrHeader } from '../hdrVideo.ts';
import { outgoingMediaInfo } from '../model.ts';

const paired = readFileSync(new URL('../../node/tests/fixtures/hdr.mp4', import.meta.url));
const baseSize = 3383;
const hdrSize = 1764;
const video = paired.toString('base64');

test('validate the HDR extension against signed sizes before opening either rendition', () => {
  const offset = baseSize + hdrHeaderSize;
  const header = paired.subarray(baseSize, offset);
  assert.equal(validHdrHeader(header, hdrSize), true);
  assert.equal(validHdrHeader(header, hdrSize - 1), false);
  assert.equal(validHdrHeader(header.subarray(1), hdrSize), false);
  const unknown = Buffer.from(header);
  unknown[8] ^= 1;
  assert.equal(validHdrHeader(unknown, hdrSize), false);
  const metadata = { kind: 'video', width: 160, height: 96, hdrSize, size: paired.length };
  assert.deepEqual(outgoingMediaInfo({ ...metadata, jpeg: video }, true), metadata);
  assert.throws(() => outgoingMediaInfo({ ...metadata, jpeg: video }, false));
});

test('export just the selected rendition and reject a forged split or a second extension', () => {
  const parts = hdrVideoParts(video, hdrSize);
  assert.equal(parts.sdr, paired.subarray(0, baseSize).toString('base64'));
  assert.equal(parts.hdr, paired.subarray(baseSize + hdrHeaderSize).toString('base64'));
  assert.equal(hdrVideoParts(video, hdrSize - 1), undefined);
  const buried = Buffer.from(paired);
  const mdat = buried.indexOf('mdat') - 4;
  buried.writeUInt32BE(buried.length - mdat, mdat);
  const badHdr = Buffer.from(paired);
  badHdr.write('free', baseSize + hdrHeaderSize + 4);
  for (const invalid of [buried, badHdr, paired.subarray(0, -1), Buffer.concat([paired, paired.subarray(baseSize)])]) {
    assert.equal(hdrVideoParts(invalid.toString('base64'), hdrSize), undefined);
  }
});
