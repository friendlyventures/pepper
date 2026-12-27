const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { registerHooks } = require('node:module');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'base64-js') return next(specifier, { ...context, parentURL: pathToFileURL(__filename).href });
    return next(specifier.endsWith('/mobile/hdrVideo') ? specifier + '.ts' : specifier, context);
  },
});
const { videoRenditions, canPlayHdr } = require('../src/videoRenditions.ts');
const bytes = readFileSync(path.join(__dirname, '../../../node/tests/fixtures/hdr.mp4'));
const info = { kind: 'video', size: bytes.length, hdrSize: 1764 };

test('HDR exports are exactly the playable AVC base, with no second movie or extension', async () => {
  const file = new Blob([bytes]);
  const { sdr, hdr } = await videoRenditions(file, info);
  assert.deepEqual(Buffer.from(await sdr.bytes()), bytes.subarray(0, 3383));
  assert.deepEqual(Buffer.from(await hdr.bytes()), bytes.subarray(3407));
  await assert.rejects(videoRenditions(file, { ...info, hdrSize: info.hdrSize - 1 }));
  const corrupt = Buffer.from(bytes);
  corrupt[3392] ^= 1;
  await assert.rejects(videoRenditions(new Blob([corrupt]), info));
});

test('HDR requires a suitable display and smooth decoding of the actual HLG movie', async t => {
  const { hdr } = await videoRenditions(new Blob([bytes]), info);
  const display = { matches: false };
  globalThis.window = globalThis;
  globalThis.matchMedia = () => display;
  const decodingInfo = t.mock.fn(async () => ({ supported: true, smooth: true }));
  navigator.mediaCapabilities = { decodingInfo };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.matchMedia;
    delete navigator.mediaCapabilities;
  });
  assert.equal(await canPlayHdr(hdr), false);
  assert.equal(decodingInfo.mock.callCount(), 0);
  display.matches = true;
  assert.equal(await canPlayHdr(hdr), true);
  const { video } = decodingInfo.mock.calls[0].arguments[0];
  assert.match(video.contentType, /hvc1\.2\./);
  assert.deepEqual([video.width, video.height, video.transferFunction, video.colorGamut], [160, 96, 'hlg', 'rec2020']);
  decodingInfo.mock.mockImplementation(async () => ({ supported: true, smooth: false }));
  assert.equal(await canPlayHdr(hdr), false);
  decodingInfo.mock.mockImplementation(async () => { throw Error('Decoder unavailable'); });
  assert.equal(await canPlayHdr(hdr), false);
});
