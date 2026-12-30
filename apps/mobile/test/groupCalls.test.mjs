import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalls } from '../callSession.ts';
import { withGroupCalls } from '../groupCalls.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const group = 'group:alice:trip';
const people = ['alice', 'bob', 'carol'].map(id => ({ id, name: id }));
const first = { id: 'ab', role: 'caller', peer: 'bob', ready: false, signal: null };
const signal = { generation: 1, data: 'remote' };
const room = { id: 'call', group, state: 'joining', starter: 'alice', members: [], joining: ['alice', 'bob'], edges: [first] };

function fixture(active = null, missed = 0, onStart = room, hooks = {}) {
  let view, revision = 0, roster = people;
  const actions = [], requests = [];
  const engine = {
    groupVoiceSupported: true,
    voicePermission: async () => { actions.push('permission'); return true; },
    groupOpen: async () => { actions.push('open'); return true; },
    groupLease: async (_, budget) => budget > 0 && budget <= 45000,
    groupOffer: async (_, slot, id) => { actions.push('offer ' + id); return 'local'; },
    groupConnect: async (_, slot, id) => { actions.push('connect ' + id); return true; },
    groupAdmit: async (_, a, b) => { actions.push('admit ' + a + b); return true; },
    groupRevoke: async (_, slot, id) => { actions.push('revoke ' + id); return true; },
    groupAlive: async () => true, groupMute: async () => true,
    groupClose: async () => { actions.push('close'); return true; },
  };
  const calls = withGroupCalls(createCalls, {
    approved: peer => peer === 'bob', uuid: () => 'call', engine,
    publish: a => { view = a; }, failed: hooks.failed ?? assert.fail,
    request: async () => ({ version: 1, peers: ['bob'], history: [], active: null, missed: 0, seen: 0 }),
  }, {
    engine, self: 'alice', roster: () => roster, supported: () => true,
    request: async command => {
      requests.push(command);
      if (hooks.wait) await hooks.wait(command);
      if (command.op === 'start') active = onStart;
      if (command.op === 'leave') active = null;
      if (command.op === 'seen' && command.through === 17) missed = 0;
      const history = missed && !command.after ? [{ id: 'old', seq: 17, group, starter: 'bob', startedAt: 1,
        joinedAt: null, endedAt: 2, outcome: 'missed' }] : [];
      return { version: 1, active: structuredClone(active), history, missed, seen: missed ? 0 : 17, eligible: command.probe };
    },
  });
  return { calls, engine, actions, requests, get view() { return view; },
    async wake(next = active) { active = next; calls.wake(++revision); await settle(); },
    removeMember() { roster = people.slice(0, 2); calls.tick(); },
  };
}

test('group voice only admits the confirmed pair and keeps it when a pending leg fails', async () => {
  const d = fixture();
  await d.wake();
  d.view.observe(group);
  await settle();
  assert.equal(d.view.canGroupCall(group), true);
  d.view.start(group, 'voice');
  assert.deepEqual(d.actions, ['permission']);
  await settle();
  assert.deepEqual(d.actions, ['permission', 'open', 'offer ab']);
  await d.wake({ ...room, edges: [{ ...first, signal }] });
  assert.equal(d.actions.at(-1), 'connect ab');
  assert.equal(d.requests.at(-1).op, 'ready');
  const pair = { ...room, state: 'connected', members: ['alice', 'bob'], joining: [], edges: [{ ...first, signal, ready: true }] };
  await d.wake(pair);
  assert.equal(d.view.current.phase, 'active');
  const pending = { ...first, id: 'ac', peer: 'carol', signal };
  d.engine.groupConnect = async () => false;
  await d.wake({ ...pair, edges: [...pair.edges, pending], joining: ['carol'] });
  await d.wake(pair);
  assert.deepEqual(d.actions.slice(4), ['admit ab', 'offer ac', 'revoke ac']);
  assert.equal(d.view.current.phase, 'active');
  d.removeMember();
  assert.equal(d.actions.at(-1), 'close');
  assert.equal(d.view.current, undefined);
  d.calls.dispose();
});

