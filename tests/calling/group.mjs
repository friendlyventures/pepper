// Three call controllers, each paired with its own native test process.
// The Rust runner owns authenticated requests. Native audio never crosses JS.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCalls } from '../../apps/mobile/callSession.ts';
import { withGroupCalls } from '../../apps/mobile/groupCalls.ts';

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const { ids, id, group, rosters } = await read();
const [A, B, C, sibling] = [0, 1, 2, 3];
let serial = Promise.resolve();
function owner(device, cmd, denied = false) {
  serial = serial.then(() => {
    console.log('VOICE ' + JSON.stringify({ device, cmd, denied }));
    return read();
  });
  return serial;
}

const workers = [];
const faults = [];
function audio(index) {
  const child = spawn(process.env.PEPPER_TEST_VOICE_BIN,
    ['--ignored', '--exact', 'voice::tests::mesh_tests::controller::device', '--nocapture'],
    { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, PEPPER_TEST_MESH_MEMBER: String(index) } });
  workers.push(child);
  const exit = once(child, 'exit');
  const output = createInterface({ input: child.stdout });
  const replies = output[Symbol.asyncIterator]();
  let queue = Promise.resolve();
  return (...command) => {
    queue = queue.then(async () => {
      const op = command[0];
      if (op !== 'open') child.stdin.write(JSON.stringify(command) + '\n');
      if (op === 'close') {
        for await (const line of replies) {
          if (line.startsWith('REPORT ')) console.error(line);
        }
        assert.equal((await exit)[0], 0);
        return true;
      }
      for (;;) {
        const { done, value } = await replies.next();
        assert(!done, 'audio worker stopped during ' + op);
        if (value.startsWith('MESH ')) return JSON.parse(value.slice(5));
      }
    });
    return queue;
  };
}

async function device(index) {
  const ready = await owner(index, { action: 'sync' });
  const state = { index, prompts: 0, admissions: [], leases: 0, syncs: 0, signals: [], closed: false };
  function run(key, ...cmd) {
    assert.equal(key, id);
    return state.audio(...cmd);
  }
  const engine = {
    groupVoiceSupported: true,
    async voicePermission() { assert.equal(state.prompts, 1); return true; },
    groupOpen(key) {
      assert(!state.audio);
      state.audio = audio(index);
      return run(key, 'open');
    },
    async groupLease(key, budget) {
      assert.equal(key, id);
      assert(budget > 0 && budget <= 45000);
      state.leases++;
      return true;
    },
    groupOffer: (key, ...args) => run(key, 'offer', ...args),
    groupConnect: (key, ...args) => run(key, 'connect', ...args),
    groupAdmit(key, first, second, muted) {
      assert(state.leases > 0);
      state.admissions.push([first, second].filter(Boolean));
      return run(key, 'admit', first, second, muted);
    },
    groupRevoke: (key, ...args) => run(key, 'revoke', ...args),
    groupAlive: (key, ...args) => run(key, 'alive', ...args),
    groupMute: (key, value) => run(key, 'mute', value),
    async groupClose(key) { state.closed = await run(key, 'close'); return state.closed; },
  };
  state.session = withGroupCalls(createCalls, {
    engine, ownerURL: 'iroh://' + ids[index], uuid: () => id,
    approved: peer => ids.includes(peer),
    publish: view => { state.view = view; },
    failed: reason => faults.push(reason),
    request: cmd => owner(index, cmd),
  }, {
    engine, self: ids[index],
    supported: () => ready.callsGroupVoice === 1,
    roster: key => key === group ? rosters[index] : undefined,
    async request(cmd) {
      const result = await owner(index, cmd);
      if (cmd.op === 'sync') state.syncs++;
      if (cmd.op === 'signal') state.signals.push(cmd.edge);
      if (cmd.op === 'failed') faults.push('edge transport failed');
      state.room = result.active;
      return result;
    },
  });
  return state;
}

// Read real owner revisions. Withhold only selected clients' sync during
// the delayed-join case. No fabricated roster, signals or readiness flags.
async function until(label, clients, condition) {
  const end = performance.now() + 7000;
  while (!condition()) {
    if (performance.now() > end) {
      console.error(label, clients.map(d => [d.index, d.view?.current?.phase, d.room?.state,
        d.syncs, d.leases, d.signals.length, d.admissions.length]));
      assert.fail('timed out waiting for ' + label);
    }
    for (const d of clients) {
      d.session.wake(await owner(d.index, 'revision'));
      d.session.tick();
    }
    await sleep(75);
  }
}

function confirm(d) {
  const prompt = d.view.privacy;
  assert.equal(prompt.peer, group);
  assert.equal(prompt.incoming, d.index !== A);
  assert(!d.audio);
  d.prompts++;
  prompt.continue();
}

