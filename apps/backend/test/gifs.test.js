import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const id = '13906564281384227237';
const mp4 = { url: 'https://media.tenor.com/example/cat.mp4', width: 498, height: 374 };
const tinygif = { url: 'https://media.tenor.com/example/cat.gif' };
const item = { id, title: 'A cat', description: null, media: { mp4, tinygif }, author: 'uploader' };
const allow = { limit: async () => ({ success: true }) };

function request(path, catalog, limiter = allow) {
  return worker.fetch(new Request('https://media.peppermessenger.com/gifs' + path, {
    headers: { authorization: 'Bearer private', cookie: 'user=me', 'cf-connecting-ip': '192.0.2.1' },
  }), { GIF_SEARCH: limiter, GIF_MEDIA: limiter, GIF_CATALOG: { fetch: catalog } });
}

test('projects only playable tiles and preserves opaque IDs and valid cursors', async () => {
  const unusable = [
    { ...item, id: Number(id) }, { ...item, id: '18446744073709551616' },
    { ...item, id: '1', media: {} },
    ...[{ bytes: 4194305 }, { width: null }, { url: 'https://media.tenor.com.example.org/a.mp4' },
      { url: 'https://media.tenor.com/a.mp4?secret=1' }].map((change, i) =>
      ({ id: String(i + 2), media: { tinygif, mp4: { ...mp4, ...change } } })),
  ];
  let catalogURL;
  const response = await request('?q=cat%26dog&pos=10', async (path, options) => {
    catalogURL = new URL(path);
    assert.deepEqual(options.headers, { 'cf-connecting-ip': '192.0.2.1' });
    return Response.json({ results: [...unusable, item, item], pagination: { next: 30, hasMore: true } });
  });
  assert.equal(response.status, 200);
  assert.equal(catalogURL.origin, 'https://tenor-api.internal');
  assert.equal(catalogURL.pathname, '/search');
  assert.equal(catalogURL.searchParams.get('q'), 'cat&dog');
  assert.equal(catalogURL.searchParams.get('pos'), '10');
  assert.deepEqual(await response.json(), { results: [{ id, width: 498, height: 374, description: 'A cat' }], next: 30 });
  const trending = await request('?q=', async path => {
    assert.equal(new URL(path).pathname, '/trending');
    return Response.json({ results: [], pagination: { hasMore: true, next: 1797517521.347278 } });
  });
  assert.deepEqual(await trending.json(), { results: [], next: null });
});

test('invalid requests and rate limits stop before lookup and do not expose upstream errors', async () => {
  let calls = 0;
  const catalog = () => { calls++; };
  for (const path of ['?pos=2.1', '?pos=1000001', '?q=x&q=y', '?q=' + 'a'.repeat(129), '?url=https://example.com']) {
    assert.equal((await request(path, catalog)).status, 400);
  }
  for (const path of ['/18446744073709551616/video', '/1/poster', '/1/preview?source=remote']) {
    assert.equal((await request(path, catalog)).status, 404);
  }
  assert.equal((await request('', catalog, { limit: async () => ({ success: false }) })).status, 429);
  assert.equal(calls, 0);
  const limited = await request('', () => Response.json({
    error: { message: 'secret', details: { retryAfter: 17 } },
  }, { status: 429 }));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '17');
  assert.equal(await limited.text(), '');
  assert.equal((await request('', () => new Response('secret', { status: 403 }))).status, 502);
});

test('resolves a bare item by exact ID and enforces type, no redirects and actual byte budget', async t => {
  const catalog = path => {
    assert.equal(new URL(path).pathname, '/gif/' + id);
    return Response.json(item);
  };
  let content;
  const cdn = t.mock.method(globalThis, 'fetch', async () => content);
  const get = () => request('/' + id + '/video', catalog);
  assert.equal((await request('/1/video', () => Response.json(item))).status, 404);
  assert.equal(cdn.mock.callCount(), 0);
  content = Response.redirect('https://example.com/');
  assert.equal((await get()).status, 502);
  const headers = { 'content-type': 'video/mp4' };
  content = new Response('<html>not a video</html>', { headers });
  assert.equal((await get()).status, 502);
  content = new Response(new Uint8Array(4194305), { headers });
  assert.equal((await get()).status, 413);
  content = new Response('GIF89a', { headers: { 'content-type': 'image/gif', 'x-private': 'secret' } });
  const preview = await request('/' + id + '/preview', catalog);
  assert.equal(await preview.text(), 'GIF89a');
  assert.equal(preview.headers.get('x-private'), null);
  assert.equal(preview.headers.get('access-control-allow-origin'), '*');
  const [url, options] = cdn.mock.calls.at(-1).arguments;
  assert.equal(url, tinygif.url);
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers, undefined);
});
