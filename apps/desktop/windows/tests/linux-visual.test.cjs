const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { broker } = require('../electron/linux-visual.cjs');

function fixture(t, acquire = async () => true) {
  const input = new PassThrough(), output = new PassThrough();
  const commands = [], frames = [], packets = [], actions = [];
  input.on('data', frame => packets.push(frame));
  let visible = true, callbacks;
  const window = { isDestroyed: () => false, isVisible: () => visible, isMinimized: () => false };
  const control = async command => {
    commands.push(command);
    return JSON.stringify({ ok: true, epoch: 2 });
  };
  const { request, close } = broker(window, [,,, input, output], control, owner => {
    callbacks = owner;
    return {
      acquire, start: source => { actions.push(source); return true; },
      stop: () => actions.push('stop'), close: () => actions.push('close'),
      frame: (...args) => frames.push(args), remote() {}, scene: () => true,
      forceKeyFrame: () => actions.push('refresh'),
    };
  });
  t.after(close);
  const status = (local = 'off', remote = 'off', epoch = 2, remoteEpoch = 2) =>
    request.status({ ready: true, epoch, remoteEpoch }, { generation: 6, local, remote });
  status();
  return { request, status, actions, commands, frames, packets, output, hide() { visible = false; }, ...callbacks };
}

const camera = { op: 'source', source: 'camera', generation: 6 };
const screen = { ...camera, source: 'screen' };
const frame = { timestamp: 1000, width: 640, height: 360, kind: 1, keyframe: true };
const payload = Buffer.from([0, 0, 0, 1, 101]);

test('an abandoned screen picker cannot restart capture after stop or even complete a newer request', async t => {
  const waiting = [];
  const f = fixture(t, () => new Promise(resolve => waiting.push(resolve)));
  const first = f.request(screen);
  await f.request({ ...screen, source: 'off' });
  const second = f.request(screen);
  waiting.shift()(true);
  assert.equal(JSON.parse(await first).ok, false);
  assert.deepEqual(f.commands.map(c => c.source), ['off']);
  waiting.shift()(true);
  assert.equal(JSON.parse(await second).ok, true);
  assert.deepEqual(f.actions, ['stop', 'screen']);
  assert.equal(f.send(frame, payload), false);
  f.fault('screen');
  assert.equal(f.send({ ...frame, kind: 2 }, payload), false);
  assert.equal(f.commands.at(-1).source, 'off');
});

test('only the broker assigns outgoing identity and only a matching current IDR unlocks the decoder', async t => {
  const f = fixture(t);
  assert.equal(f.send(frame, payload), false);
  await f.request(camera);
  assert.equal(f.send({ ...frame, keyframe: false }, payload), false);
  assert.equal(f.send({ ...frame, generation: 99, epoch: 99 }, payload), true);
  assert.equal(JSON.parse(await f.request({ ...camera, source: 'off', generation: 5 })).ok, false);
  assert.equal(f.send({ ...frame, keyframe: false }, payload), true);
  const [packet] = f.packets;
  assert.equal(packet.readBigUInt64LE(4), 6n);
  assert.equal(packet.readBigUInt64LE(12), 2n);
  f.output.write(packet);
  f.status('camera', 'camera');
  assert.equal(f.commands.at(-1).op, 'keyframe');
  const delta = Buffer.from(packet);
  delta[33] = 0;
  const stale = Buffer.from(packet);
  stale.writeBigUInt64LE(8n, 12);
  f.output.write(Buffer.concat([stale, delta, packet.subarray(0, 7)]));
  assert.equal(f.frames.length, 0);
  f.output.write(packet.subarray(7, 35));
  f.output.write(packet.subarray(35));
  assert.deepEqual(f.frames, [[frame, payload]]);
  f.status('camera', 'camera', 3, 3);
  assert.equal(f.send(frame, payload), false);
  f.output.write(packet);
  assert.equal(f.frames.length, 1);
  assert.equal(f.actions.at(-1), 'stop');
});

test('Linux dual video isolates grants, frame epochs and repairs across both source pipes', async t => {
  let accept = false;
  const f = fixture(t, async source => source === 'camera' || accept);
  const tracks = { camera: { epoch: 2, remoteEpoch: 2 }, screen: { epoch: 2, remoteEpoch: 7 } };
  const status = (local, remote, localCamera, remoteCamera) =>
    f.request.status({ ready: true, tracks }, { generation: 6, dual: true, local, remote, localCamera, remoteCamera });
  status('off', 'off', false, false);
  assert.ok(JSON.parse(await f.request(camera)).ok);
  assert.equal(JSON.parse(await f.request(screen)).ok, false);
  assert.ok(f.send(frame, payload), 'cancelled picker leaves camera running');
  accept = true;
  assert.ok(JSON.parse(await f.request(screen)).ok);
  status('screen', 'screen', true, true);
  assert.deepEqual(f.commands.filter(c => c.op === 'keyframe').map(c => c.track), ['camera', 'screen']);
  const desktop = { ...frame, kind: 2 };
  assert.equal(f.send({ ...desktop, keyframe: false }, payload), false);
  assert.ok(f.send(desktop, payload));
  assert.ok(f.send({ ...frame, keyframe: false }, payload));
  const [face, stale, delta] = f.packets;
  const share = Buffer.from(stale);
  share.writeBigUInt64LE(7n, 12);
  f.output.write(Buffer.concat([stale, share, delta, face, delta]));
  assert.deepEqual(f.frames.map(([meta]) => meta.kind), [2, 1, 1]);
  f.fault('camera');
  assert.equal(f.commands.at(-1).track, 'camera');
  assert.equal(f.send(frame, payload), false);
  assert.ok(f.send(desktop, payload));
  status('screen', 'camera', false, true);
  f.output.write(Buffer.concat([share, delta]));
  assert.deepEqual(f.frames.map(([meta]) => meta.kind), [2, 1, 1, 1]);
  assert.ok(JSON.parse(await f.request(camera)).ok);
  assert.ok(JSON.parse(await f.request({ ...screen, source: 'off', track: 'screen' })).ok);
  assert.equal(f.send(desktop, payload), false);
  assert.ok(f.send(frame, payload));
  f.request.status(null);
  assert.equal(f.send(frame, payload), false);
  assert.equal(f.commands.at(-1).track, undefined);
});

