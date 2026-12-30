// One real callSession controller. The Rust fixture owns authenticated owner
// connections and native audio workers. Only test RPCs cross these pipes.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { startHomeTrials } from '../../apps/mobile/callHomes.ts';
import { createCalls } from '../../apps/mobile/callSession.ts';

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const { id, ownerURL, peer, caller, fallback, video, background, upgrade } = await read();
async function rpc(command) {
  console.log('VOICE ' + JSON.stringify(command));
  return read();
}

let actions;
let consented = false;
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
  approved: candidate => candidate === peer,
  uuid: () => id,
  publish: next => {
    actions = next;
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
          const mode = video && !upgrade ? 'video' : 'voice';
          assert(actions.canCall(peer, mode));
          consented = true;
          actions.start(peer, mode);
        }
      });
    } else if (command.action === 'sync' && page.active?.state === 'ringing') {
      assert(!caller);
      setImmediate(() => {
        if (video) assert.equal(actions.current.kind, upgrade ? 'voice' : 'video');
        consented = true;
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
    voicePermission: async () => { assert(consented && !(video && caller && !upgrade)); permissions++; return true; },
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
      async voiceVisualStatus(key) {
        const status = await rpc({ action: 'status', id: key });
        if (!upgrade) {
          // Simulate an installed bridge that predates independent tracks.
          delete status.dual;
          delete status.localCamera;
          delete status.remoteCamera;
        }
        return status;
      },
      voiceCamera: (key, on) => rpc({ action: 'source', id: key, track: 'camera', on }),
      voiceScreen: (key, on) => rpc({ action: 'source', id: key, track: 'screen', on }),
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
  async function check(local, remote, localCamera = local === 'camera', remoteCamera = remote === 'camera') {
    const deadline = Date.now() + 5000;
    for (;;) {
      session.tick();
      await new Promise(resolve => setTimeout(resolve, 40));
      assert(!failed && !closed);
      assert.equal(actions.current.id, id);
      assert.equal(actions.current.connectedAt, started);
      assert.equal(actions.current.route, 'direct');
      const view = actions.current.visual;
      if (view.ready && !view.pending && view.local === local && view.remote === remote &&
          (!upgrade || (view.dual && !!view.localCamera === localCamera && !!view.remoteCamera === remoteCamera))) break;
      assert(Date.now() < deadline, 'visual step ' + step + ' timed out ' + JSON.stringify(view));
    }
    await rpc({ action: 'step', id, step: step++ });
  }

  if (!upgrade) {
    // Only the caller agreed to start a camera.
    await check(caller ? 'camera' : 'off', caller ? 'off' : 'camera');
  }
  if (upgrade) {
    // Neither consented to video at dial or answer. Start independently,
    // stagger the stops, then press both Camera buttons together.
    await check('off', 'off');
    if (caller) actions.camera(id, true);
    await check(caller ? 'camera' : 'off', caller ? 'off' : 'camera');
    if (!caller) actions.camera(id, true);
    await check('camera', 'camera');
    if (caller) actions.camera(id, false);
    await check(caller ? 'off' : 'camera', caller ? 'camera' : 'off');
    if (!caller) actions.camera(id, false);
    await check('off', 'off');
    actions.camera(id, true);
    await check('camera', 'camera');
    // One person shares at a time. Both cameras survive the first share.
    if (caller) actions.screen(id, true);
    await check(caller ? 'screen' : 'camera', caller ? 'camera' : 'screen', true, true);
    if (caller) actions.screen(id, false);
    await check('camera', 'camera');
    if (!caller) actions.screen(id, true);
    await check(caller ? 'camera' : 'screen', caller ? 'screen' : 'camera', true, true);
    // Turning off the presenter's camera leaves the screen live. Ending the
    // presentation must not start that camera up again.
    if (!caller) actions.camera(id, false);
    await check(caller ? 'camera' : 'screen', caller ? 'screen' : 'camera');
    if (!caller) actions.screen(id, false);
    await check(caller ? 'camera' : 'off', caller ? 'off' : 'camera');
    if (caller) actions.camera(id, false);
    await check('off', 'off');
  } else if (background) {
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
    // On a legacy bridge, Share replaces the caller's live camera. Stopping the
    // presentation must leave it off before the other side can share.
    for (const presenting of [caller, !caller]) {
      if (presenting) actions.screen(id, true);
      await check(presenting ? 'screen' : 'off', presenting ? 'off' : 'screen');
      if (presenting) actions.screen(id, false);
      await check('off', 'off');
    }
  }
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
    assert.equal(actions.current.failure, 'Connection lost');
    assert(!failed && closed);
    actions.end(id);
    assert.equal(actions.current, undefined);
  }
}
// Native workers remain owned by the fixture for its audio and teardown checks.
session.dispose();
if (fallback) console.log(recovering ? 'VOICE recovered' : 'VOICE expired');
else console.log('VOICE {"action":"active"}');
input.close();
