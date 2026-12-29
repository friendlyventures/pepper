import assert from 'node:assert/strict';
import test from 'node:test';
import { callable } from '../calling.ts';

test('only currently approved humans can be dialed on a capable, idle account', () => {
  const account = { id: 'a', name: 'Alex' };
  const peer = { id: 'm', name: 'Maya' };
  const chat = { account, contacts: [peer] };
  assert.equal(callable(chat, peer), false);
  const calls = { busy: false, canCall: id => id === peer.id };
  const ready = { ...chat, calls };
  assert.equal(callable(ready, peer), true);
  assert.equal(callable({ ...ready, connection: 'revoked' }, peer), false);
  assert.equal(callable({ ...ready, calls: { ...calls, busy: true } }, peer), false);
  assert.equal(callable({ ...ready, calls: { ...calls, canCall: () => false } }, peer), false);
  assert.equal(callable({ ...ready, account: peer }, peer), false);
  assert.equal(callable({ ...ready, contacts: [] }, peer), false);
  for (const restriction of [{ deleted: true }, { saved: true }, { bot: {} }, { group: {} }]) {
    const changed = { ...peer, ...restriction };
    assert.equal(callable(ready, changed), false);
    assert.equal(callable({ ...ready, contacts: [changed] }, peer), false);
  }
});
