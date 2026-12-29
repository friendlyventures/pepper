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

function fixture(active = null, missed = 0) {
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
    publish: a => { view = a; }, failed: assert.fail,
    request: async () => ({ version: 1, peers: ['bob'], history: [], active: null, missed: 0, seen: 0 }),
  }, {
    engine, self: 'alice', roster: () => roster, supported: () => true,
    request: async command => {
      requests.push(command);
      if (command.op === 'start') active = room;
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
  assert.deepEqual(d.actions, []);
  d.view.privacy.continue();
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

test('an expired group invitation cannot start audio through an old confirmation', async () => {
  const d = fixture({ ...room, starter: 'bob', state: 'invited', edges: [], joining: ['bob'] });
  await d.wake();
  d.view.answer('call', 'voice');
  const prompt = d.view.privacy;
  assert.match(prompt.message, /bob and carol/);
  await d.wake(null);
  prompt.continue();
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.actions, []);
  d.calls.dispose();
});
