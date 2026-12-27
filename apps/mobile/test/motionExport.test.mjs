import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { clip, motionPhotoFixture, still } from './motionPhotoFixture.mjs';

const native = [];
export function requireNativeModule(name) {
  assert.equal(name, 'PepperActions');
  return {
    copyMedia(bytes, kind) { native.push([kind, bytes]); },
    savePhoto(bytes) { native.push(['save', bytes]); return 'saved'; },
  };
}

export const Paths = { cache: 'cache' };
export const FileMode = { WriteOnly: 'w' };
export class Directory { create() {} }
export class File {
  parts = [];
  get size() { return this.parts.reduce((n, part) => n + part.length, 0); }
  create() {}
  open() { return { writeBytes: async bytes => { this.parts.push(bytes); }, close() {} }; }
  delete() { this.parts = []; }
}

let copyMedia, savePhoto, exportSelection, downloadVideoCopy;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo' || name === 'expo-file-system') return { url: import.meta.url, shortCircuit: true };
      if (name === 'expo-crypto') return next('node:crypto', context);
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  try {
    ({ copyMedia, savePhoto } = await import('../savePhoto.ts'));
    ({ exportSelection } = await import('../selectionExport.ts'));
    ({ downloadVideoCopy } = await import('../receivedVideoFile.ts'));
  } finally {
    hooks.deregister();
  }
});

const { jpeg, ...image } = motionPhotoFixture();
const url = 'data:image/jpeg;base64,' + jpeg;
const bare = still.toString('base64');

test('clipboard and save receive the still with neither motion metadata nor movie bytes', async () => {
  await copyMedia(url, image);
  await savePhoto(url, image.motionSize);
  await copyMedia(url); // Legacy caller with only the bytes.
  await assert.rejects(savePhoto(url, image.motionSize + 1));
  await assert.rejects(copyMedia('data:image/jpeg;base64,' + bare, image));
  assert.deepEqual(native, [['photo', bare], ['save', bare], ['photo', bare]]);
});

test('external video copies and shares preserve the SDR movie and exclude the paired HDR movie', async () => {
  const paired = readFileSync(new URL('../../node/tests/fixtures/hdr.mp4', import.meta.url));
  const primary = paired.subarray(0, 3383);
  const video = { width: 160, height: 96, kind: 'video', hdrSize: 1764 };
  const data = 'data:video/mp4;base64,' + paired.toString('base64');
  await copyMedia(data, video);
  assert.deepEqual(native.at(-1), ['video', primary.toString('base64')]);
  await assert.rejects(copyMedia(data, { ...video, hdrSize: video.hdrSize + 1 }));

  // Place the extension header across a 1 MiB read boundary on each side
  // of the 4 MiB native staging threshold. Only the final SDR chunk shrinks.
  const chunk = 1024 ** 2;
  for (const end of [primary.length, 4 * chunk - 7, 5 * chunk - 7]) {
    const free = Buffer.alloc(end - primary.length);
    if (free.length) {
      free.writeUInt32BE(free.length);
      free.write('free', 4);
    }
    const expected = Buffer.concat([primary, free]);
    const bytes = Buffer.concat([expected, paired.subarray(primary.length)]);
    const messages = [{ id: '1', sender: 'pat', recipient: 'me', body: '', status: 'received', createdAt: 1,
      image: { ...video, size: bytes.length } }];
    const chat = { account: { id: 'me' }, messages, connection: 'online', loadImage: async () => data,
      async saveLargeFile(_, sink) {
        for (let pos = 0; pos < bytes.length; pos += chunk) {
          await sink.write(pos, bytes.subarray(pos, pos + chunk).toString('base64'));
        }
      } };
    const chunks = [];
    await exportSelection(chat, messages, () => true, async part => {
      assert.equal(part.mime, 'video/mp4');
      assert.equal(part.offset, end > 4 * chunk ? chunks.length * chunk : undefined);
      assert.equal(part.size, end > 4 * chunk ? end : undefined);
      chunks.push(Buffer.from(part.base64, 'base64'));
    });
    assert.ok(Buffer.concat(chunks).equals(expected));
    if (free.length) {
      const copy = await downloadVideoCopy(messages[0], chat.saveLargeFile, () => true);
      if (end > 4 * chunk) assert.ok(Buffer.concat(copy.file.parts).equals(expected));
      else assert.ok(copy.uri === 'data:video/mp4;base64,' + expected.toString('base64'));
      bytes[end + 5] ^= 1;
      await assert.rejects(exportSelection(chat, messages, () => true, async () => {}), /Invalid video/);
      await assert.rejects(downloadVideoCopy(messages[0], chat.saveLargeFile, () => true), /Invalid video/);
    }
  }
});

test('selection sharing strips motion before staging inline and multi-chunk photos', async () => {
  const source = Buffer.from(jpeg, 'base64');
  const endOfXMP = 4 + source.readUInt16BE(4);
  // Large, well-formed comment segments leave the actual JPEG intact.
  const comment = Buffer.alloc(65536, 65);
  comment.set([0xff, 0xfe, 0xff, 0xfe]);
  const padding = Buffer.concat(Array(64).fill(comment));
  for (const extra of [Buffer.alloc(0), padding]) {
    const bytes = Buffer.concat([source.subarray(0, endOfXMP), extra, source.subarray(endOfXMP)]);
    const expected = Buffer.concat([still.subarray(0, 2), extra, still.subarray(2)]);
    assert.ok(bytes.subarray(-clip.length).equals(clip));
    const messages = [{ id: '1', sender: 'pat', recipient: 'me', status: 'received', body: 'Caption',
      image: { ...image, size: bytes.length }, createdAt: 1 }];
    const chat = { account: { id: 'me' }, messages, connection: 'online', saveLargeFile: assert.fail,
      loadImage: async () => 'data:image/jpeg;base64,' + bytes.toString('base64') };
    const chunks = [];
    const text = await exportSelection(chat, messages, () => true, async part => {
      assert.equal(part.mime, 'image/jpeg');
      if (extra.length) {
        assert.equal(part.offset, chunks.length * 1024 ** 2);
        assert.equal(part.size, expected.length);
      }
      chunks.push(Buffer.from(part.base64, 'base64'));
    });
    assert.equal(text, 'Caption');
    assert.ok(Buffer.concat(chunks).equals(expected));
  }
});
