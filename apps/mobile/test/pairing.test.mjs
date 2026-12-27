import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDevice } from '../pairing.ts';

const id = 'a1'.repeat(32);
const code = 'a_-'.repeat(14) + 'A';

test('only a fresh device credential for the account selected by the passkey can be saved', () => {
  const account = { id: 'b2'.repeat(32), name: 'Céline' };
  const token = 'T'.repeat(43);
  const response = { token, account, url: 'iroh://' + id };
  assert.deepEqual(accountDevice(response, account.id, code, account.name), {
    token, account, url: 'iroh://' + account.id,
  });
  assert.equal(accountDevice(response, account.id)?.account.id, account.id);
  assert.equal(accountDevice(response, id), undefined);
  assert.equal(accountDevice(response, account.id, code, 'Alex'), undefined);
  assert.equal(accountDevice({ token: code, account }, account.id, code), undefined);
  assert.equal(accountDevice({ token: 'invalid', account }, account.id), undefined);
});
