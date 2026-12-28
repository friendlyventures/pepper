import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { before } from 'node:test';
import { setImmediate } from 'node:timers/promises';

export const AppState = { addEventListener: () => ({ remove() {} }) };
let observeReplies;
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'react-native') return { url: import.meta.url, shortCircuit: true };
      return next(name, context);
    },
  });
  try {
    ({ observeReplies } = await import('../appleReplies.ts'));
  } finally {
    hooks.deregister();
  }
});

function observe(store, handler) {
  let wake;
  const subscription = observeReplies(store, listener => {
    wake = listener;
    return { remove() {} };
  }, handler);
  return { wake, ...subscription };
}

test('a wake during a failed read survives without polling locked storage', async () => {
  const first = Promise.withResolvers();
  let reads = 0;
  const sent = [];
  const listener = observe({
    async pendingReplies() {
      if (++reads === 1) return first.promise;
      if (reads === 2) throw new Error('still locked');
      return [{ id: 'a' }];
    },
    async finishReply() {},
  }, async reply => { sent.push(reply.id); return true; });
  listener.wake();
  listener.wake();
  first.reject(new Error('locked'));
  await setImmediate();
  assert.equal(reads, 2);
  assert.deepEqual(sent, []);
  await listener.wake();
  assert.deepEqual(sent, ['a']);
  listener.remove();
});

test('replay retries only cleanup, keeps a rejection and drains later replies despite a failing first item', async () => {
  const initial = Promise.withResolvers();
  const queue = new Set(['a', 'b']);
  const sent = [], finished = [];
  let reads = 0, locked = true;
  const listener = observe({
    async pendingReplies() { reads++; return Array.from(queue, id => ({ id })); },
    async finishReply(id, accepted) {
      finished.push([id, accepted]);
      if (id === 'a' && locked) {
        await initial.promise;
        throw new Error('cleanup failed');
      }
      queue.delete(id);
    },
  }, async reply => { sent.push(reply.id); return reply.id !== 'a'; });
  await setImmediate();
  queue.add('c');
  listener.wake();
  initial.resolve();
  await setImmediate();
  assert.equal(reads, 2);
  assert.deepEqual(sent, ['a', 'b', 'c']);
  assert.deepEqual([...queue], ['a']);
  // A locked keychain entry may be absent from an intermediate snapshot.
  queue.delete('a');
  await listener.wake();
  queue.add('a');
  locked = false;
  await listener.wake();
  assert.deepEqual([...queue], []);
  assert.deepEqual(sent, ['a', 'b', 'c']);
  assert.deepEqual(finished, [['a', false], ['b', true], ['a', false], ['c', true], ['a', false]]);
  listener.remove();
});

test('logout while handing off a reply prevents stale cleanup and further submissions', async () => {
  const handoff = Promise.withResolvers();
  const actions = [];
  const listener = observe({
    async pendingReplies() { return [{ id: 'a' }, { id: 'b' }]; },
    async finishReply(id) { actions.push('finish ' + id); },
  }, async reply => { actions.push(reply.id); return handoff.promise; });
  await setImmediate();
  listener.remove();
  handoff.resolve(true);
  await setImmediate();
  assert.deepEqual(actions, ['a']);
});
