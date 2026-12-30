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
