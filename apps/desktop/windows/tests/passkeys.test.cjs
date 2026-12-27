const test = require('node:test');
const assert = require('node:assert/strict');
const { passkeys } = require('../electron/runtime.cjs');

test('reopening sign-in during provider discovery receives the same list, then refreshes', async () => {
  const callbacks = [];
  const win = { isFocused: () => true, getNativeWindowHandle: () => Buffer.alloc(8) };
  const keys = passkeys(win, (_args, _options, done) => {
    callbacks.push(done);
    return { stdin: { on() {}, end() {} } };
  });
  const list = { value: { reported: 1, providers: [{ id: 'a'.repeat(43), name: 'Vault', locked: true }] } };
  const original = keys.perform('providers');
  const reopened = keys.perform('providers');
  assert.deepEqual(await keys.perform('get', 'b'.repeat(64), '{}'), { error: 'ERR_PASSKEY_BUSY' });
  assert.equal(callbacks.length, 1);
  callbacks[0](null, JSON.stringify(list));
  assert.deepEqual(await original, list);
  assert.deepEqual(await reopened, list);

  const refreshed = keys.perform('providers');
  assert.equal(callbacks.length, 2);
  list.value.providers[0].locked = false;
  callbacks[1](null, JSON.stringify(list));
  assert.deepEqual(await refreshed, list);

  const signIn = keys.perform('get', 'b'.repeat(64), '{}');
  assert.deepEqual(await keys.perform('providers'), { error: 'ERR_PASSKEY_BUSY' });
  callbacks[2](null, JSON.stringify({ error: 'ERR_PASSKEY_CANCELLED' }));
  assert.deepEqual(await signIn, { error: 'ERR_PASSKEY_CANCELLED' });
});
