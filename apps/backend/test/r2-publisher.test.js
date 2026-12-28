import assert from 'node:assert/strict';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createR2Publisher, publishAssetsThenPointers, putVerified } from '../src/r2Publisher.js';

function fakeR2({ corrupt = false } = {}) {
  const stored = new Map();
  const calls = [];
  return {
    calls,
    async send(command) {
      const { Bucket, Key } = command.input;
      assert.equal(Bucket, 'pepper-ota');
      if (command instanceof PutObjectCommand) {
        calls.push('put ' + Key);
        stored.set(Key, { bytes: Buffer.from(command.input.Body), type: command.input.ContentType });
        return {};
      }
      assert.ok(command instanceof GetObjectCommand);
      calls.push('get ' + Key);
      const { bytes, type } = stored.get(Key);
      return { ContentType: type,
        Body: { transformToByteArray: async () => corrupt && Key === 'asset' ? Buffer.from('wrong') : bytes } };
    },
  };
}

test('assets are read back before publishing a runtime pointer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pepper-r2-test-'));
  try {
    const asset = join(dir, 'asset');
    const pointer = join(dir, 'pointer');
    writeFileSync(asset, 'javascript bundle');
    writeFileSync(pointer, '{"manifest":"signed"}');
    const store = fakeR2();
    await publishAssetsThenPointers(new Map([['asset', { file: asset, contentType: 'application/javascript' }]]),
      [{ pointer: 'pepper-ios-1.0.0.json', file: pointer }],
      (key, bytes, type) => putVerified(store, key, bytes, type));
    assert.deepEqual(store.calls, [
      'put asset', 'get asset', 'put pepper-ios-1.0.0.json', 'get pepper-ios-1.0.0.json',
    ]);
    const broken = fakeR2({ corrupt: true });
    await assert.rejects(publishAssetsThenPointers(
      new Map([['asset', { file: asset, contentType: 'application/javascript' }]]),
      [{ pointer: 'pepper-ios-1.0.0.json', file: pointer }],
      (key, bytes, type) => putVerified(broken, key, bytes, type)), /readback mismatch/);
    assert.deepEqual(broken.calls, ['put asset', 'get asset']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('publisher fixes the account endpoint and rejects missing credentials', () => {
  assert.throws(() => createR2Publisher({ PEPPER_R2_ACCOUNT_ID: 'malformed',
    PEPPER_R2_ACCESS_KEY_ID: 'a', PEPPER_R2_SECRET_ACCESS_KEY: 'b' }), /Missing bucket-scoped/);
});
