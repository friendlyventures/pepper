import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { clip } from './motionPhotoFixture.mjs';

const resolver = registerHooks({
  resolve(name, context, next) {
    return next(name === './mp4' ? './mp4.ts' : name, context);
  },
});
const { buildVideoPreview, inlineVideoDuration } = await import('../videoPreview.ts');
resolver.deregister();

const chunk = 1024 ** 2;
const ftyp = clip.subarray(0, clip.readUInt32BE(0));
const movie = clip.subarray(ftyp.length, ftyp.length + clip.readUInt32BE(ftyp.length));
const sample = clip.indexOf('mdat') + 4;
const frame = clip.subarray(sample, sample + movie.readUInt32BE(movie.indexOf('stsz') + 16));

function unpack(uri) {
  assert.match(uri, /^data:video\/mp4;base64,/);
  const preview = Buffer.from(uri.split(',')[1], 'base64');
  const mdat = preview.indexOf('mdat');
  assert.deepEqual(preview.subarray(mdat + 4, mdat - 4 + preview.readUInt32BE(mdat - 4)), frame);
  assert.equal(preview.readUInt32BE(preview.indexOf('stsz') + 12), 1);
  assert.equal(preview.includes('soun'), false);
  return preview;
}

test('fast start extracts just the first AVC sample and ignores a trailing HDR rendition', async () => {
  const page = Buffer.concat([clip, Buffer.from('not part of the primary')]).toString('base64');
  unpack(await buildVideoPreview(clip.length, async offset => {
    assert.equal(offset, 0);
    return page;
  }));
});

test('a 4 GiB video with trailing metadata needs only the first and last chunk', async () => {
  const size = 4096 * chunk;
  const head = Buffer.alloc(chunk);
  ftyp.copy(head);
  head.writeUInt32BE(size - movie.length - ftyp.length, ftyp.length);
  head.write('mdat', ftyp.length + 4);
  frame.copy(head, ftyp.length + 8);
  const tail = Buffer.alloc(chunk);
  movie.copy(tail, chunk - movie.length);
  tail.writeUInt32BE(ftyp.length + 8, tail.indexOf('stco') + 12);

  const offsets = [];
  let duration;
  const uri = await buildVideoPreview(size, async offset => {
    offsets.push(offset);
    return (offset === 0 ? head : tail).toString('base64');
  }, seconds => { duration = seconds; });
  assert.equal(duration, 0.5);
  assert.deepEqual(offsets, [0, size - chunk]);
  unpack(uri);
});

test('invalid sample ranges and arbitrary long chains of free boxes fail within the read budget', async () => {
  const bad = Buffer.from(clip);
  bad.writeUInt32BE(0, bad.indexOf('stco') + 12);
  await assert.rejects(buildVideoPreview(bad.length, async () => bad.toString('base64')));
  const free = Buffer.alloc(chunk);
  free.writeUInt32BE(chunk);
  free.write('free', 4);
  let reads = 0;
  await assert.rejects(buildVideoPreview(100 * chunk, async () => {
    ++reads;
    return free.toString('base64');
  }));
  assert.ok(reads <= 4);
});

test('inline movie duration uses the original clock, including 64-bit headers, and omits unknown values', async () => {
  const source = Buffer.from(clip);
  const header = source.indexOf('mvhd') + 4;
  const duration = () => inlineVideoDuration('data:video/mp4;base64,' + source.toString('base64'));
  assert.equal(await duration(), 0.5);
  source.writeUInt32BE(0xffffffff, header + 16);
  assert.equal(await duration(), undefined);
  source[header] = 1;
  source.writeUInt32BE(2_000_000, header + 20);
  source.writeBigUInt64BE(7_322_000_000n, header + 24);
  assert.equal(await duration(), 3661);
  source.writeUInt32BE(0, header + 20);
  assert.equal(await duration(), undefined);
});

test('an inline movie with a trailer past a transport chunk skips the sample payload', async () => {
  const spacer = Buffer.alloc(chunk - ftyp.length);
  spacer.writeUInt32BE(spacer.length);
  spacer.write('free', 4);
  const data = Buffer.concat([ftyp, spacer, movie]);
  assert.equal(await inlineVideoDuration('data:video/mp4;base64,' + data.toString('base64')), 0.5);
});
