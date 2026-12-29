// One real callSession controller. The Rust fixture owns authenticated owner
// connections and native audio workers. Only test RPCs cross these pipes.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { startHomeTrials } from '../../apps/mobile/callHomes.ts';
import { createCalls } from '../../apps/mobile/callSession.ts';

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const { id, ownerURL, peer, caller, fallback, video, background } = await read();
async function rpc(command) {
  console.log('VOICE ' + JSON.stringify(command));
  return read();
}

let actions;
let consented = false;
let prompts = 0;
let permissions = 0;
let recovering = false;
let handedOff = false;
let lost = false;
let closed = false;
let failed = false;
const allowed = Promise.withResolvers();
const resume = Promise.withResolvers();
const route = fallback ? (caller ? 'peerHome' : 'localHome') : 'direct';
let revision = 0;
let leases = 0;
let inBackground = false;
const active = Promise.withResolvers();
const session = createCalls({
  ownerURL,
  continuation: () => background,
  mediaVersion: () => video ? 1 : undefined,
  acknowledgePrivacy: () => { consented = true; },
  approved: candidate => candidate === peer,
  uuid: () => id,
  publish: next => {
    actions = next;
    if (next?.privacy) {
      prompts++;
      assert.equal(next.privacy.peer, peer);
      assert.equal(next.privacy.incoming, !caller);
      setImmediate(() => next.privacy.continue());
    }
    if (next?.current?.phase === 'active' && next.current.route) active.resolve();
  },
  failed() {
    failed = true;
    active.reject(Error('controller rejected call'));
  },
  observation: fallback || video ? undefined : rpc,
  homes: fallback ? trial => startHomeTrials({
    ...trial, self: ownerURL.slice('iroh://'.length),
    // Leave a delayed renewal pending while Rust owns the audio pipe.
    async request(command) {
      if (handedOff) await resume.promise;
      if (!handedOff) return rpc(command);
    },
  }) : undefined,
  async request(command) {
    // Simulated clock changes after withdrawal must not create additional
    // owner traffic. The Rust harness performs the actual end request.
    if (lost) throw Error('offline');
    const page = await rpc(command);
    if (background && command.action === 'sync') {
      if (inBackground) {
        assert.equal(command.holding, id);
        assert.equal(command.probe, undefined);
        assert.equal(page.active?.id, id);
        assert.equal(page.active.state, 'connected');
        assert.deepEqual(page.peers, [peer]);
        assert.deepEqual(page.history, []);
        for (const field of ['missed', 'seen', 'videoPeers', 'callsRevision']) {
          assert(!(field in page));
        }
      } else {
        assert.equal(command.holding, undefined);
        assert(Array.isArray(page.videoPeers));
      }
    }
    if (command.action === 'sync' && !page.active) {
      setImmediate(() => {
        if (!command.probe) actions.observe(peer);
        else {
          const mode = video ? 'video' : 'voice';
          assert(actions.canCall(peer, mode));
          actions.start(peer, mode);
        }
      });
    } else if (command.action === 'sync' && page.active?.state === 'ringing') {
      assert(!caller);
      setImmediate(() => {
        if (video) assert.equal(actions.current.kind, 'video');
        actions.answer(id, 'voice');
      });
    } else if (command.action === 'screen' && page.active.screenPending) {
      setImmediate(() => session.wake(++revision));
    } else if (command.action === 'invite' || (command.action === 'signal' && !page.active.signal)) {
      // The fixture waits for the corresponding authenticated wake before
      // returning the next sync page.
      setImmediate(() => session.wake(++revision));
    }
    return page;
  },
  engine: {
    voicePermission: async () => { assert(consented && !(video && caller)); permissions++; return true; },
    ...(background ? {
      async voiceLease(key, remainingMs) {
        assert.equal(key, id);
        assert(remainingMs > 0 && remainingMs <= 45000);
        leases++;
        return true;
      },
    } : {}),
    ...(video ? {
      videoSupported: true, screenSendSupported: true, screenReceiveSupported: true,
      voiceMediaPermission: async () => { assert(caller && consented); permissions++; return true; },
      voiceOpenMedia: (key, outgoing) => rpc({ action: 'openMedia', id: key, outgoing }),
      voiceVisualStatus: key => rpc({ action: 'status', id: key }),
      voiceCamera: (key, on) => rpc({ action: 'source', id: key, source: on ? 'camera' : 'off' }),
      voiceScreen: (key, on) => rpc({ action: 'source', id: key, source: on ? 'screen' : 'off' }),
    } : {}),
    voiceOpen: (key, outgoing) => rpc({ action: 'open', id: key, outgoing }),
    voiceProbe: (key, paired, home) => rpc({ action: 'probe', id: key, paired, home }),
    voiceConfirm: (key, paired, report) => rpc({ action: 'confirm', id: key, paired, report }),
    async voiceHome(key, command) {
      if (lost || handedOff) return '';
      const op = JSON.parse(command);
      const response = await rpc({ action: 'control', id: key, op });
      if (op.op === 'allow' && JSON.parse(response).ok) allowed.resolve();
      return response;
    },
    async voiceConnect(key, remote, muted) {
      if (video) return rpc({ action: 'connect', id: key, remote, muted });
      assert(fallback, 'discovery silently fell back');
      // The worker uses one request pipe. Install the grant before its
      // blocking connect, then dial both the unreachable peer and the home.
      await allowed.promise;
      return rpc({ action: 'connect', id: key, remote, muted });
    },
    voiceConnectObserved: (key, remote, muted) => rpc({ action: 'connect', id: key, remote, muted }),
    voiceMute: (key, muted) => rpc({ action: 'mute', id: key, muted }),
    async voiceAlive(key) {
      if (!recovering) return !lost;
      const { alive, wake } = await rpc({ action: 'alive', id: key });
      if (wake) session.wake(++revision);
      return alive;
    },
    voiceClose: async () => { closed = true; },
  },
});

