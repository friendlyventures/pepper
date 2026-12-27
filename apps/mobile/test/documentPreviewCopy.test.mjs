import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

export const PermissionsAndroid = {}, Platform = {};
export const requireNativeModule = () => ({});

test('a missing reader can export the original offline or discard an interrupted copy', async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo' || name === 'react-native') return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { savePreviewCopy } = await import('../attachmentIO.ts');
  const { registerLargeFiles } = await import('../largeFiles.ts');
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 7, 71);
  bytes.write('the end', bytes.length - 7);
  const info = { kind: 'file', name: 'Guide.epub', size: bytes.length };
  const data = bytes.toString('base64');
  const outputs = [];
  let written = 0;
  registerLargeFiles({
    async begin() { return '00000000-0000-4000-8000-000000000001'; },
    async write(_, offset, value) {
      const chunk = Buffer.from(value, 'base64');
      assert.equal(offset, written);
      written += chunk.length;
      assert.deepEqual(chunk, bytes.subarray(offset, written));
    },
    async finish() { outputs.push(written); },
    async abort() { outputs.push('discarded'); },
  });
  await savePreviewCopy(info, data, () => true);
  written = 0;
  await assert.rejects(savePreviewCopy(info, data, () => written === 0), /cancelled/);
  assert.deepEqual(outputs, [bytes.length, 'discarded']);
});
