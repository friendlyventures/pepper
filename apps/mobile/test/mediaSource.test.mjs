import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

export const AppState = {}, useChat = assert.fail;
let loadPreview;
before(async () => {
  const resolver = registerHooks({
    resolve(name, context, next) {
      if (name === 'react-native' || name === './chatContext') return { url: import.meta.url, shortCircuit: true };
      return next(name === './model' || name === './mediaGallery' ? name + '.ts' : name, context);
    },
  });
  try {
    ({ loadPreview } = await import('../useMediaSource.ts'));
  } finally {
    resolver.deregister();
  }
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
