import assert from 'node:assert/strict';
import test from 'node:test';
import { ringEnrollment, supportsRinging } from '../ringEnrollment.ts';

const hex = c => c.repeat(64);
function phone(apple = false) {
  const calls = [], owner = hex('b'), pairing = hex('a'), route = hex('c');
  const proof = { proof: hex('f'), keyId: 'A'.repeat(43) + '=', attestation: 'YWJj' };
  const device = {
    subscription: { route, pairing, management: hex('d') },
    expires: Date.now() + 86_400_000,
    calls, proof, owner, pairing, route,
  };
  const engine = {
    incomingCallsSupported: true, ringAction() {}, ringPresent() {}, addListener() {},
    async ringPermission() { calls.push('permission'); return true; },
    async ringToken() { return hex('e'); },
    async ringProof(id) {
      assert.equal(id, route);
      calls.push('listen');
      return JSON.stringify(proof);
    },
    async ringConfigure(encoded) { device.config = JSON.parse(encoded); return true; },
    async ringStatus() { return JSON.stringify(device.config); },
    async ringClear() { device.config = undefined; },
  };
  const account = {
    url: 'iroh://' + owner, pairing, current: () => true,
    async register(command) {
      calls.push(command.action);
      if (device.offline) throw Error();
      if (command.action === 'register') {
        await device.hold;
        device.registered = command;
      }
      return { version: 1, expiresAt: command.expires ?? 0 };
    },
  };
  const control = ringEnrollment({
    engine, apple, randomKey: async () => hex('7'),
    read: () => device.record, write: record => { device.record = record; },
    subscription: () => device.subscription,
    async post(path, secret, body) {
      assert.equal(secret, device.subscription.management);
      calls.push(path);
      if (device.offline) throw Error();
      if (path === 'call-enroll') assert.deepEqual(body, apple ? { route, voip: hex('e'), ...proof } : { route });
      return Response.json({ expires: device.expires, callRoute: hex('2'), trigger: hex('3') });
    },
  });
  return Object.assign(device, { engine, control, account, sync: enable => control.sync(account, enable) });
}

test('Apple enrollment needs explicit permission and binds the native proof to the confirmed route', async () => {
  const d = phone(true);
  assert.equal(supportsRinging({ ...d.engine, ringProof: undefined }, true), false);
  await d.sync();
  assert.deepEqual(d.calls, []);
  await d.sync(true);
  assert.deepEqual(d.calls, ['permission', 'listen', 'call-bind', 'call-enroll', 'register']);
  assert.deepEqual(d.config, { owner: d.owner, pairing: d.pairing, expiresAt: d.expires, token: hex('e'), credential: 'ring1.' + hex('7') });
  assert.deepEqual(d.registered, { action: 'register', route: d.route, callRoute: hex('2'), trigger: hex('3'),
    expires: d.expires, credential: d.config.credential });
  d.expires += 15 * 86_400_000;
  await d.sync();
  assert.deepEqual(d.calls.slice(5), ['call-renew', 'register']);
  assert.equal(d.config.expiresAt, d.expires);
  d.subscription.route = hex('1');
  await d.sync();
  assert.equal(d.config, undefined);
  assert.equal(d.record, undefined);
  assert.equal(d.calls.at(-1), 'disable');
});

test('an Android opt-out wins over a late native credential restore', async () => {
  const d = phone();
  await d.sync(true);
  d.config = { available: true, active: false };
  const configure = d.engine.ringConfigure;
  d.engine.ringConfigure = async json => {
    await d.control.clearLocal();
    return configure(json);
  };
  await assert.rejects(d.sync());
  assert.equal(d.config, undefined);
  assert.equal(d.record.grant, undefined);
});

test('Android opt-out removes local authority offline and retries both revocations without re-enrolling', async () => {
  const d = phone();
  await d.sync(true);
  assert.deepEqual(d.calls, ['permission', 'call-enroll', 'register']);
  assert.equal('token' in d.config, false);
  d.offline = true;
  await assert.rejects(d.control.remove(d.account));
  assert.equal(d.config, undefined);
  assert.deepEqual(d.record, { pairing: d.pairing, route: d.route });
  d.offline = false;
  await d.sync();
  assert.equal(d.record, undefined);
  assert.deepEqual(d.calls.slice(-2), ['disable', 'call-unbind']);
});

test('logout invalidates a late node approval and a failed proof cannot fall back to ordinary push', async () => {
  const d = phone();
  const gate = Promise.withResolvers();
  d.hold = gate.promise;
  const enrolling = d.sync(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(d.calls.at(-1), 'register');
  await d.control.clearLocal();
  gate.resolve();
  await assert.rejects(enrolling);
  assert.equal(d.config, undefined);
  assert.deepEqual(d.calls.slice(-2), ['disable', 'call-unbind']);
  const apple = phone(true);
  apple.engine.ringProof = async () => '';
  await assert.rejects(apple.sync(true));
  assert.equal(apple.calls.includes('call-enroll'), false);
  assert.equal(apple.record, undefined);
});
