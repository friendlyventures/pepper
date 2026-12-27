import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('./') ? name + '.ts' : name, context);
  },
});
const { readPreviewFile } = await import('../filePreview.ts');
hooks.deregister();
const MiB = 1024 * 1024;
const file = (name, size) => ({ attachment: { kind: 'file', name, size } });

test('a large preview combines independently padded chunks and never opens a save dialog', async () => {
  const payload = Buffer.alloc(4 * MiB + 7, 0xab);
  payload.write('chapter', 4 * MiB);
  const message = file('Low tide.EPUB', payload.length);
  let open = true;
  const chat = {
    async saveLargeFile(post, sink) {
      assert.equal(post, message);
      for (let offset = 0; offset < payload.length; offset += MiB) {
        await sink.write(offset, payload.subarray(offset, offset + MiB).toString('base64'));
      }
    },
  };
  const encoded = await readPreviewFile(chat, message, () => open);
  assert(Buffer.from(encoded, 'base64').equals(payload));
  const dismiss = async (post, sink) => {
    await sink.write(0, payload.subarray(0, MiB).toString('base64'));
    open = false;
    await sink.write(MiB, payload.subarray(MiB, 2 * MiB).toString('base64'));
  };
  await assert.rejects(readPreviewFile({ saveLargeFile: dismiss }, message, () => open), /unavailable/);
});

test('archive, untrusted name, and oversized preview never request bytes', async () => {
  let reads = 0;
  const count = async () => { reads++; };
  for (const post of [file('Walk.zip', 6), file('../walk.pdf', 7), file('Notes.md', MiB + 1),
    file('Map.pdf', 16 * MiB + 1), file('Map.pdf.exe', 7)]) {
    await assert.rejects(readPreviewFile({ loadAttachment: count, saveLargeFile: count }, post, () => true));
  }
  assert.equal(reads, 0);
});
