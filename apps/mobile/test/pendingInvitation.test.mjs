import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';

import { contactLink } from '../contactLink.ts';
import { nodeLink } from '../nodeLink.ts';

// Exercise the real persistence and routing with separate app and keychain
// stores. Only the latter can survive reinstall on iOS.
export { randomUUID };
const sandbox = new Map();
const secure = new Map();
export default {
  async getItemAsync(key) { return sandbox.get(key) ?? null; },
  async setItemAsync(key, value) { sandbox.set(key, value); },
  async removeItemAsync(key) { sandbox.delete(key); },
};
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 6;
export async function getItemAsync(key) { return secure.get(key) ?? null; }
export async function setItemAsync(key, value, options) {
  assert.equal(options.keychainAccessible, WHEN_UNLOCKED_THIS_DEVICE_ONLY);
  secure.set(key, value);
}
export async function deleteItemAsync(key) { secure.delete(key); }

const hooks = registerHooks({
  resolve(name, context, next) {
    if (['expo-crypto', 'expo-secure-store', 'expo-sqlite/kv-store'].includes(name)) {
      return { url: import.meta.url, shortCircuit: true };
    }
    return next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context);
  },
});
const { noInvitation: empty } = await import('../mobileInvitation.ts');
let restore, save;
before(async () => {
  try {
    ({ restorePendingInvitation: restore, savePendingInvitation: save } = await import('../pendingInvitation.ts'));
  } finally { hooks.deregister(); }
});

const id = 'c1'.repeat(32);
const code = 'b_-'.repeat(14) + 'A';
const join = nodeLink({ id, code });
const contact = contactLink({ name: 'Jo', id }, code);
const review = { ...empty, invitation: { type: 'contact', value: contact } };
const both = { ...review, node: join };
const device = { nodeId: id, account: { id: 'a'.repeat(64) } };

test('setup survives a restart and only the contact survives an explicit sign-in', async () => {
  await save(both, null);
  assert.equal(sandbox.size, 1);
  assert.doesNotMatch([...sandbox.values()].join(''), /pepper|invite|contact/);
  assert.deepEqual(await restore(null), both);
  await save(both, device);
  assert.deepEqual(await restore(device), review);
  assert.deepEqual(await restore({ ...device, account: { id } }), empty);
  assert.deepEqual(await restore(device), empty);
  assert.equal(secure.size, 0);
});

test('a protected contact survives sign-in but a link containing a private code is never saved', async () => {
  const value = contactLink({ name: 'Jo', id, protected: true }, code);
  const pending = { ...empty, invitation: { type: 'contact', value } };
  await save(pending, null);
  const restored = await restore(null);
  await save(restored, device);
  assert.deepEqual(await restore(device), pending);
  await save({ ...empty, invitation: { type: 'contact', value: value + '&pin=012345' } }, device);
  assert.deepEqual(await restore(device), empty);
  assert.equal(secure.size, 0);
});

test('no desktop approvals, arbitrary pastes, dismissed links or orphaned keychain entries', async () => {
  await save({ ...empty, invitation: { type: 'desktop', value: id } }, device);
  await save({ ...empty, invitation: { type: 'contact', value: 'private draft' } }, device);
  assert.equal(secure.size, 0);
  await Promise.all([save(both, null), save(empty, null)]);
  assert.deepEqual(await restore(null), empty);
  await save(both, null);
  sandbox.clear();
  assert.deepEqual(await restore(null), empty);
  assert.equal(secure.size, 0);
});

test('sign-in cannot extend the review period and corrupt links cannot be restored', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await save(both, null);
  t.mock.timers.tick(23 * 3600_000);
  await save(review, device);
  assert.deepEqual(await restore(device), review);
  t.mock.timers.tick(3600_000);
  assert.deepEqual(await restore(device), empty);
  assert.equal(secure.size, 0);
  await save(both, null);
  for (const [key, value] of secure) secure.set(key, value.replace('/contact#', '/pair#'));
  assert.deepEqual(await restore(null), empty);
});