test('opening history acknowledges the group cursor once and preserves the missed row', async () => {
  const d = fixture(null, 1);
  await d.wake();
  assert.equal(d.view.missed, 1);
  d.view.openHistory();
  await settle();
  await d.wake();
  assert.deepEqual(d.requests.filter(r => r.op === 'seen'), [{ action: 'group', op: 'seen', through: 17 }]);
  assert.equal(d.view.missed, 0);
  assert.equal(d.view.history[0].outcome, 'missed');
  d.calls.dispose();
});

test('an expired group invitation cannot start audio through a stale Join action', async () => {
  const d = fixture({ ...room, starter: 'bob', state: 'invited', edges: [], joining: ['bob'] });
  await d.wake();
  const stale = d.view;
  await d.wake(null);
  stale.answer('call', 'voice');
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.actions, []);
  d.calls.dispose();
});

test('discovery cannot start on a waiting snapshot even if it carries an edge', async t => {
  const waiting = { ...room, state: 'waiting', joining: ['alice'], edges: [] };
  const d = fixture(null, 0, waiting);
  t.after(() => d.calls.dispose());
  await d.wake();
  d.view.observe(group);
  await settle();
  d.view.start(group, 'voice');
  await settle();
  assert.deepEqual(d.actions, ['permission', 'open']);
  // A stale edge while the owner still reports waiting is not authorization.
  await d.wake({ ...waiting, edges: [first], joining: ['alice', 'bob'] });
  assert.deepEqual(d.actions, ['permission', 'open', 'close']);
  assert.equal(d.view.current, undefined);
});

test('leaving during discovery cancels the pending address exchange', async t => {
  const d = fixture();
  t.after(() => d.calls.dispose());
  const offer = Promise.withResolvers();
  d.engine.groupOffer = async () => { d.actions.push('discover'); return offer.promise; };
  await d.wake();
  d.view.observe(group);
  await settle();
  d.view.start(group, 'voice');
  await settle();
  assert.equal(d.actions.at(-1), 'discover');
  d.view.end('call');
  offer.resolve('late');
  await settle();
  assert.ok(!d.requests.some(c => c.op === 'signal'));
});

test('delayed microphone consent cannot start a stale group call or join an expired invitation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  for (const incoming of [false, true]) {
    const d = fixture(incoming ? { ...room, starter: 'bob', state: 'invited', edges: [],
      joining: ['bob'], expiresAt: Date.now() + 1000 } : null);
    const pending = Promise.withResolvers();
    d.engine.voicePermission = () => pending.promise;
    await d.wake();
    d.view.observe(group);
    await settle();
    if (incoming) d.view.answer('call', 'voice');
    else d.view.start(group, 'voice');
    assert.equal(d.calls.pauseForPermission(), true);
    t.mock.timers.tick(incoming ? 1100 : 47000);
    d.calls.foreground();
    await settle();
    pending.resolve(true);
    await settle();
    assert.equal(d.actions.includes('open'), false);
    assert.equal(d.requests.some(c => c.op === 'start' || c.op === 'join'), false);
    assert.equal(d.view.busy, false);
    d.calls.dispose();
  }
});

test('a later sync cannot extend a group invitation past its original deadline', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = fixture({ ...room, starter: 'bob', state: 'invited', edges: [], joining: ['bob'], expiresAt: 101000 });
  await d.wake();
  const stale = d.view;
  assert.equal(stale.current.phase, 'incoming');
  t.mock.timers.tick(1001);
  d.calls.tick();
  assert.equal(d.view.current, undefined);
  stale.answer('call', 'voice');
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.actions, []);
  assert.ok(d.requests.every(c => c.op === 'sync'));
  d.calls.dispose();
});

