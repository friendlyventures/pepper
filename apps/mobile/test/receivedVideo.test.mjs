import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const resolver = registerHooks({
  resolve(name, context, next) {
    return next(name === './mediaQuality' ? './mediaQuality.ts' : name, context);
  },
});
const { deferredVideo, receiveVideo } = await import('../receivedVideo.ts');
resolver.deregister();

const chunk = 1024 ** 2;
const item = { image: { kind: 'video', size: 4 * chunk + 2 } };
const bytes = Buffer.alloc(chunk);
bytes.write('ftyp', 4);
const encoded = bytes.toString('base64');
const sink = { active: () => true, write: assert.fail };

test('only extended videos use the on-demand player, including the final partial chunk', async () => {
  for (const image of [{ kind: 'video' }, { kind: 'video', size: 4 * chunk }, { size: 6 * chunk }, { kind: 'gif' }]) {
    assert.equal(deferredVideo({ image }), false);
  }
  const offsets = [];
  await receiveVideo(item, async (message, target) => {
    assert.equal(message, item);
    for (let n = 0; n < 4; n++) await target.write(n * chunk, encoded);
    await target.write(4 * chunk, 'AAE=');
  }, { ...sink, write: async offset => { offsets.push(offset); } });
  assert.deepEqual(offsets, [0, chunk, 2 * chunk, 3 * chunk, 4 * chunk]);
});

test('a 4 GiB video reaches the final chunk without truncating offsets', async () => {
  const size = 4096 * chunk;
  let written = 0;
  await receiveVideo({ image: { kind: 'video', size } }, async (_, target) => {
    for (let offset = 0; offset < size; offset += chunk) await target.write(offset, encoded);
  }, { ...sink, async write(offset) { assert.equal(offset, written); written += chunk; } });
  assert.equal(written, size);
});

test('cancelled, oversized, incomplete or non-MP4 downloads never reach playback', async () => {
  await assert.rejects(receiveVideo({ image: { kind: 'video', size: 4096 * chunk + 1 } }, assert.fail, sink), /unavailable/);
  await assert.rejects(receiveVideo({ image: { kind: 'video', hdrSize: 300, size: 64 * chunk + 1 } }, assert.fail, sink), /unavailable/);
  await assert.rejects(receiveVideo(item, async () => {}, sink), /Incomplete/);
  await assert.rejects(receiveVideo(item, (_, target) => target.write(1, encoded), sink), /chunk/);
  await assert.rejects(receiveVideo(item, (_, target) => target.write(0, Buffer.alloc(chunk).toString('base64')), sink), /Invalid video/);
  let active = true;
  await assert.rejects(receiveVideo(item, (_, target) => {
    active = false;
    return target.write(0, encoded);
  }, { ...sink, active: () => active }), /chunk/);
});
