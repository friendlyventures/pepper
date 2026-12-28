import assert from 'node:assert/strict';
import test from 'node:test';
import { macDownloads } from '../src/macDownloads.js';
import worker from '../src/index.js';
import stagingWorker from '../../../scripts/mac-assets/staging-worker.mjs';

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
  }), {}, async (asset, { headers, redirect }) => {
    assert.equal(asset.href, 'https://friendlyventures.github.io/pepper/' + file);
    assert.deepEqual([...headers], [['range', 'bytes=0-2']]);
    assert.equal(redirect, 'manual');
    return new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 0-2/10' } });
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), 'bytes 0-2/10');
  assert.equal(await response.text(), 'abc');
  for (const path of [url + 'bots/index.html', 'https://docs.peppermessenger.com/appcast.xml']) {
    assert.equal((await macDownloads(new Request(path), {}, assert.fail)).status, 404);
  }
});

test('Pages fallback rejects upstream redirects and preserves an unsatisfiable range', async () => {
  const path = 'https://updates.peppermessenger.com/macos/appcast.xml';
  for (const [upstream, expected] of [[302, 502], [416, 416]]) {
    const response = await macDownloads(new Request(path), {}, async () =>
      new Response(null, { status: upstream, headers: { Location: 'https://example.org/' } }));
    assert.equal(response.status, expected);
    assert.equal(response.headers.get('location'), null);
  }
});

function assetBucket(contents) {
  const bytes = new TextEncoder().encode(contents);
  const calls = [];
  const object = (offset = 0, length = bytes.length) => ({
    size: bytes.length,
    httpEtag: '"reviewed-copy"',
    uploaded: new Date('2026-12-27T00:00:00Z'),
    range: { offset, length },
    writeHttpMetadata: headers => headers.set('content-type', 'application/xml'),
    body: new Response(bytes.slice(offset, offset + length)).body,
  });
  return {
    calls,
    async head(key) { calls.push(['head', key]); return key === 'appcast.xml' ? object() : null; },
    async get(key, options) {
      calls.push(['get', key, options]);
      return key === 'appcast.xml' ? object(options?.range?.offset ?? 0, options?.range?.length ?? bytes.length) : null;
    },
  };
}

test('opt-in R2 serves signed bytes, HEAD and a single Sparkle byte range', async () => {
  const bucket = assetBucket('signed');
  const env = { PEPPER_MAC_ASSETS_SOURCE: 'r2', MAC_ASSETS: bucket };
  const path = 'https://updates.peppermessenger.com/macos/appcast.xml?token=private';
  const noPages = () => assert.fail('R2 mode must not contact Pages');
  const full = await macDownloads(new Request(path, { headers: {
    authorization: 'private', cookie: 'private',
  } }), env, noPages);
  assert.equal(full.status, 200);
  assert.equal(await full.text(), 'signed');
  assert.equal(full.headers.get('content-type'), 'application/xml');
  assert.equal(full.headers.get('content-length'), '6');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('cache-control'), 'no-store');
  assert.equal(full.headers.get('etag'), '"reviewed-copy"');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');

  const partial = await macDownloads(new Request(path, { headers: { range: 'bytes=1-3' } }), env, noPages);
  assert.equal(partial.status, 206);
  assert.equal(await partial.text(), 'ign');
  assert.equal(partial.headers.get('content-range'), 'bytes 1-3/6');
  assert.equal(partial.headers.get('content-length'), '3');

  const head = await macDownloads(new Request(path, { method: 'HEAD', headers: { range: 'bytes=1-3' } }), env, noPages);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(head.headers.get('content-length'), '6');
  assert.deepEqual(bucket.calls.map(call => call[0]), ['get', 'head', 'get', 'head']);
  assert.deepEqual(bucket.calls[2][2], { range: { offset: 1, length: 3 } });
});

test('opt-in R2 rejects invalid paths, fails on missing assets and returns 416 for out-of-range reads', async () => {
  const bucket = assetBucket('signed');
  const env = { PEPPER_MAC_ASSETS_SOURCE: 'r2', MAC_ASSETS: bucket };
  const path = 'https://updates.peppermessenger.com/macos/appcast.xml';
  const noPages = () => assert.fail('R2 mode must not contact Pages');
  const range = await macDownloads(new Request(path, { headers: { range: 'bytes=8-' } }), env, noPages);
  assert.equal(range.status, 416);
  assert.equal(range.headers.get('content-range'), 'bytes */6');
  const malformed = await macDownloads(new Request(path, { headers: { range: 'bytes=0-1,3-4' } }), env, noPages);
  assert.equal(malformed.status, 200);
  assert.equal(await malformed.text(), 'signed');
  assert.equal((await macDownloads(new Request('https://docs.peppermessenger.com/appcast.xml'), env, noPages)).status, 404);
  assert.equal((await macDownloads(new Request('https://updates.peppermessenger.com/macos/missing.zip'), env, noPages)).status, 404);
  assert.equal((await macDownloads(new Request(path), { PEPPER_MAC_ASSETS_SOURCE: 'r2' }, noPages)).status, 502);
  assert.equal((await macDownloads(new Request(path, { method: 'POST' }), env, noPages)).status, 405);
});

test('R2 range race reports the current object size rather than stale partial bytes', async () => {
  let reads = 0;
  const bucket = {
    async head() { return { size: ++reads === 1 ? 6 : 4 }; },
    async get() { throw new Error('R2 unsatisfiable range (10039)'); },
  };
  const response = await macDownloads(new Request('https://updates.peppermessenger.com/macos/appcast.xml', {
    headers: { range: 'bytes=5-5' },
  }), { PEPPER_MAC_ASSETS_SOURCE: 'r2', MAC_ASSETS: bucket }, assert.fail);
  assert.equal(response.status, 416);
  assert.equal(response.headers.get('content-range'), 'bytes */4');
  assert.equal(reads, 2);
});

test('R2 docs path resolves to the copied guide without exposing update files', async () => {
  const calls = [];
  const env = { PEPPER_MAC_ASSETS_SOURCE: 'r2', MAC_ASSETS: {
    async get(key) {
      calls.push(key);
      if (key !== 'bots/index.html') return null;
      return { size: 5, httpEtag: '"guide"', body: new Response('guide').body,
        writeHttpMetadata: headers => headers.set('content-type', 'text/html; charset=utf-8') };
    },
  } };
  const response = await worker.fetch(new Request('https://docs.peppermessenger.com/bots/'), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'guide');
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.deepEqual(calls, ['bots/index.html']);
});

test('temporary probe maps only update and docs routes into the production allowlist', async () => {
  const bucket = assetBucket('signed');
  const env = { PEPPER_MAC_ASSETS_SOURCE: 'r2', MAC_ASSETS: bucket };
  const host = 'https://pepper-assets-staging.example.workers.dev';
  const response = await stagingWorker.fetch(new Request(host + '/updates/macos/appcast.xml', {
    headers: { authorization: 'private', cookie: 'private', range: 'bytes=0-2' },
  }), env);
  assert.equal(response.status, 206);
  assert.equal(await response.text(), 'sig');
  assert.deepEqual(bucket.calls.map(call => call[0]), ['head', 'get']);
  assert.equal((await stagingWorker.fetch(new Request(host + '/updates/macos/bots/index.html'), env)).status, 404);
  assert.equal((await stagingWorker.fetch(new Request(host + '/docs/appcast.xml'), env)).status, 404);
  assert.equal((await stagingWorker.fetch(new Request(host + '/anything-else'), env)).status, 404);
});