test('hidden windows, invalid frames and oversized remote prefixes fail closed', async t => {
  const f = fixture(t);
  await f.request(camera);
  assert.equal(f.send(frame, Buffer.alloc(524289)), false);
  assert.equal(f.send({ ...frame, width: 10000 }, payload), false);
  assert.equal(f.send(frame, payload), true);
  f.status('camera', 'camera');
  f.hide();
  assert.equal(f.send(frame, payload), false);
  f.output.write(f.packets[0]);
  assert.equal(f.frames.length, 0);
  const header = Buffer.alloc(34);
  header.writeUInt32LE(524289);
  f.output.write(header);
  assert.equal(f.actions.at(-1), 'close');
  assert.equal(f.output.destroyed, true);
});

test('a voice caller can add a verified Linux track, withdraw it and keep audio on the original worker', async t => {
  const { createVoice } = require('../electron/voice.cjs');
  const { EventEmitter } = require('node:events');
  const id = '5897b429-7732-493c-8b79-48361fcf95de';
  const home = 'a'.repeat(64);
  const active = { id, peer: 'b'.repeat(64), state: 'connected', mode: 'voice', direction: 'outgoing' };
  const offer = JSON.stringify({ id: 'c'.repeat(64) });
  const remote = JSON.stringify({ id: 'd'.repeat(64) });
  const events = [], sources = [];
  const window = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false };
  const host = {
    visible: window.isVisible, focused: window.isVisible, cameraAllowed: window.isVisible,
    confirmCamera: async () => true, owner: () => ({ linux: true }),
    broker: (stdio, control) => broker(window, stdio, control, () => ({
      acquire: async () => true, start: source => { events.push(source); return true; },
      stop() {}, remote() {}, scene() {}, close() { events.push('retired'); },
    })),
  };
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), kill() {},
  });
  function launch(_, args, options) {
    assert.deepEqual(args, ['--voice']);
    child.stdio = options.stdio.map(mode => mode === 'pipe' ? new PassThrough() : null);
    child.stdin.on('data', line => {
      const cmd = JSON.parse(line);
      let response = true;
      if (cmd.op === 'open') {
        assert.equal(cmd.media, undefined);
        response = offer;
      }
      if (cmd.op === 'visual') {
        const request = JSON.parse(cmd.json);
        events.push(request.op);
        if (request.op === 'source') sources.push(request);
        if (request.op === 'upgrade') assert.deepEqual(request.media, { linux: true });
        const result = request.op === 'status'
          ? { ready: true, generation: 1, local: 'off', remote: 'off' }
          : { ok: true, epoch: sources.length };
        response = { sequence: cmd.sequence, result: JSON.stringify(result) };
      }
      child.stdout.write(JSON.stringify(response) + '\n');
    });
    return child;
  }
  const call = createVoice('helper', () => true, () => true, () => {}, launch, undefined, host);
  t.after(call.reset);
  const sync = (command = { action: 'sync' }) => call.accountReply(home, command,
    JSON.stringify({ status: 200, body: { version: 1, active } }), performance.now());
  await call.call('permission');
  sync();
  assert.equal(await call.call('open', id, true), offer);
  assert.ok(child.stdio[3] && child.stdio[4]);
  active.signal = { generation: 1, data: remote };
  sync({ action: 'signal', id, generation: 1, data: offer });
  await call.call('connect', id, remote, false);
  assert.equal(await call.call('adoptVisual', id, ''), false);
  assert.deepEqual(events, []);
  active.peerMedia = { video: true, screenReceive: true };
  sync();
  assert.ok(await call.call('adoptVisual', id, ''));
  assert.deepEqual(events, ['upgrade']);
  await call.call('visualStatus', id);
  assert.equal(await call.call('camera', id, true, false), false);
  assert.ok(await call.call('camera', id, true, true));
  assert.ok(await call.call('screenIntent', id));
  assert.ok(await call.call('camera', id, false));
  active.screen = true;
  sync({ action: 'screen', id, enabled: true });
  assert.ok(await call.call('screen', id, true));
  assert.ok(await call.call('cameraIntent', id));
  assert.ok(await call.call('screen', id, false));
  active.screen = false;
  sync({ action: 'screen', id, enabled: false });
  assert.ok(await call.call('camera', id, true, false));
  assert.deepEqual(sources.map(s => [s.source, s.expected]), [
    ['camera', undefined], ['off', undefined], ['screen', 2], ['off', undefined], ['camera', 4],
  ]);
  assert.ok(sources.every(s => !('device' in s)));
  delete active.peerMedia;
  sync();
  assert.ok(await call.call('detachVisual', id, ''));
  assert.deepEqual(events.filter(e => e !== 'source'), ['upgrade', 'status', 'camera', 'screen', 'camera', 'detach', 'retired']);
  assert.ok(child.stdio[3].destroyed && child.stdio[4].destroyed);
  assert.ok(await call.call('alive', id));
  assert.equal(await call.call('adoptVisual', id, ''), false);
});
