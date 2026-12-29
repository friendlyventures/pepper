import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { before, beforeEach, test } from 'node:test';

import { bindVideoReplay, evictVideo } from '../videoReplay.ts';

// Stand in only for Expo's private filesystem. The download and chunk checks,
// file promotion and authorization callbacks run as they would in the app.
const disk = new Map();
export { randomUUID };
export const FileMode = { WriteOnly: 'w' };
export const Paths = { cache: 'cache', availableDiskSpace: 8 * 1024 ** 3 };
export class Directory {
  constructor(...parts) { this.uri = parts.join('/'); }
  get exists() { return true; }
  create() {}
  list() { return [...disk.keys()].filter(k => k.startsWith(this.uri + '/')).map(k => new File(k)); }
  delete() { this.list().forEach(f => f.delete()); }
}
export class File {
  constructor(root, name) { this.uri = name ? root.uri + '/' + name : root; }
  get size() { return disk.get(this.uri) ?? 0; }
  get name() { return this.uri.split('/').at(-1); }
  create() { disk.set(this.uri, 0); }
  open() { return { writeBytes: bytes => disk.set(this.uri, this.size + bytes.length), close() {} }; }
  moveSync(to) { disk.set(to.uri, this.size); this.delete(); this.uri = to.uri; }
  rename(name) { this.moveSync({ uri: this.uri.replace(this.name, name) }); }
  delete() { disk.delete(this.uri); }
}

let playClip, cachedClip, restarted;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo-file-system' || name === 'expo-crypto') return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  try {
    ({ playClip, cachedClip } = await import('../clipReplay.ts'));
    restarted = await import('../clipReplay.ts?restart');
  } finally { hooks.deregister(); }
});

beforeEach(() => evictVideo());

const chunk = 1024 ** 2;
const movie = { status: 'received', image: { kind: 'video', size: 4 * chunk + 2 } };
const bytes = Buffer.alloc(chunk);
bytes.write('ftyp', 4);
const encoded = bytes.toString('base64');
async function transfer(_, sink) {
  for (let n = 0; n < 4; n++) await sink.write(n * chunk, encoded);
  await sink.write(4 * chunk, 'AAE=');
}
const key = 'a'.repeat(64);
const active = () => true;

test('leaving the chat and reopening after launch reuses a complete movie only for its owner', async () => {
  let requests = 0;
  const load = bindVideoReplay((...args) => { requests++; return transfer(...args); }, () => key);
  (await playClip(movie, load, active)).release();
  (await playClip(movie, load, active)).release();
  assert.equal(cachedClip(movie, bindVideoReplay(transfer, () => 'b'.repeat(64))), undefined);
  const replay = await restarted.playClip(movie, load, active);
  assert.equal(requests, 1);
  assert.equal(replay.file.size, movie.image.size);
  evictVideo(key);
  assert.equal(disk.size, 0);
  replay.release();
  (await restarted.playClip(movie, load, active)).release();
  assert.equal(requests, 2);
  evictVideo();
  assert.equal(disk.size, 0);
});

test('failed, revoked and undecodable movies cannot become persistent cache hits', async () => {
  let current = key;
  const load = bindVideoReplay(async (...args) => {
    await transfer(...args);
    current = undefined;
  }, () => current);
  await assert.rejects(playClip(movie, load, active));
  await assert.rejects(playClip(movie, bindVideoReplay(async () => {}, () => key), active));
  assert.equal(disk.size, 0);
  const authorized = bindVideoReplay(transfer, () => key);
  const broken = await playClip(movie, authorized, active);
  broken.invalidate();
  broken.release();
  assert.equal(cachedClip(movie, authorized), undefined);
  assert.equal(disk.size, 0);
});

test('a poster does not renew the movie or allow its path to change mid-decode', async () => {
  const old = 'cache/video-replay/' + key + '-' + (Date.now() - 86400000) + '.mp4';
  disk.set(old, movie.image.size);
  const load = bindVideoReplay(() => assert.fail('Unexpected second download'), () => key);
  const poster = cachedClip(movie, load);
  poster.release();
  assert.equal(disk.has(old), true);
  const decoding = cachedClip(movie, load);
  (await playClip(movie, load, active)).release();
  assert.equal(disk.has(old), true);
  decoding.release();
  assert.equal(disk.has(old), false);
  assert.equal(disk.size, 1);
  evictVideo();
});
