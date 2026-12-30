import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';
import { withGroupCalls } from '../groupCalls.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const incoming = id => ({
  id, peer: 'other', direction: 'incoming', state: 'ringing', ringing: false,
  signal: null, expiresAt: Date.now() + 30000,
});

function client(t, { native = false, group = false, legacy = false, receipt, offer } = {}) {
  const cues = [], sent = [];
  const page = { version: 1, peers: ['other'], active: null, history: [], missed: 0, seen: 0 };
  if (!legacy) page.callsRingback = 1;
  let view, revision = 0;
  const engine = {
    voiceRingOffer: offer,
    voicePermission: async () => true,
    voiceTone: async (_, cue) => { cues.push(cue); return true; },
    ...(native && {
      incomingCallsSupported: true,
      ringStatus: async () => JSON.stringify({ state: 'ringing', active: true, callId: 'call' }),
      ringPresent: assert.fail, ringAction: assert.fail,
    }),
  };
  const bind = {
    engine, approved: peer => peer === 'other', uuid: () => 'call',
    publish: actions => { view = actions; }, failed: assert.fail,
    request: async command => {
      if (command.action !== 'sync') sent.push(command);
      if (command.action === 'invite') {
        page.active = { ...incoming(command.id), direction: 'outgoing' };
        if (legacy) delete page.active.ringing;
      }
      if (command.action === 'ringing' && receipt) await receipt;
      if (command.action === 'cancel' || command.action === 'decline') page.active = null;
      return structuredClone(page);
    },
  };
  if (group) {
    engine.groupVoiceSupported = true;
    for (const name of ['Open', 'Lease', 'Offer', 'Connect', 'Admit', 'Revoke', 'Alive', 'Mute', 'Close'])
      engine['group' + name] = assert.fail;
  }
  const calls = withGroupCalls(createCalls, bind, {
    engine, self: 'me', supported: () => true,
    roster: () => ['me', 'other', 'third'].map(id => ({ id })),
    request: async () => ({
      version: 1, history: [], seen: 0, missed: 0,
      active: { id: 'room', group: 'group:me:chat', starter: 'other', state: 'invited',
        joining: [], members: ['other'], expiresAt: Date.now() + 30000 },
    }),
  });
  t.after(() => calls.dispose());
  return {
    page, cues, sent, get view() { return view; },
    async sync() { calls.wake(++revision); await settle(); },
  };
}

test('the caller hears ringback only after a receiving device presents this invitation', async t => {
  const caller = client(t), receiver = client(t);
  await caller.sync();
  caller.view.start('other', 'voice');
  await settle();
  receiver.page.active = incoming(caller.view.current.id);
  await receiver.sync();
  await caller.sync();
  assert.equal(caller.view.current.phase, 'calling');
  assert.deepEqual(caller.cues, ['connecting']);
  assert.equal(receiver.view.current.phase, 'incoming');
  assert.deepEqual(receiver.sent, []);

  const { id } = receiver.view.current;
  receiver.view.presented(id);
  receiver.view.presented(id);
  await settle();
  await receiver.sync();
  receiver.view.presented(id);
  await settle();
  assert.deepEqual(receiver.sent, [{ action: 'ringing', id }]);

  caller.page.active.ringing = true;
  await caller.sync();
  await caller.sync();
  assert.equal(caller.view.current.phase, 'ringing');
  assert.deepEqual(caller.cues, ['connecting', 'ringback']);
});

test('a caller can cancel before any device has rung', async t => {
  const caller = client(t);
  await caller.sync();
  caller.view.start('other', 'voice');
  await settle();
  caller.view.presented?.('call');
  caller.view.end('call');
  await settle();
  assert.deepEqual(caller.sent.map(c => c.action), ['invite', 'cancel']);
  assert.equal(caller.view.current, undefined);
  assert.ok(!caller.cues.includes('ringback'));
});

test('late presentation callbacks cannot acknowledge a redial, expired invite or sibling answer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = client(t);
  d.page.active = incoming('first');
  await d.sync();
  const old = d.view;
  d.page.active = incoming('second');
  await d.sync();
  old.presented?.('first');
  d.view.presented?.('first');
  await settle();
  t.mock.timers.tick(30001);
  d.view.presented?.('second');
  await settle();
  d.page.active = incoming('third');
  await d.sync();
  const last = d.view;
  d.page.active = null;
  await d.sync();
  last.presented?.('third');
  await settle();
  assert.deepEqual(d.sent, []);
});

test('a system-owned or group invitation cannot send a manual one-to-one ring acknowledgement', async t => {
  const system = client(t, { native: true });
  system.page.active = { ...incoming('call'), ringEvent: 'ticket' };
  await system.sync();
  assert.equal(system.view.current, undefined);
  system.view.presented?.('call');
  const group = client(t, { group: true });
  await group.sync();
  assert.equal(group.view.current.id, 'room');
  group.view.presented?.('room');
  await settle();
  assert.deepEqual(system.sent, []);
  assert.deepEqual(group.sent, []);
});

test('a delayed, failed receipt cannot block decline or cause a duplicate request', async t => {
  const { promise, reject } = Promise.withResolvers();
  const d = client(t, { receipt: promise });
  d.page.active = incoming('call');
  await d.sync();
  d.view.presented('call');
  d.view.presented('call');
  await settle();
  d.view.end('call');
  await settle();
  assert.deepEqual(d.sent.map(c => c.action), ['ringing', 'decline']);
  assert.equal(d.view.current, undefined);
  reject(new Error('receipt unavailable'));
  await settle();
  assert.equal(d.view.current, undefined);
});

test('a legacy home keeps callers in Calling without sending new commands or playing ringback', async t => {
  const caller = client(t, { legacy: true });
  await caller.sync();
  caller.view.start('other', 'voice');
  await settle();
  await caller.sync();
  assert.equal(caller.view.current.phase, 'calling');
  assert.deepEqual(caller.cues, ['connecting']);

  const receiver = client(t, { legacy: true });
  receiver.page.active = incoming('call');
  delete receiver.page.active.ringing;
  await receiver.sync();
  assert.equal(receiver.view.current.phase, 'incoming');
  receiver.view.presented?.('call');
  await settle();
  assert.deepEqual(receiver.sent, []);
});

test('one Mac alert per invitation retains the media type and original deadline', async t => {
  const reports = [];
  const d = client(t, { offer: async (...args) => { reports.push(args); return true; } });
  const a = incoming('a');
  const b = { ...incoming('b'), mode: 'video' };
  for (const active of [a, b]) {
    d.page.active = active;
    await d.sync();
    await d.sync();
    d.page.active = null;
    await d.sync();
  }
  assert.deepEqual(reports, [['a', a.expiresAt, false], ['b', b.expiresAt, true]]);
  assert.deepEqual(d.cues, ['stop', 'stop']);
});
