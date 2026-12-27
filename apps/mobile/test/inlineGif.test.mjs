import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const resolver = registerHooks({
  resolve(name, context, next) {
    return next(name === './model' ? './model.ts' : name, context);
  },
});
const { clearGifCache, gifQuery, gifPage, gifRows, gifHandoff } = await import('../inlineGif.ts');
resolver.deregister();
test.beforeEach(clearGifCache);

test('ordinary conversation text never starts a GIF search', () => {
  for (const text of ['@gif', 'show @gif test', 'hello\n@gif test', '@gifts test', 'a@gif test']) {
    assert.equal(gifQuery(text), null);
  }
  assert.equal(gifQuery('@gif '), '');
  assert.equal(gifQuery('@gif  red & blue '), 'red & blue');
});

test('GIF pages use only the Pepper service, preserve large IDs and ignore injected media URLs', async t => {
  const id = '13906564281384227237';
  const origin = 'https://media.peppermessenger.com';
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/gifs');
    assert.deepEqual(Object.fromEntries(url.searchParams), { q: 'red & blue', pos: '20' });
    const item = { id, width: 498, height: 374, preview: 'https://example.com/secret' };
    return Response.json({ results: [item, { ...item, id: '../not-media' }], next: 40 });
  });
  const { items, next } = await gifPage('red & blue', 20, new AbortController().signal);
  assert.equal(next, 40);
  assert.equal(items.length, 1);
  assert.equal(items[0].preview, origin + '/gifs/' + id + '/preview');
});

test('trending and each query page are reused within a session and expire even on repeat visits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.cache, 'no-store');
    return Response.json({ results: [] });
  });
  for (let pass = 0; pass < 2; pass++) {
    await gifPage('', 0, signal);
    await gifPage('dogs', 0, signal);
    await gifPage('dogs', 20, signal);
    t.mock.timers.tick(6 * 60_000);
  }
  assert.equal(fetch.mock.callCount(), 3);
  await gifPage('dogs', 20, signal);
  assert.equal(fetch.mock.callCount(), 4);
  clearGifCache();
  await gifPage('dogs', 20, signal);
  assert.equal(fetch.mock.callCount(), 5);
});

test('a full GIF cache evicts the least recently viewed page', async t => {
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ results: [] }));
  for (let i = 0; i < 32; i++) await gifPage(String(i), 0, signal);
  await gifPage('0', 0, signal);
  await gifPage('32', 0, signal);
  await gifPage('0', 0, signal);
  assert.equal(fetch.mock.callCount(), 33);
  await gifPage('1', 0, signal);
  assert.equal(fetch.mock.callCount(), 34);
});

test('invalid, cancelled and previous-session GIF responses cannot poison the next search', async t => {
  const signal = new AbortController().signal;
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    results: [{ id: '1', width: 32, height: 20 }],
  }));
  fetch.mock.mockImplementationOnce(async () => Response.json({ results: [{ id: '../bad' }] }));
  await assert.rejects(gifPage('cats', 0, signal));
  const cancelled = gifPage('cats', 0, controller.signal);
  controller.abort();
  await assert.rejects(cancelled);
  const late = gifPage('cats', 0, signal);
  clearGifCache();
  await assert.rejects(late);
  assert.equal((await gifPage('cats', 0, signal)).items[0].id, '1');
  await assert.rejects(gifPage('cats', 0, controller.signal));
  assert.equal(fetch.mock.callCount(), 4);
});

test('GIF replacements wait for a visible preview, keep readiness across resize and cancel stale batches', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tiles = ['1', '2', '3', '4'].map(id => ({ id, width: 100, height: 100 }));
  const events = [];
  const stage = key => gifHandoff(() => events.push(key), () => events.push('retry'));
  const old = stage('old');
  old.layout(gifRows(tiles, 202, 100));
  old.cancel();
  const next = stage('next');
  next.layout(gifRows(tiles, 202, 100));
  old.ready('1');
  next.ready('4');
  t.mock.timers.tick(940);
  assert.deepEqual(events, []);
  next.ready('1');
  assert.deepEqual(events, ['next']);
  const resized = stage('resized');
  resized.layout(gifRows(tiles, 202, 100));
  resized.ready('2');
  resized.layout(gifRows(tiles, 304, 100));
  t.mock.timers.tick(750);
  assert.deepEqual(events, ['next', 'resized']);
  const stalled = stage('blank');
  stalled.layout(gifRows(tiles, 202, 100));
  t.mock.timers.tick(12000);
  stalled.ready('1');
  assert.deepEqual(events, ['next', 'resized', 'retry']);
});

test('reflow keeps every GIF in order and inside the composer width', () => {
  const clips = [1, 3, 0.25, 1.3, 0.8, 1.7, 1].map((ratio, id) => ({ id, width: ratio * 100, height: 100 }));
  for (const width of [210, 311, 720]) {
    const rows = gifRows(clips, width, 98);
    assert.deepEqual(rows.flat().map(tile => tile.item), clips);
    for (const row of rows) {
      assert.ok(row.every(tile => tile.width > 0 && tile.height > 0));
      assert.ok(row.reduce((sum, tile) => sum + tile.width + 2, -2) <= width);
    }
  }
});