test('a queued group start cannot outlive consent while waiting for a foreground sync', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const grant = Promise.withResolvers();
  const sync = Promise.withResolvers();
  const hooks = {};
  const d = fixture(null, 0, room, hooks);
  t.after(() => d.calls.dispose());
  d.engine.voicePermission = () => grant.promise;
  await d.wake();
  d.view.observe(group);
  await settle();
  d.view.start(group, 'voice');
  assert.equal(d.calls.pauseForPermission(), true);
  t.mock.timers.tick(29000);
  hooks.wait = command => command.op === 'sync' ? sync.promise : undefined;
  d.calls.foreground();
  await settle();
  grant.resolve(true);
  await settle();
  assert.ok(d.actions.includes('open'));
  t.mock.timers.tick(2000);
  sync.resolve();
  await settle();
  assert.ok(!d.requests.some(c => c.op === 'start'));
  assert.ok(d.actions.includes('close'));
  assert.equal(d.view.busy, false);
});

test('a failed start from a disposed account cannot alert the next account', async () => {
  const start = Promise.withResolvers();
  const failures = [];
  const d = fixture(null, 0, room, {
    wait: command => command.op === 'start' ? start.promise : undefined,
    failed: message => failures.push(message),
  });
  await d.wake();
  d.view.observe(group);
  await settle();
  d.view.start(group, 'voice');
  await settle();
  assert.equal(d.requests.at(-1).op, 'start');
  d.calls.dispose();
  start.reject(Error('Offline'));
  await settle();
  assert.deepEqual(failures, []);
});

test('only admitted group audio owns the output picker and a delayed choice cannot reopen a call', async () => {
  const d = fixture();
  let route = 'speaker', finish, count = 0;
  d.engine.voiceAudioRoute = async id => { assert.equal(id, 'call'); return route; };
  d.engine.voiceChooseAudioRoute = id => {
    assert.equal(id, 'call');
    count++;
    return new Promise(resolve => { finish = resolve; });
  };
  await d.wake();
  d.view.observe(group);
  await settle();
  d.view.start(group, 'voice');
  await settle();
  assert.equal(d.view.chooseAudioRoute, undefined);
  await d.wake({ ...room, edges: [{ ...first, signal }] });
  await d.wake({ ...room, state: 'connected', members: ['alice', 'bob'], joining: [],
    edges: [{ ...first, signal, ready: true }] });
  assert.equal(d.view.current.audioRoute, 'speaker');
  const choose = d.view.chooseAudioRoute;
  choose('other');
  choose('call');
  choose('call');
  assert.equal(count, 1);
  route = 'bluetooth';
  finish(true);
  await settle();
  assert.equal(d.view.current.audioRoute, 'bluetooth');
  await d.wake();
  assert.equal(d.view.current.audioRoute, 'bluetooth');
  choose('call');
  d.view.end('call');
  finish(true);
  await settle();
  choose('call');
  assert.equal(count, 2);
  assert.equal(d.view.current, undefined);
  d.calls.dispose();
});

test('one foreground invitation rings once, stopping before Join even when permission is denied', async t => {
  const invite = { ...room, starter: 'bob', state: 'invited', edges: [], joining: ['bob'], expiresAt: Date.now() + 20000 };
  const d = fixture(invite);
  t.after(() => d.calls.dispose());
  d.engine.voiceTone = async (id, cue) => { d.actions.push([id, cue]); return true; };
  d.engine.voicePermission = async () => { d.actions.push('permission'); return false; };
  await d.wake();
  await d.wake();
  assert.deepEqual(d.actions, [['call', 'incoming']]);
  d.view.answer('call', 'voice');
  await settle();
  await d.wake();
  assert.deepEqual(d.actions, [['call', 'incoming'], ['call', 'stop'], 'permission']);
  await d.wake({ ...invite, id: 'other' });
  d.calls.background();
  assert.deepEqual(d.actions.slice(3), [['other', 'incoming'], ['other', 'stop']]);
  d.calls.foreground();
  await d.wake();
  assert.equal(d.actions.length, 5);
  await d.wake({ ...invite, id: 'last' });
  await d.wake(null);
  assert.deepEqual(d.actions.slice(5), [['last', 'incoming'], ['last', 'stop']]);
  assert.ok(d.requests.every(request => request.op === 'sync'));
});
