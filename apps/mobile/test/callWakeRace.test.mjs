import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const idle = { active: false, state: 'idle', pairing: 'paired' };
const invite = (id, system = true) => ({
  id, peer: 'peer', direction: 'incoming', state: 'ringing', signal: null,
  expiresAt: Date.now() + 30000, ...(system && { ringEvent: 'ticket-' + id }),
});

// Capture each owner response at request time. A native change can force
// another read before the mailbox publishes its new callsRevision.
function phone(t, { permission, status, prepareAudio } = {}) {
  const reports = [], tones = [], actions = [], failures = [], opened = [], pickers = [];
  let view, hold, checks = 0, reads = 0;
  const page = { version: 1, active: invite('a'), peers: [], history: [], missed: 0, seen: 0, callsRevision: 1 };
  const calls = createCalls({
    approved: peer => peer === 'peer', mediaVersion: () => 1,
    prepareAudio, uuid: () => 'outgoing',
    publish: next => { view = next; },
    failed: message => failures.push(message),
    request: async command => {
      if (command.action === 'sync') reads++;
      else {
        actions.push([command.action, command.id]);
        if (command.action === 'invite' && !page.active)
          page.active = { ...invite(command.id, false), direction: 'outgoing' };
        if (command.id !== page.active?.id) throw Error('Call already gone');
        if (command.action === 'end' && page.active.state !== 'connected') throw Error('Still ringing');
        if (command.action === 'accept') page.active.state = 'connected';
        if (command.action === 'screen') page.active.screen = command.enabled;
        if (['end', 'decline'].includes(command.action)) page.active = null;
      }
      const reply = structuredClone(page);
      await hold;
      return reply;
    },
    engine: {
      incomingCallsSupported: true,
      ringStatus: async () => { checks++; return JSON.stringify(await (status?.() ?? idle)); },
      ringPresent: async event => { reports.push(event); return true; },
      ringAction: assert.fail,
      voiceTone: async (id, cue) => { tones.push([id, cue]); return true; },
      voicePermission: async () => permission ?? true,
      voiceOpen: async id => { opened.push(id); return 'local'; },
      screenSendSupported: true,
      voiceOpenMedia: async id => { opened.push(id); return 'media'; },
      voiceConnect: async () => true,
      voiceMute: async () => true,
      voiceVisualStatus: async () => ({ ready: true, generation: 1, local: 'off', remote: 'off' }),
      voiceScreen: async (id, enabled) => { if (enabled) pickers.push(id); return true; },
      voiceClose: async () => {},
    },
  });
  t.after(() => calls.dispose());
  return {
    calls, page, reports, tones, actions, failures, opened, pickers,
    get view() { return view; }, get checks() { return checks; }, get reads() { return reads; },
    wake: async (revision = 1) => { calls.wake(revision, true); await settle(); },
    hold() {
      const gate = Promise.withResolvers();
      hold = gate.promise;
      return async () => {
        if (hold === gate.promise) hold = undefined;
        gate.resolve();
        await settle();
      };
    },
  };
}

test('forced foreground refresh supersedes an older invitation before the mailbox catches up', async t => {
  for (const next of [null, invite('b')]) {
    const d = phone(t);
    const release = d.hold();
    await d.wake();
    d.page.active = next;
    d.page.callsRevision++;
    await d.wake();
    await release();
    assert.deepEqual(d.reports, next ? ['ticket-b'] : []);
    assert.deepEqual(d.tones, []);
    assert.equal(d.view.busy, !!next);
  }
});

test('a late idle OS reply cannot ring a canceled call while a forced read is pending', async t => {
  for (const answer of [idle, { ...idle, pairing: undefined }]) {
    const check = Promise.withResolvers();
    const d = phone(t, { status: () => check.promise });
    await d.wake();
    assert.equal(d.checks, 1);
    const release = d.hold();
    d.page.active = null;
    d.page.callsRevision++;
    await d.wake();
    check.resolve(answer);
    await settle();
    await release();
    assert.deepEqual(d.reports, []);
    assert.deepEqual(d.tones, []);
    assert.equal(d.view.busy, false);
  }
});

