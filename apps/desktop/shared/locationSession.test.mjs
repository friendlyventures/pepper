import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
const { encodeLocation } = await import('../../mobile/location.ts');
const { resolveLocation } = await import('./locationSession.ts');
hooks.deregister();

const target = { account: 'me', sender: 'friend', peer: 'friend', id: '1', token: 7 };
const fix = { latitude: 51.5, longitude: -0.12, timestamp: 1798143800000, accuracy: 8, expiresAt: 1798144700000 };
const message = { sender: 'friend', recipient: 'me', id: '1', body: encodeLocation(fix), status: 'received' };
const chat = { account: { id: 'me' }, contacts: [{ id: 'friend' }], messages: [message], connection: 'online' };

test('an offscreen live pin follows its archive entry until deletion, even with a stale chat summary', () => {
  const updated = { ...fix, latitude: 51.51 };
  const history = {
    locate: () => ({ sequence: 2, stamp: 5 }),
    messageWindow: () => ({ messages: [{ ...message, body: encodeLocation(updated) }] }),
  };
  assert.deepEqual(resolveLocation({ ...chat, history }, target), { ...target, point: updated });
  assert.equal(resolveLocation({ ...chat, history: { locate: () => null } }, target), undefined);
});

test('a map cannot transfer between accounts or matching IDs in other conversations', () => {
  assert.deepEqual(resolveLocation(chat, target)?.point, fix);
  for (const change of [
    { connection: 'revoked' }, { account: { id: 'other' } }, { contacts: [] },
    { contacts: [{ id: 'friend', deleted: true }] },
    { messages: [{ ...message, recipient: 'group:1' }] },
    { messages: [{ ...message, body: 'removed' }] },
  ]) assert.equal(resolveLocation({ ...chat, ...change }, target), undefined);
});
