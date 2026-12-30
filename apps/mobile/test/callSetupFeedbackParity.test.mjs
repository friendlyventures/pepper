import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

// Both controllers see a normal completed history entry after either sends
// end. Only the device that sent it knows why. Completing the other native
// dial later must neither resurrect that call nor produce a second notice.
function pair(t, unmute) {
  let active, seq = 0, rev = 0;
  const history = [];
  const ended = [];
  function device(me, peer, sibling = false) {
    const direction = me === 'a' ? 'outgoing' : 'incoming';
    const errors = [], cues = [];
    let view, dial;
    const controller = createCalls({
      approved: id => id === peer, uuid: () => 'call-' + ++seq,
      publish: next => { view = next; },
      failed: (message, retryPeer) => errors.push({ message, retryPeer }),
      async request(command) {
        switch (command.action) {
          case 'invite':
            active = { id: command.id, startedAt: Date.now(), answeredAt: null, signals: {} };
            break;
          case 'accept':
            active.answeredAt = Date.now();
            break;
          case 'signal':
            active.signals[me] = { generation: command.generation, data: command.data };
            break;
          case 'end':
            ended.push([me, command.id]);
            history.push({ id: active.id, seq, startedAt: active.startedAt, answeredAt: active.answeredAt,
              endedAt: Date.now(), outcome: 'completed' });
            active = null;
            break;
        }
        const answered = active?.answeredAt != null;
        return { version: 1, peers: [peer], seen: 0, missed: 0,
          history: history.filter(row => row.seq > (command.after ?? 0)).map(row => ({ ...row, peer, direction })),
          active: !active || (sibling && answered) ? null : {
            id: active.id, peer, direction, startedAt: active.startedAt, answeredAt: active.answeredAt,
            state: answered ? 'connected' : 'ringing', expiresAt: Date.now() + (answered ? 45000 : 30000),
            signal: active.signals[peer] ?? null,
          } };
      },
      engine: {
        async voiceTone(_, cue) { cues.push(cue); return true; },
        async voicePermission() { return true; },
        async voiceOpen() { return me; },
        async voiceConnect() { dial = Promise.withResolvers(); return dial.promise; },
        async voiceMute() { return unmute?.promise ?? true; },
        async voiceClose() {},
      },
    });
    t.after(() => controller.dispose());
    return { errors, cues, controller, get view() { return view; }, get dial() { return dial; } };
  }
  const a = device('a', 'b'), b = device('b', 'a'), sibling = device('b', 'a', true);
  async function sync() {
    ++rev;
    for (const d of [a, b, sibling]) d.controller.wake(rev);
    await flush();
  }
  async function answer() {
    await sync();
    a.view.start('b', 'voice');
    await flush();
    await sync();
    assert.equal(sibling.view.current.phase, 'incoming');
    b.view.answer(active.id, 'voice');
    await flush();
    await sync();
    await sync();
    assert.equal(sibling.view.current, undefined);
    for (const d of [a, b]) {
      assert.equal(d.view.current.phase, 'connecting');
      assert.ok(d.dial);
    }
    return active.id;
  }
  return { a, b, sibling, ended, sync, answer };
}

test('both devices explain interrupted setup once even when the other dial fails first', async t => {
  const { a, b, sibling, ended, sync, answer } = pair(t);
  for (const [i, first] of [b, a].entries()) {
    const id = await answer();
    first.dial.resolve(false);
    await flush();
    await sync();
    assert.deepEqual(ended.at(-1), [first === b ? 'b' : 'a', id]);
    assert.equal(ended.length, i + 1);
    for (const d of [a, b]) {
      assert.equal(d.view.current.failure, 'Couldn’t connect');
      assert.equal(d.view.history[0].id, id);
      assert.deepEqual(d.errors, []);
      assert.equal(d.cues.filter(c => c === 'busy').length, i + 1);
      d.view.end(id);
      assert.equal(d.view.current, undefined);
    }
    (first === b ? a : b).dial.resolve(false);
    await sync();
    for (const d of [a, b]) assert.equal(d.cues.filter(c => c === 'busy').length, i + 1);
    assert.deepEqual(sibling.errors, []);
  }
});

test('local hangup during setup and losing sibling never report a local failure', async t => {
  const { a, b, sibling, sync, answer } = pair(t);
  const id = await answer();
  a.view.end(id);
  await flush();
  await sync();
  a.dial.resolve(false);
  b.dial.resolve(false);
  await flush();
  assert.equal(a.view.current, undefined);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(sibling.errors, []);
});

test('native dial success alone cannot hide an interruption before audio starts', async t => {
  const unmute = Promise.withResolvers();
  const { a, b, sync, answer } = pair(t, unmute);
  await answer();
  a.dial.resolve(true);
  await flush();
  assert.equal(a.view.current.phase, 'connecting');
  b.dial.resolve(false);
  await flush();
  await sync();
  unmute.resolve(true);
  await flush();
  assert.equal(a.view.current.failure, 'Couldn’t connect');
  assert.deepEqual(a.errors, []);
});
