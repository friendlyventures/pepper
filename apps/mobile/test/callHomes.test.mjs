import test from 'node:test';
import assert from 'node:assert/strict';
import { startHomeTrials } from '../callHomes.ts';

const key = n => String(n).repeat(64);
const caller = key(1), callee = key(2), first = key(3), second = key(4);
const local = { leg: key(5), media: key(6) }, remote = { leg: key(7), media: key(8) };
const candidate = { host: caller, listener: first };
const id = 'accepted';
const settle = () => new Promise(resolve => setImmediate(resolve));

function trial(options = {}) {
  const commands = [], ops = [];
  let route = 0;
  const context = startHomeTrials({
    id, self: callee, peer: caller, caller: false, valid: () => true,
    async control(raw) {
      const op = JSON.parse(raw);
      ops.push(op);
      return JSON.stringify(op.op === 'prepare' ? local : op.op === 'status' ? { route } : { ok: true });
    },
    async request(command) {
      commands.push(command);
      if (command.action === 'homes') return { version: 1, homes: options.homes ?? [candidate] };
      if (command.action === 'offerHome') return { version: 1, ...candidate, peer: remote };
      if (command.action === 'releaseHome') return { version: 1 };
      return options.grant ?? {
        version: 1, ...candidate, ready: true, addresses: ['192.0.2.1:4567'], ttlMs: 15000,
      };
    },
  });
  return { ...context, commands, ops, select: n => { route = n; } };
}

test('bind the grant to caller order, renew the lease and stop forwarding on hangup', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const a = trial();
  await settle();
  assert.deepEqual(a.commands[2], {
    action: 'home', id, ...candidate, generation: 1, caller: remote, callee: local,
  });
  assert.deepEqual(a.ops[1], {
    op: 'allow', slot: 1, generation: 1, listener: first, peer: remote,
    addresses: ['192.0.2.1:4567'], ttlMs: 15000,
  });
  assert.equal(await a.route(), 'direct');
  a.select(1);
  assert.equal(await a.route(), 'peerHome');
  a.select(2);
  assert.equal(await a.route(), undefined);
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(a.commands[3], a.commands[2]);
  a.stop();
  await settle();
  assert.equal(a.commands.at(-1).action, 'releaseHome');
  assert.equal(a.ops.at(-1).op, 'revoke');
  t.mock.timers.tick(20000);
  await settle();
  assert.equal(a.commands.length, 5);
});

test('a temporary peer lookup failure can recover without reopening a released grant', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const homes = [];
  const a = trial({ homes });
  await settle();
  homes.push(candidate);
  t.mock.timers.tick(5100);
  await settle();
  assert.equal(a.ops.at(-1).op, 'allow');
  a.stop();
  t.mock.timers.tick(20000);
  await settle();
  assert.equal(a.commands.filter(c => c.action === 'homes').length, 2);
  assert.equal(a.ops.at(-1).op, 'revoke');
});

test('an untrusted host, swapped listener or delayed grant cannot activate forwarding', async () => {
  const unknown = trial({ homes: [{ host: key(9), listener: first }] });
  await settle();
  assert.deepEqual(unknown.ops, []);
  const grant = { version: 1, ...candidate, ready: true, addresses: ['192.0.2.1:4567'], ttlMs: 15000 };
  const swapped = trial({ grant: { ...grant, listener: second } });
  await settle();
  assert.deepEqual(swapped.ops.map(op => op.op), ['prepare', 'revoke']);
  const pending = Promise.withResolvers();
  const closed = trial({ grant: pending.promise });
  await settle();
  closed.stop();
  pending.resolve(grant);
  await settle();
  assert.deepEqual(closed.ops.map(op => op.op), ['prepare', 'revoke']);
  assert.equal(closed.commands.at(-1).action, 'releaseHome');
});
