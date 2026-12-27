import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { observeSavedShares } from './savedShares.ts';

test('a share arriving during startup drains once and is retained until the outbox commits', async () => {
  const initial = Promise.withResolvers();
  const pending = [{ id: 'a', account: 'me' }, { id: 'b', account: 'me' }];
  const queued = [];
  let wake, read = 0, locked = true;
  const inbox = {
    async setAccount() { return true; },
    async pending() { return read++ ? pending[0] : initial.promise; },
    async finish(id) {
      assert.equal(queued.at(-1), id);
      assert.equal(pending.shift().id, id);
    },
  };
  const notices = [];
  const stop = observeSavedShares(inbox, 'me', fn => { wake = fn; return { remove() {} }; },
    item => {
      if (locked) throw new Error('Archive unavailable');
      queued.push(item.id);
    }, message => notices.push(message));
  await setImmediate();
  wake();
  wake();
  initial.resolve(null);
  await setImmediate();
  assert.equal(notices.length, 1);
  assert.equal(pending.length, 2);
  locked = false;
  await wake();
  assert.deepEqual(queued, ['a', 'b']);
  assert.equal(pending.length, 0);
  stop();
});

test('account changes during conversion and mismatched shares cannot enqueue or acknowledge content', async () => {
  for (const account of ['me', 'other']) {
    const loading = Promise.withResolvers();
    const actions = [];
    const stop = observeSavedShares({
      async setAccount() { return true; },
      async pending() { return loading.promise; },
      async finish() { actions.push('finish'); },
    }, 'me', () => ({ remove() {} }), () => actions.push('enqueue'), () => actions.push('error'));
    await setImmediate();
    if (account === 'me') stop();
    loading.resolve({ id: 'a', account });
    await setImmediate();
    assert.deepEqual(actions, []);
    if (account === 'other') stop();
  }
});

test('a rejected conversion reports the failure and lets the next share through', async () => {
  const queue = [
    { id: 'unsupported', account: 'me', error: 'Invalid video' },
    { id: 'note', account: 'me', text: 'Hello' },
  ];
  const actions = [];
  const stop = observeSavedShares({
    async setAccount() { return true; },
    async pending() { return queue[0]; },
    async finish(id) { actions.push('finish ' + id); queue.shift(); },
  }, 'me', () => ({ remove() {} }), item => actions.push(item.text), error => actions.push(error));
  await setImmediate();
  assert.deepEqual(actions, ['Invalid video', 'finish unsupported', 'Hello', 'finish note']);
  stop();
});