if (background) assert.equal(session.background(), false);
session.wake(revision);
await active.promise;
assert.equal(actions.current.id, id);
assert.equal(actions.current.route, route);
if (video) {
  const started = actions.current.connectedAt;
  let step = 0;
  async function check(local, remote) {
    const deadline = Date.now() + 5000;
    for (;;) {
      session.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      assert(!failed && !closed);
      assert.equal(actions.current.id, id);
      assert.equal(actions.current.connectedAt, started);
      assert.equal(actions.current.route, 'direct');
      const view = actions.current.visual;
      if (view.ready && !view.pending && view.local === local && view.remote === remote) break;
      assert(Date.now() < deadline, 'visual step ' + step + ' timed out ' + JSON.stringify(view));
    }
    await rpc({ action: 'step', id, step: step++ });
  }

  // Only the caller agreed to start a camera. Switching to the screen
  // requires stopping it first. Each side then presents in turn.
  await check(caller ? 'camera' : 'off', caller ? 'off' : 'camera');
  if (background) {
    // Only the native lease timer is simulated. Renewal has to come from
    // an authenticated owner response matched to this established attempt.
    async function renew(trigger) {
      const before = leases;
      trigger();
      const deadline = Date.now() + 5000;
      while (leases === before) {
        assert(!failed && !closed && Date.now() < deadline, 'missing voice lease');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    assert(leases > 0);
    inBackground = true;
    await renew(() => assert(session.background()));
    await check('off', 'off');
    await renew(() => session.wake(++revision));
    inBackground = false;
    await renew(() => session.foreground());
    // Wait through another status update before checking for camera restart.
    await new Promise(resolve => setTimeout(resolve, 400));
    await check('off', 'off');
  } else {
    if (caller) {
      actions.screen(id, true);
      assert(!actions.current.visual.pending, 'first turn off the camera');
      actions.camera(id, false);
    }
    await check('off', 'off');
    for (const presenting of [caller, !caller]) {
      if (presenting) actions.screen(id, true);
      await check(presenting ? 'screen' : 'off', presenting ? 'off' : 'screen');
      if (presenting) actions.screen(id, false);
      await check('off', 'off');
    }
  }
  assert.equal(prompts, 1);
  assert.equal(permissions, 1);
}
if (fallback) {
  // Rust borrows the ordered audio pipe for the initial tone phases.
  handedOff = true;
  recovering = await rpc({ action: 'active' });
  if (recovering) {
    handedOff = false;
    resume.resolve();
    const connectedAt = actions.current.connectedAt;
    while (actions.current.route !== 'direct') {
      session.tick();
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(actions.current.id, id);
      assert.equal(actions.current.connectedAt, connectedAt);
      assert.equal(actions.current.phase, 'active');
      assert(!failed && !closed);
    }
    assert.equal(prompts, 1);
    assert.equal(permissions, 1);
    handedOff = true;
  } else {
    // Both native endpoints reported loss after operator withdrawal.
    // Advance only the controller's wall clock.
    lost = true;
    let now = Date.now();
    Date.now = () => now;
    async function advance(ms) {
      now += ms;
      session.tick();
      await new Promise(resolve => setImmediate(resolve));
    }
    await advance(0);
    assert.equal(actions.current.phase, 'reconnecting');
    assert.equal(actions.current.route, undefined);
    await advance(29999);
    assert.equal(actions.current.phase, 'reconnecting');
    assert(!failed && !closed);
    await advance(1);
    assert.equal(actions.current, undefined);
    assert(failed && closed);
  }
}
// Native workers remain owned by the fixture for its audio and teardown checks.
session.dispose();
if (fallback) console.log(recovering ? 'VOICE recovered' : 'VOICE expired');
else console.log('VOICE {"action":"active"}');
input.close();
