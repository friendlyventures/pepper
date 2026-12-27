import assert from 'node:assert/strict';
import test from 'node:test';
import { macDownloads } from '../src/macDownloads.js';
import worker from '../src/index.js';

const manifest = '{ "id":"new", "runtimeVersion":"pepper-ios-1.0.0" }';
const android = '{ "id":"new-android", "runtimeVersion":"pepper-android-1.0.0" }';
const releases = new Map([
  ['pepper-ios-1.0.0.json', { manifest, signature: 'abc' }],
  ['pepper-android-1.0.0.json', { manifest: android, signature: 'def' }],
  // An accidental copy to a different runtime must never reach a client.
  ['pepper-android-2.0.0.json', { manifest, signature: 'abc' }],
]);
const env = { UPDATES: { get: async key => releases.has(key) ? { json: async () => releases.get(key) } : null } };

function check(overrides) {
  const headers = { 'expo-platform': 'ios', 'expo-runtime-version': 'pepper-ios-1.0.0', ...overrides };
  return worker.fetch(new Request('https://updates.peppermessenger.com/updates', { headers }), env);
}

test('serves the original signed manifest bytes to compatible clients', async () => {
  const response = await check();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('expo-signature'), /sig="abc"/);
  assert.equal(await response.text(), manifest);
  const other = await check({ 'expo-platform': 'android', 'expo-runtime-version': 'pepper-android-1.0.0' });
  assert.equal(other.status, 200);
  assert.match(other.headers.get('expo-signature'), /sig="def"/);
  assert.equal(await other.text(), android);
});

test('skips incompatible and previously applied updates', async () => {
  for (const headers of [
    { 'expo-runtime-version': '1.0.0' },
    { 'expo-platform': 'android', 'expo-runtime-version': 'android-1.0.0' },
    { 'expo-platform': 'android' },
    { 'expo-platform': 'android', 'expo-runtime-version': 'pepper-android-2.0.0' },
    { 'expo-platform': 'android', 'expo-runtime-version': 'pepper-android-1.0.0', 'expo-current-update-id': 'new-android' },
    { 'expo-runtime-version': 'pepper-android-1.0.0' },
    { 'expo-platform': 'web' },
    { 'expo-runtime-version': '2.0.0' },
    { 'expo-current-update-id': 'new' },
  ]) {
    assert.equal((await check(headers)).status, 204);
  }
});

test('Sparkle downloads preserve ranges, isolate docs and never send caller credentials upstream', async () => {
  const url = 'https://updates.peppermessenger.com/macos/';
  const file = 'Pepper-1.0.0-123-universal.zip';
  const response = await macDownloads(new Request(url + file + '?token=secret', {
    headers: { authorization: 'private', cookie: 'user', range: 'bytes=0-2' },
  }), async (asset, { headers, redirect }) => {
    assert.equal(asset.href, 'https://friendlyventures.github.io/pepper/' + file);
    assert.deepEqual([...headers], [['range', 'bytes=0-2']]);
    assert.equal(redirect, 'manual');
    return new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 0-2/10' } });
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 0-2/10');
  assert.equal(await response.text(), 'abc');
  for (const path of [url + 'bots/index.html', 'https://docs.peppermessenger.com/appcast.xml']) {
    assert.equal((await macDownloads(new Request(path), assert.fail)).status, 404);
  }
});
