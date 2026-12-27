import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';

const movie = readFileSync(new URL('../../node/tests/fixtures/hdr.mp4', import.meta.url));
const metadata = { kind: 'video', width: 160, height: 96, size: movie.length, hdrSize: 1764 };
const actions = {};
export const requireNativeModule = () => actions;
export const FileMode = { ReadOnly: 'r', WriteOnly: 'w' };
export const Paths = { cache: 'cache', availableDiskSpace: 2 ** 30 };
export class Directory {
  constructor(...names) { this.uri = names.join('/'); }
}
const files = new Map();
export class File {
  constructor(uri) { this.uri = uri; }
  get size() { return files.get(this.uri).length; }
  get parentDirectory() { return new Directory('cache', 'transcript-clips'); }
  create() { files.set(this.uri, Buffer.alloc(0)); }
  open() {
    const key = this.uri;
    return {
      offset: 0,
      async readBytes(n) {
        const bytes = files.get(key).subarray(this.offset, this.offset + n);
        this.offset += bytes.length;
        return bytes;
      },
      async writeBytes(bytes) { files.set(key, Buffer.concat([files.get(key), bytes])); },
      close() {},
    };
  }
}
export const temporaryClip = () => new File('alternate');
export const removeClip = file => files.delete(file?.uri);

let hdrPlaybackClip;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (['expo', 'expo-file-system', './receivedVideoFile'].includes(name)) return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  try { ({ hdrPlaybackClip } = await import('../hdrPlayback.ts')); }
  finally { hooks.deregister(); }
});

test('the selected HDR viewer gets only the alternate movie, leaving the base available for retry', async () => {
  files.set('base', movie);
  actions.canPlayHdrVideo = async () => true;
  const clip = await hdrPlaybackClip('base', metadata, () => true);
  assert.deepEqual(files.get(clip.uri), movie.subarray(-metadata.hdrSize));
  assert.deepEqual(files.get('base'), movie);
  removeClip(clip);
});

test('legacy binaries, SDR displays, bad metadata and interrupted staging leave no HDR file', async () => {
  files.set('base', movie);
  for (const check of [undefined, async () => false, async () => { throw Error(); }]) {
    actions.canPlayHdrVideo = check;
    assert.equal(await hdrPlaybackClip('base', metadata, () => true), undefined);
  }
  actions.canPlayHdrVideo = async () => true;
  assert.equal(await hdrPlaybackClip('base', { ...metadata, hdrSize: 1765 }, () => true), undefined);
  assert.equal(await hdrPlaybackClip('base', metadata, () => !files.has('alternate')), undefined);
  const bad = Buffer.from(movie);
  bad[bad.length - metadata.hdrSize + 4] = 0;
  files.set('base', bad);
  assert.equal(await hdrPlaybackClip('base', metadata, () => true), undefined);
  assert.equal(files.has('alternate'), false);
});