test('successive duplicate native hints cannot starve an unchanged, confirmed invitation', async t => {
  const d = phone(t);
  let release = d.hold();
  await d.wake();
  for (let i = 0; i < 6; i++) {
    await d.wake();
    const next = d.hold();
    await release();
    release = next;
  }
  assert.deepEqual(d.reports, ['ticket-a']);
  await release();
  assert.deepEqual(d.reports, ['ticket-a']);
});

test('a sibling answer or redial supersedes local mic consent before accept leaves the queue', async t => {
  for (const next of [null, invite('b', false)]) {
    const mic = Promise.withResolvers();
    const d = phone(t, { permission: mic.promise });
    d.page.active = invite('a', false);
    await d.wake();
    d.view.answer('a', 'voice');
    d.page.callsRevision++;
    d.page.active = next;
    const release = d.hold();
    await d.wake(2);
    mic.resolve(true);
    await settle();
    await release();
    assert.deepEqual(d.actions, []);
    assert.deepEqual(d.opened, []);
    assert.deepEqual(d.failures, []);
    assert.equal(d.view.current?.id, next?.id);
    assert.equal(d.view.busy, !!next);
  }
});

test('a stale idle native read cannot hide a subsequently confirmed system answer', async t => {
  const old = Promise.withResolvers();
  let status = old.promise;
  const d = phone(t, { status: () => status });
  Object.assign(d.page.active, { state: 'connected', answeredAt: Date.now() });
  await d.wake();
  status = { state: 'connected', active: true, muted: false, callId: 'a' };
  await d.wake();
  assert.equal(d.view.current?.phase, 'active');
  old.resolve(idle);
  await settle();
  assert.equal(d.view.current?.phase, 'active');
  assert.equal(d.view.current.id, 'a');
});

test('a permission grant waits behind a second, coalesced wake before dispatching accept', async t => {
  for (const redial of [true, false]) {
    const mic = Promise.withResolvers();
    const d = phone(t, { permission: mic.promise });
    d.page.active = invite('a', false);
    await d.wake();
    d.view.answer('a', 'voice');
    const release = d.hold();
    await d.wake();
    if (redial) d.page.active = invite('b', false);
    d.page.callsRevision++;
    await d.wake(2);
    mic.resolve(true);
    await settle();
    await release();
    assert.deepEqual(d.actions.filter(([action]) => action !== 'signal'), redial ? [] : [['accept', 'a']]);
    assert.deepEqual(d.failures, []);
    assert.deepEqual(d.opened, redial ? [] : ['a']);
    assert.equal(d.view.current?.id, redial ? 'b' : 'a');
  }
});

test('a newer owner wake invalidates a pending presenter grant until the call is confirmed', async t => {
  for (const redial of [true, false]) {
    const d = phone(t);
    d.page.active = { ...invite('a', false), peerMedia: { screenReceive: true } };
    await d.wake();
    d.page.active.signal = { generation: 1, data: 'remote' };
    d.view.answer('a', 'voice');
    await settle();
    assert.equal(d.view.current.phase, 'active');
    const first = d.view;
    const release = d.hold();
    first.screen('a', true);
    await settle();
    assert.equal(d.page.active.screen, true);
    if (redial) d.page.active = invite('b', false);
    d.page.callsRevision++;
    await d.wake(2);
    const confirm = d.hold();
    await release();
    assert.deepEqual(d.pickers, []);
    await confirm();
    assert.deepEqual(d.pickers, redial ? [] : ['a']);
    assert.equal(d.view.current?.id, redial ? 'b' : 'a');
    assert.deepEqual(d.failures, []);
  }
});

test('forced hints during every two-second read cannot starve a confirmed answer or invitation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  for (const incoming of [true, false]) {
    const d = phone(t);
    d.page.active = incoming ? invite('a', false) : null;
    d.page.peers = ['peer'];
    await d.wake();
    const first = d.hold();
    await d.wake();
    if (incoming) d.view.answer('a', 'voice');
    else d.view.start('peer', 'voice');
    await d.wake();
    const second = d.hold();
    t.mock.timers.tick(2000);
    await first();
    assert.deepEqual(d.actions, []);
    await d.wake();
    const third = d.hold();
    t.mock.timers.tick(2000);
    await second();
    assert.deepEqual(d.actions, [incoming ? ['accept', 'a'] : ['invite', 'outgoing']]);
    await third();
    assert.deepEqual(d.failures, []);
  }
});