function active(d, count) {
  const call = d.view.current;
  return call?.id === id && call.phase === 'active' && call.route === 'direct' &&
    call.room.members.length === count;
}

async function sample(phase, clients) {
  const mixes = await Promise.all(clients.map(d => d.audio('sample', phase)));
  console.error(phase, 'complete mixes out of 50', mixes);
}

async function exercise() {
  const [a, b] = await Promise.all([device(A), device(B)]);
  const pair = [a, b];
  await until('two devices', pair, () => pair.every(d => d.syncs && d.view));
  const before = a.syncs;
  const unwatch = a.view.observe(group);
  await until('missing device', pair, () => a.syncs > before);
  assert(!a.view.canGroupCall(group));
  a.view.start(group, 'voice');
  assert(!a.view.privacy && !a.audio);
  unwatch();

  const c = await device(C);
  const all = [...pair, c];
  await until('third device', all, () => c.syncs && c.view);
  const sync = { action: 'group', op: 'sync' };
  await owner(sibling, sync);
  a.view.observe(group);
  await until('eligible group', all, () => a.view.canGroupCall(group));
  a.view.start(group, 'video');
  assert(!a.view.privacy);
  a.view.start(group, 'voice');
  confirm(a);
  await until('ringing', all, () => [b, c].every(d => d.view.current?.phase === 'incoming'));
  assert(!c.audio && !b.audio && !a.signals.length);
  assert.equal((await owner(sibling, sync)).active, null);
  await owner(sibling, { action: 'group', op: 'join', id }, true);
  b.view.answer(id, 'voice');
  confirm(b);
  await until('original pair', all, () => pair.every(d => active(d, 2)));
  const edge = a.admissions[0][0];
  assert.deepEqual(b.admissions, [[edge]]);
  const started = pair.map(d => d.view.current.connectedAt);
  await Promise.all(pair.map(d => d.audio('audio')));
  await sample('pair', pair);
  assert.equal(c.room.state, 'invited');
  assert.deepEqual(c.room.edges, []);
  assert(!c.audio);

  c.view.answer(id, 'voice');
  confirm(c);
  await until('one new edge', [a, c], () => c.room?.edges.some(e => e.peer === ids[A] && e.ready));
  assert.equal(c.room.state, 'joining');
  assert.equal(c.room.members.length, 2);
  assert(pair.every(d => active(d, 2)));
  assert(!c.admissions.length && b.signals.length === 1);
  await c.audio('audio');
  await sample('pending', all);

  await until('unanimous admission', all, () => all.every(d => active(d, 3)));
  assert.equal(new Set(all.flatMap(d => d.signals)).size, 3);
  assert(pair.every(d => d.admissions.at(-1).includes(edge)));
  await sample('all', all);
  b.view.mute(id, true);
  await sample('muted', all);
  b.view.mute(id, false);
  await sample('resumed', all);

  c.view.end(id);
  await until('original pair restored', all, () => c.closed && pair.every(d => active(d, 2)));
  assert.deepEqual(pair.map(d => d.view.current.connectedAt), started);
  for (const d of pair) {
    assert.deepEqual(d.admissions.at(-1), [edge]);
    assert.equal(d.signals.length, 2);
  }
  await sample('left', pair);
  b.view.end(id);
  await until('completed history', all, () => all.every(d => d.closed && !d.view.current &&
    d.view.history.some(entry => entry.id === id && entry.peer === group && entry.outcome === 'completed')));

  // Miss a second invitation. Opening Alice's combined history must clear
  // her other device's badge without affecting Carol or sending a message.
  const missed = randomUUID();
  await owner(B, { action: 'group', op: 'start', id: missed, group });
  await until('second invitation', [a, c], () => [a, c].every(d =>
    d.view.current?.id === missed && d.view.current.phase === 'incoming'));
  await owner(B, { action: 'group', op: 'leave', id: missed });
  await until('missed invitation', all, () => [a, c].every(d => d.view.missed === 1 &&
    d.view.history.some(row => row.id === missed && row.outcome === 'missed')));
  const prior = await owner(sibling, sync);
  assert.equal(prior.missed, 1);
  const revision = await owner(sibling, 'revision');
  a.view.openHistory();
  await until('mark history seen', [a], () => a.view.missed === 0);
  assert.notEqual(await owner(sibling, 'revision'), revision);
  const after = await owner(sibling, sync);
  assert.equal(after.seen, prior.history.find(row => row.id === missed).seq);
  assert.equal(after.missed, 0);
  assert.equal((await owner(C, sync)).missed, 1);
  assert.equal((await owner(B, sync)).missed, 0);
  a.view.closeHistory();
  for (const d of all) d.session.dispose();
  await serial;
  assert.deepEqual(faults, []);
}

try {
  await exercise();
  console.log('VOICE {"done":true}');
} finally {
  input.close();
  for (const child of workers) if (child.exitCode === null) child.kill();
}
