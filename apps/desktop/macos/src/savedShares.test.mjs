import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { observeSavedShares } from './savedShares.ts';

const files = {
  largeFiles: false, hasQueuedUpload: () => false, discardFile: async () => {},
};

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
    }, message => notices.push(message), files);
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

test('a wake during a temporary read failure retries the same share without discarding it', async () => {
  const read = Promise.withResolvers();
  const actions = [];
  let wake, reads = 0;
  const stop = observeSavedShares({
    async setAccount() { return true; },
    async pending() {
      if (++reads === 1) return read.promise;
      return reads === 2 ? { id: 'a', account: 'me' } : null;
    },
    async finish(id) { actions.push('finish ' + id); },
  }, 'me', fn => { wake = fn; return { remove() {} }; },
  item => actions.push('enqueue ' + item.id), error => actions.push(error), files);
  await setImmediate();
  wake();
  read.reject(new Error('temporarily unreadable'));
  await setImmediate();
  stop();
  assert.deepEqual(actions, ['enqueue a', 'finish a']);
});

test('account changes during conversion and mismatched shares cannot enqueue or acknowledge content', async () => {
  for (const account of ['me', 'other']) {
    const loading = Promise.withResolvers();
    const actions = [];
    const stop = observeSavedShares({
      async setAccount() { return true; },
      async pending() { return loading.promise; },
      async finish() { actions.push('finish'); },
    }, 'me', () => ({ remove() {} }), () => actions.push('enqueue'), () => actions.push('error'),
    { ...files, discardFile: async id => actions.push('discard ' + id) });
    await setImmediate();
    if (account === 'me') stop();
    loading.resolve({ id: 'a', account, file: { localFileId: 'temp' } });
    await setImmediate();
    assert.deepEqual(actions, ['discard temp']);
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
  }, 'me', () => ({ remove() {} }), item => actions.push(item.text), error => actions.push(error), files);
  await setImmediate();
  assert.deepEqual(actions, ['Invalid video', 'finish unsupported', 'Hello', 'finish note']);
  stop();
});

test('a committed upload survives replay and uncertain reads while redundant copies are discarded', async () => {
  let wake, reads = 0, finished = false;
  const discarded = [];
  const stop = observeSavedShares({
    async setAccount(_, largeFiles) { return largeFiles; },
    async pending() {
      return finished ? null : { account: 'me', id: 'same', file: { localFileId: String(++reads) } };
    },
    async finish() { finished = true; },
  }, 'me', fn => { wake = fn; return { remove() {} }; }, () => {
    if (reads === 1) throw new Error('Refresh failed after commit');
  }, () => {}, {
    largeFiles: true,
    hasQueuedUpload(id) {
      if (id === '2') throw new Error('Database unavailable');
      return id === '1';
    },
    async discardFile(id) { discarded.push(id); },
  });
  await setImmediate();
  await wake();
  assert.equal(finished, false);
  await wake();
  stop();
  assert.equal(finished, true);
  assert.deepEqual(discarded, ['3']);
});
