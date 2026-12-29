import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createPhotoSources, photoSourceKey } from '../photoSources.ts';

export const AppState = {}, useChat = assert.fail;
let loadPreview;
before(async () => {
  const resolver = registerHooks({
    resolve(name, context, next) {
      if (name === 'react-native' || name === './chatContext') return { url: import.meta.url, shortCircuit: true };
      return next(['./model', './mediaGallery', './photoSources'].includes(name) ? name + '.ts' : name, context);
    },
  });
  try {
    ({ loadPreview } = await import('../useMediaSource.ts'));
  } finally {
    resolver.deregister();
  }
});

test('reopening a photo reuses its source through reactions, but never for another chat, draft or rendition', () => {
  const sources = createPhotoSources();
  const message = { id: 'post', sender: 'user', recipient: 'me', status: 'received', image: { width: 500, height: 300 } };
  const key = photoSourceKey(message);
  sources.put(key, 'first');
  assert.equal(sources.get(photoSourceKey({ ...message, reactions: ['❤️'] })), 'first');
  for (const change of [{ recipient: 'group:room' }, { status: 'queued' }, { status: 'failed' },
    { notificationPreview: true }, { image: { ...message.image, motionSize: 80, size: 1024 } }]) {
    assert.equal(sources.get(photoSourceKey({ ...message, ...change })), undefined);
  }
  sources.put(key, 'replacement');
  sources.remove(key, 'first');
  assert.equal(sources.get(key), 'replacement');
  sources.remove(key, 'replacement');
  assert.equal(sources.get(key), undefined);
});

test('a hot photo set evicts older sources by count and size, skipping oversized sources', () => {
  const sources = createPhotoSources();
  for (let n = 0; n <= 12; n++) sources.put(String(n), 'small');
  assert.equal(sources.get('0'), undefined);
  assert.equal(sources.get('1'), 'small');
  const large = 'x'.repeat(4 * 1024 * 1024);
  sources.put('a', large);
  sources.put('b', large);
  assert.equal(sources.get('12'), undefined);
  sources.put('oversize', large + large + 'x');
  assert.equal(sources.get('oversize'), undefined);
  assert.equal(sources.get('a'), large);
  sources.put('c', 'tiny');
  assert.equal(sources.get('a'), undefined);
  assert.equal(sources.get('b'), large);
});

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts = [], shown = [];
  const reader = loadPreview(active => {
    const attempt = Promise.withResolvers();
    attempts.push({ ...attempt, active });
    return attempt.promise;
  }, source => shown.push(source));
  const fail = async (retryable = true) => {
    attempts.at(-1).reject(Object.assign(new Error(), { retryable }));
    await setImmediate();
  };
  return { ...reader, attempts, shown, fail, tick: () => t.mock.timers.tick(1000) };
}

test('a late download failure consumes a recovery once and a second outage can recover too', async t => {
  const { attempts, shown, resume, fail, tick } = setup(t);
  resume();
  await fail();
  assert.deepEqual(shown, []); // no flash of Retry
  assert.equal(attempts.length, 1);
  tick();
  await fail();
  tick();
  assert.equal(attempts.length, 2);
  assert.equal(shown.at(-1), null);
  resume();
  resume();
  tick();
  assert.equal(attempts.length, 3);
  attempts.at(-1).resolve('photo');
  await setImmediate();
  resume();
  tick();
  assert.equal(attempts.length, 3);
  assert.equal(shown.at(-1), 'photo');
});

test('a permanent failure never auto-retries, and losing the connection cancels a staggered retry', async t => {
  const { attempts, shown, resume, pause, fail, tick } = setup(t);
  await fail();
  resume();
  pause();
  tick();
  assert.equal(attempts.length, 1);
  resume();
  tick();
  await fail(false);
  resume();
  tick();
  assert.equal(attempts.length, 2);
  assert.equal(shown.at(-1), null);
});

test('recycling a cell discards late results', async t => {
  const { attempts, shown, cancel, resume, fail, tick } = setup(t);
  await fail();
  resume();
  tick();
  assert.equal(attempts.length, 2);
  cancel();
  assert.equal(attempts[1].active(), false);
  attempts[1].resolve('old');
  await setImmediate();
  assert.ok(!shown.includes('old'));
});

test('recycling a cell cancels pending retries', async t => {
  const { attempts, cancel, resume, fail, tick } = setup(t);
  await fail();
  resume();
  cancel();
  tick();
  assert.equal(attempts.length, 1);
});
