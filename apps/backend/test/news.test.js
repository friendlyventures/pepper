import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';
import { createNewsStore, newsOrigin, newsURL, parseNews } from '../../mobile/pepperNews.ts';

const post = { id: 1, publishedAt: 123, title: 'Emoji', body: 'Try :smile' };
const raw = JSON.stringify({ version: 1, posts: [post] });

test('news and native video requests are public, read-only and isolated from release files', async () => {
  const key = 'news/' + 'a'.repeat(64) + '.mp4';
  const url = newsOrigin + '/' + key;
  const env = { UPDATES: {
    head(id) { assert.equal(id, key); return { size: 20 }; },
    get(id, options) {
      if (id === 'news.json') return new Response(raw);
      assert.equal(id, key);
      const { offset, length } = options.range;
      return { body: '01234567890123456789'.slice(offset, offset + length) };
    },
  } };
  const request = (url, method = 'GET', range) =>
    worker.fetch(new Request(url, { method, headers: range ? { Range: range } : {} }), env);
  assert.deepEqual(parseNews(await (await request(newsURL)).text()), [post]);
  assert.equal((await request(newsURL, 'POST')).status, 405);
  assert.equal((await request(newsOrigin + '/news/releases.json')).status, 404);
  assert.equal((await request(url, 'HEAD')).headers.get('content-length'), '20');
  for (const [range, text] of [['0-1', '01'], ['15-', '56789'], ['-3', '789'], ['19-55', '9']]) {
    const part = await request(url, 'GET', 'bytes=' + range);
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.equal(await part.text(), text);
  }
  assert.equal((await request(url, 'GET', 'bytes=20-')).status, 416);
});

test('a failed refresh keeps cached posts, and unsubscription cancels shared work even if a result arrives late', async () => {
  let requests = 0, writes = 0, signal;
  const delayed = Promise.withResolvers();
  const feed = createNewsStore({
    read: () => raw,
    write: () => writes++,
    load: async s => {
      signal = s;
      if (++requests === 1) throw Error('offline');
      return delayed.promise;
    },
  });
  await feed.refresh();
  assert.equal(requests, 0);
  const closeList = feed.subscribe(() => {});
  const closeReader = feed.subscribe(() => {});
  await feed.refresh();
  assert.deepEqual(feed.snapshot(), { posts: [post], failed: true, loading: false });
  const next = feed.refresh(true);
  await feed.refresh(true);
  assert.equal(requests, 2);
  closeList();
  assert.equal(signal.aborted, false);
  closeReader();
  assert.equal(signal.aborted, true);
  delayed.resolve(raw);
  await next;
  assert.equal(writes, 0);
});

test('reject duplicate IDs and images outside the official channel', () => {
  const parse = posts => parseNews(JSON.stringify({ version: 1, posts }));
  assert.throws(() => parse([post, post]));
  const image = 'https://other.example/news/' + 'a'.repeat(64) + '.jpg';
  assert.throws(() => parse([{ ...post, media: { image, width: 900, height: 900, alt: 'Photo' } }]));
});