test('an invitation expiring during a third slow owner read cannot be answered', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = phone(t);
  d.page.active = invite('a', false);
  await d.wake();
  const first = d.hold();
  await d.wake();
  d.view.answer('a', 'voice');
  await d.wake();
  const second = d.hold();
  await first();
  // A genuinely newer calls revision must still be reconciled.
  d.page.callsRevision++;
  await d.wake(2);
  const third = d.hold();
  await second();
  assert.equal(d.reads, 4);
  t.mock.timers.tick(30001);
  await third();
  assert.deepEqual(d.actions, []);
  assert.deepEqual(d.failures, []);
  assert.deepEqual(d.opened, []);
  assert.equal(d.view.busy, false);
});

test('quick hangup declines an unsent answer and ends an already submitted one without opening audio', async t => {
  for (const sent of [false, true]) {
    const d = phone(t);
    d.page.active = invite('a', false);
    await d.wake();
    const release = d.hold();
    if (!sent) await d.wake();
    d.view.answer('a', 'voice');
    await settle();
    assert.equal(d.view.current.phase, 'connecting');
    d.view.end('a');
    await release();
    assert.deepEqual(d.actions, sent ? [['accept', 'a'], ['end', 'a']] : [['decline', 'a']]);
    assert.deepEqual(d.opened, []);
    assert.deepEqual(d.failures, []);
    assert.equal(d.view.busy, false);
  }
});

test('an incoming call supersedes pending audio setup for an outgoing voice invitation', async t => {
  for (const system of [false, true]) {
    const setup = Promise.withResolvers();
    const status = () => system ? { state: 'ringing', active: true, callId: 'a' } : { ...idle, pairing: undefined };
    const d = phone(t, { status, prepareAudio: () => setup.promise });
    d.page.active = null;
    d.page.peers = ['peer'];
    d.page.callsRingback = 1;
    await d.wake();
    d.view.start('peer', 'voice');
    await settle();
    assert.equal(d.view.audioClaimed, true);
    d.page.active = invite('a');
    await d.wake(2);
    if (!system) {
      assert.equal(d.view.current?.phase, 'incoming');
      assert.deepEqual(d.tones, [['a', 'incoming']]);
      d.view.presented('a');
    }
    d.page.active = null;
    await d.wake(3);
    setup.resolve();
    await settle();
    assert.deepEqual(d.actions, system ? [] : [['ringing', 'a']]);
    assert.deepEqual(d.failures, []);
    assert.equal(d.view.busy, false);
  }
});

test('a share button from the previous call cannot present on a same-contact redial', async t => {
  const d = phone(t);
  async function answer(id, revision) {
    d.page.active = { ...invite(id, false), peerMedia: { screenReceive: true } };
    await d.wake(revision);
    d.page.active.signal = { generation: 1, data: 'remote' };
    d.view.answer(id, 'voice');
    await settle();
    assert.equal(d.view.current.phase, 'active');
  }
  await answer('a', 1);
  const first = d.view;
  first.end('a');
  await settle();
  await answer('b', 2);
  first.screen('a', true);
  await settle();
  assert.deepEqual(d.pickers, []);
  assert.equal(d.view.current.id, 'b');
  d.view.screen('b', true);
  await settle();
  assert.deepEqual(d.pickers, ['b']);
});

test('a queued outgoing voice invitation yields to a committed incoming call, including a coalesced wake', async t => {
  for (const scenario of ['incoming', 'coalesced', 'available']) {
    const mic = Promise.withResolvers();
    const d = phone(t, { permission: mic.promise });
    d.page.active = null;
    d.page.peers = ['peer'];
    await d.wake();
    d.view.start('peer', 'voice');
    const release = d.hold();
    if (scenario !== 'incoming') await d.wake();
    if (scenario !== 'available') d.page.active = invite('a', false);
    d.page.callsRevision++;
    await d.wake(2);
    mic.resolve(true);
    await settle();
    assert.deepEqual(d.actions, []);
    await release();
    assert.deepEqual(d.actions, scenario === 'available' ? [['invite', 'outgoing']] : []);
    assert.equal(d.view.current?.id, scenario === 'available' ? 'outgoing' : 'a');
    assert.deepEqual(d.pickers, []);
    assert.deepEqual(d.failures, []);
  }
});
