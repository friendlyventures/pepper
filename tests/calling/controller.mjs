// One real callSession controller. The Rust fixture owns authenticated owner
// connections and native audio workers. Only test RPCs cross these pipes.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { startHomeTrials } from '../../apps/mobile/callHomes.ts';
import { createCalls } from '../../apps/mobile/callSession.ts';

const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const { id, ownerURL, peer, caller, fallback } = await read();
async function rpc(command) {
  console.log('VOICE ' + JSON.stringify(command));
  return read();
}

let actions;
let consented = false;
let handedOff = false;
let lost = false;
let closed = false;
let failed = false;
const allowed = Promise.withResolvers();
const route = fallback ? (caller ? 'peerHome' : 'localHome') : 'direct';
let revision = 0;
const active = Promise.withResolvers();
const session = createCalls({
  ownerURL,
  acknowledgePrivacy: () => { consented = true; },
  approved: candidate => candidate === peer,
  uuid: () => id,
  publish: next => {
    actions = next;
    if (next?.privacy) {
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
  observation: fallback ? undefined : rpc,
  homes: fallback ? trial => startHomeTrials({
    ...trial, self: ownerURL.slice('iroh://'.length),
    // Leave a delayed renewal pending while Rust owns the audio pipe.
    request: command => handedOff ? new Promise(() => {}) : rpc(command),
  }) : undefined,
  async request(command) {
    // Simulated clock changes after withdrawal must not create additional
    // owner traffic. The Rust harness performs the actual end request.
    if (lost) throw Error('offline');
    const page = await rpc(command);
    if (command.action === 'sync' && !page.active) {
      setImmediate(() => {
        if (!command.probe) actions.observe(peer);
        else {
          assert(actions.canCall(peer, 'voice'));
          actions.start(peer, 'voice');
        }
      });
    } else if (command.action === 'sync' && page.active?.state === 'ringing') {
      assert(!caller);
      setImmediate(() => actions.answer(id, 'voice'));
    } else if (command.action === 'invite' || (command.action === 'signal' && !page.active.signal)) {
      // The fixture waits for the corresponding authenticated wake before
      // returning the next sync page.
      setImmediate(() => session.wake(++revision));
    }
    return page;
  },
  engine: {
    voicePermission: async () => { assert(consented); return true; },
    voiceOpen: (key, outgoing) => rpc({ action: 'open', id: key, outgoing }),
    voiceProbe: (key, paired, home) => rpc({ action: 'probe', id: key, paired, home }),
    voiceConfirm: (key, paired, report) => rpc({ action: 'confirm', id: key, paired, report }),
    async voiceHome(key, command) {
      if (lost) return '';
      const op = JSON.parse(command);
      const response = await rpc({ action: 'control', id: key, op });
      if (op.op === 'allow' && JSON.parse(response).ok) allowed.resolve();
      return response;
    },
    async voiceConnect(key, remote, muted) {
      assert(fallback, 'discovery silently fell back');
      // The worker uses one request pipe. Install the grant before its
      // blocking connect, then dial both the unreachable peer and the home.
      await allowed.promise;
      return rpc({ action: 'connect', id: key, remote, muted });
    },
    voiceConnectObserved: (key, remote, muted) => rpc({ action: 'connect', id: key, remote, muted }),
    voiceMute: (key, muted) => rpc({ action: 'mute', id: key, muted }),
    voiceAlive: async () => !lost,
    voiceClose: async () => { closed = true; },
  },
});

session.wake(revision);
await active.promise;
assert.equal(actions.current.id, id);
assert.equal(actions.current.route, route);
if (fallback) {
  // The fixture releases the operator grant, then waits for both native
  // endpoints to report loss. Advance only the controller's wall clock.
  handedOff = true;
  const alive = await rpc({ action: 'active' });
  assert.equal(alive, false);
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
// Native workers remain owned by the fixture for its audio and teardown checks.
session.dispose();
console.log(fallback ? 'VOICE expired' : 'VOICE {"action":"active"}');
input.close();
