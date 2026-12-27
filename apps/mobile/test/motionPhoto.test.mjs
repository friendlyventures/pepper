import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { mediaInfo, outgoingMediaInfo } from '../model.ts';
import { motionPhotoInfo, motionPhotoParts, motionVideoBase64, stillPhotoBase64 } from '../motionPhoto.ts';
import { clip, motionPhotoFixture, still } from './motionPhotoFixture.mjs';

test('Live Photo playback and still-only copies use the exact, disjoint source bytes', () => {
  for (const timestampUs of [-1, 0, 123456]) {
    const { jpeg, size, motionSize } = motionPhotoFixture(clip, timestampUs);
    const info = { offset: size - motionSize, length: motionSize, timestampUs };
    assert.deepEqual(motionPhotoInfo(jpeg), info);
    assert.deepEqual(motionPhotoParts(jpeg), { info, still: still.toString('base64'), video: clip.toString('base64') });
    assert.equal(motionVideoBase64(jpeg, motionSize), clip.toString('base64'));
    assert.equal(stillPhotoBase64(jpeg, motionSize), still.toString('base64'));
    assert.equal(motionVideoBase64(jpeg, motionSize - 1), undefined);
    assert.throws(() => stillPhotoBase64(jpeg, motionSize + 1));
  }
  for (const source of [still.toString('base64'), 'iVBORw0KGgo=']) {
    assert.equal(motionPhotoInfo(source), undefined);
    assert.equal(stillPhotoBase64(source), source);
    assert.throws(() => stillPhotoBase64(source, clip.length));
  }
});

test('corrupt motion directories and malformed or out-of-bounds clips are neither played nor copied', () => {
  const { jpeg, size, motionSize } = motionPhotoFixture();
  const corrupt = edit => {
    const data = Buffer.from(jpeg, 'base64');
    edit(data);
    return data.toString('base64');
  };
  for (const input of [
    jpeg.slice(0, -4),
    motionPhotoFixture(clip, 4_000_001).jpeg,
    corrupt(d => d.writeUInt16BE(65535, 4)),
    corrupt(d => d.write('2', d.indexOf('MotionPhotoVersion="') + 'MotionPhotoVersion="'.length)),
    corrupt(d => d.write('0', d.indexOf('Item:Length="') + 'Item:Length="'.length)),
    corrupt(d => d.writeUInt16BE(0xffe1, 4 + d.readUInt16BE(4))), // extra APP1
    corrupt(d => d.writeUInt16BE(0xffd9, size - motionSize - 5)), // hidden bytes after first EOI
    corrupt(d => d.writeUInt16BE(0, size - motionSize - 2)), // missing JPEG EOI
    corrupt(d => d.writeUInt32BE(motionSize + 1, size - motionSize)), // oversized ftyp
    corrupt(d => d.writeUInt32BE(1, d.indexOf('mvhd') + 16)), // movie longer than four seconds
    corrupt(d => d.write('hvc1', d.indexOf('avc1', d.indexOf('stsd')))),
    motionPhotoFixture(Buffer.concat([clip, Buffer.alloc(3)])).jpeg,
  ]) {
    assert.equal(motionPhotoParts(input), undefined);
    assert.equal(motionVideoBase64(input), undefined);
    assert.throws(() => stillPhotoBase64(input));
  }
});

test('motion and HDR metadata are mutually exclusive, bounded, and always require extended media', () => {
  const photo = motionPhotoFixture();
  const { jpeg, ...metadata } = photo;
  assert.deepEqual(outgoingMediaInfo(photo, true), metadata);
  assert.throws(() => outgoingMediaInfo(photo, false));
  const large = { ...photo, jpeg: '', localFileId: 'staged', size: 8 * 1024 ** 2, motionSize: 4 * 1024 ** 2 };
  assert.equal(mediaInfo(large, true).motionSize, large.motionSize);
  for (const bad of [
    { ...large, motionSize: large.motionSize + 1 }, { ...large, size: large.size + 1 },
    { ...photo, size: photo.size - 1 }, { ...photo, motionSize: photo.size },
    { ...photo, motionSize: 1.5 }, { ...photo, motionSize: 0 }, { ...photo, kind: 'video' },
    { ...photo, hdrSize: 100 }, { ...photo, jpeg: still.toString('base64'), size: still.length, motionSize: 10 },
  ]) assert.throws(() => mediaInfo(bad, true));
  const video = { width: 160, height: 96, kind: 'video', localFileId: 'staged', size: 5 * 1024 ** 2, hdrSize: 2000, jpeg: '' };
  assert.deepEqual(outgoingMediaInfo(video, true), { width: 160, height: 96, kind: 'video', size: video.size, hdrSize: 2000 });
  assert.throws(() => outgoingMediaInfo(video, false));
  for (const bad of [{ ...video, kind: 'gif' }, { ...video, kind: undefined }, { ...video, motionSize: 10 },
    { ...video, hdrSize: 0 }, { ...video, hdrSize: 0.5 }, { ...video, hdrSize: video.size - 24 }]) {
    assert.throws(() => mediaInfo(bad, true));
  }
});
