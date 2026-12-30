import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

// Keep the owner's ringing deadline distinct from the media handshake.
// The peer can accept in the final seconds and still need time to dial.
async function lateAnswer(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const connect = Promise.withResolvers();
  const errors = [];
  let dialing = false;
  let view;
  const page = { version: 1, peers: ['bob'], history: [], seen: 0, missed: 0, active: null };
  const calls = createCalls({
    approved: peer => peer === 'bob', uuid: () => 'call', publish: next => { view = next; },
    failed: message => errors.push(message),
    async request(command) {
      if (command.action === 'invite') page.active = {
        id: 'call', peer: 'bob', direction: 'outgoing', state: 'ringing', ringing: true,
        startedAt: Date.now(), expiresAt: Date.now() + 30000, answeredAt: null, signal: null,
      };
      if (command.action === 'end') page.active = null;
      return structuredClone(page);
    },
    engine: {
      async voicePermission() { return true; },
      async voiceOpen() { return 'local'; },
      async voiceConnect() { dialing = true; return connect.promise; },
      async voiceMute() { return true; },
      async voiceClose() {},
    },
  });
  t.after(() => calls.dispose());
  calls.wake(1);
  await flush();
  view.start('bob', 'voice');
  await flush();
  assert.equal(view.current.phase, 'ringing');
  t.mock.timers.tick(26000);
  Object.assign(page.active, { state: 'connected', answeredAt: Date.now(),
    expiresAt: Date.now() + 45000, signal: { generation: 1, data: 'remote' } });
  calls.wake(2);
  await flush();
  assert.equal(view.current.phase, 'connecting');
  assert.ok(dialing);
  return { calls, connect, errors, get view() { return view; } };
}

test('a late but accepted answer gets a fresh setup window', async t => {
  const d = await lateAnswer(t);
  t.mock.timers.tick(5000);
  d.calls.tick();
  d.connect.resolve(true);
  await flush();
  assert.deepEqual(d.errors, []);
  assert.equal(d.view.current.phase, 'active');
});

test('repeat connected snapshots cannot extend the 30-second setup deadline', async t => {
  const d = await lateAnswer(t);
  t.mock.timers.tick(29000);
  d.calls.wake(3);
  await flush();
  d.calls.tick();
  assert.equal(d.view.current.phase, 'connecting');
  t.mock.timers.tick(1000);
  d.calls.tick();
  await flush();
  assert.deepEqual(d.errors, []);
  assert.equal(d.view.current.failure, 'Couldn’t connect');
  d.view.end('call');
  assert.equal(d.view.current, undefined);
  d.connect.resolve(true);
  await flush();
  assert.equal(d.view.current, undefined);
});
