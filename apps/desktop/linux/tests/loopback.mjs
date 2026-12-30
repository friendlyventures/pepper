// Only launched in tests/loopback.sh with its own loopback-only helper and
// virtual server. Exercise Node's actual socketpair mapping on stdio 3 and 4.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

const helper = process.argv[2];
assert.equal(readFileSync(helper + '.loopback', 'utf8').trim(), helper);
assert.equal(process.env.PULSE_SERVER, 'unix:' + process.env.XDG_RUNTIME_DIR + '/pulse/native');
const pulse = (...args) => execFileSync('pactl', args, { encoding: 'utf8' }).trim();
assert.equal(pulse('get-default-source'), 'pepper_test');
assert.equal(pulse('get-default-sink'), 'pepper_out');
const streams = () => pulse('list', 'short', 'source-outputs').split('\n').filter(Boolean).length;
const baseline = streams();

// Use the same small synthetic red Baseline IDR as the native geometry proof.
const fixture = readFileSync(new URL('../../windows/transport/src/visual/annex_b.rs', import.meta.url), 'utf8');
const red = Buffer.from(fixture.match(/pub const RED:[^=]+= &\[([^\]]+)\]/)[1].match(/0x[0-9a-f]+/gi).map(Number));
const late = process.argv[3] === '--upgrade';
const id = randomUUID();
const clients = [];
async function until(check, reason) {
  for (let i = 0; i < 75; i++) {
    const result = await check();
    if (result) return result;
    await wait(25);
  }
  assert.fail(reason);
}

function client(visual) {
  const stdio = ['pipe', 'pipe', 'inherit'];
  if (visual) stdio.push('pipe', 'pipe');
  const child = spawn(helper, ['--voice'], { stdio });
  clients.push(child);
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function send(command) {
    child.stdin.write(JSON.stringify(command) + '\n');
    const line = await replies.next();
    assert(!line.done, 'helper exited during ' + command.op);
    return JSON.parse(line.value);
  }
  return { child, send };
}

function peer(caller) {
  const { child, send } = client(true);
  const frames = [];
  let buffer = Buffer.alloc(0);
  child.stdio[4].on('data', bytes => {
    buffer = Buffer.concat([buffer, bytes]);
    while (buffer.length >= 34) {
      const n = buffer.readUInt32LE();
      assert.equal(n, red.length);
      if (buffer.length < n + 34) return;
      frames.push(buffer.subarray(0, n + 34));
      buffer = buffer.subarray(n + 34);
    }
  });
  let sequence = 0;
  async function visual(command) {
    const response = await send({ op: 'visual', sequence: ++sequence, json: JSON.stringify(command) });
    assert.equal(response.sequence, sequence);
    return JSON.parse(response.result);
  }
  const status = () => visual({ op: 'status' });
  function frame(generation, epoch, timestamp, kind) {
    const header = Buffer.alloc(34);
    header.writeUInt32LE(red.length);
    header.writeBigUInt64LE(BigInt(generation), 4);
    header.writeBigUInt64LE(BigInt(epoch), 12);
    header.writeBigUInt64LE(BigInt(timestamp), 20);
    header.writeUInt16LE(160, 28);
    header.writeUInt16LE(90, 30);
    header[32] = kind;
    header[33] = 1;
    const packet = Buffer.concat([header, red]);
    child.stdio[3].write(packet);
    return Buffer.from(packet);
  }
  const media = late && caller ? undefined : { linux: true };
  const offer = send({ op: 'open', id, caller, media });
  return { send, offer, status, visual, frame, frames };
}

function checkOffer(offer) {
  const ips = JSON.parse(offer).ips;
  assert(ips.length && ips.every(ip => /^127\.0\.0\.1:\d+$/.test(ip)));
}

async function group() {
  const people = await Promise.all([0, 1, 2].map(async () => {
    const { send } = client(false);
    assert.equal(await send({ op: 'groupOpen' }), true);
    let sequence = 0;
    async function control(command) {
      const answer = await send({ op: 'group', sequence: ++sequence, json: JSON.stringify(command) });
      assert.equal(answer.sequence, sequence);
      if (command.op === 'offer') checkOffer(answer.result);
      else assert.equal(answer.result, 'ok');
      return answer.result;
    }
    await control({ op: 'lease', ms: 20000 });
    return { send, control, edges: [] };
  }));
  const [a, b, c] = people;
  async function connect(left, right) {
    const edge = randomUUID();
    const first = left.edges.push(edge);
    const second = right.edges.push(edge);
    const [one, two] = await Promise.all([
      left.control({ op: 'offer', edge, slot: first, caller: true }),
      right.control({ op: 'offer', edge, slot: second, caller: false }),
    ]);
    await Promise.all([
      left.control({ op: 'connect', edge, slot: first, offer: two }),
      right.control({ op: 'connect', edge, slot: second, offer: one }),
    ]);
  }
  await connect(a, b);
  await connect(a, c);
  await connect(b, c);
  assert.equal(streams(), baseline);
  assert.deepEqual((await a.send({ op: 'outputs' })).names, []);
  await Promise.all(people.map(({ control, edges: [first, second] }) =>
    control({ op: 'admit', first, second, muted: false })));
  await until(() => streams() === baseline + 3, 'missing admitted microphones');
  assert.equal((await a.send({ op: 'outputs' })).names.length, 1);
  await c.control({ op: 'mute', muted: true });
  await until(() => streams() === baseline + 2, 'third microphone remained open');
  for (const member of [a, b]) {
    await member.control({ op: 'revoke', slot: 2, edge: member.edges[1] });
    await member.control({ op: 'alive', slot: 1, edge: member.edges[0] });
  }
  await Promise.all(people.map(({ control, edges }) =>
    control({ op: 'revoke', slot: 1, edge: edges[0] })));
  await c.control({ op: 'revoke', slot: 2, edge: c.edges[1] });
  await until(() => streams() === baseline, 'group microphones remained after revocation');
  console.log('Linux native group passed: pending isolation, three peers, output, mute, revoke');
}

async function direct() {
  const a = peer(true);
  const b = peer(false);
  const [first, second] = await Promise.all([a.offer, b.offer]);
  [first, second].forEach(checkOffer);
  assert.deepEqual(await Promise.all([
    a.send({ op: 'connect', offer: second, muted: true }),
    b.send({ op: 'connect', offer: first, muted: true }),
  ]), [true, true]);
  assert.equal(streams(), baseline);
  assert.equal(await a.send({ op: 'mute', muted: false }), true);
  await until(() => streams() === baseline + 1, 'no microphone');
  assert.equal(await a.send({ op: 'mute', muted: true }), true);
  await until(() => streams() === baseline, 'microphone remained open');
  if (late) {
    assert.equal((await a.status()).ok, false);
    assert.equal((await a.visual({ op: 'source', generation: 1, source: 'camera' })).ok, false);
    assert.equal((await b.status()).ready, false);
    assert.equal((await a.visual({ op: 'upgrade', media: { linux: true } })).ok, true);
  }
  for (const device of [a, b]) {
    await until(async () => (await device.status()).ready, 'visual negotiation');
  }
  const { generation } = await a.status();
  const source = (source, expected) => a.visual({ op: 'source', source, generation, expected });
  async function sendPicture(kind, epoch, stamp) {
    await until(async () => (await b.status()).remote === (kind === 1 ? 'camera' : 'screen'), 'remote source');
    const expected = a.frame(generation, epoch, stamp, kind);
    expected.writeBigUInt64LE(BigInt((await b.status()).remoteEpoch), 12);
    const got = await until(() => b.frames.shift(), 'no picture');
    assert.deepEqual(got, expected);
  }
  const camera = await source('camera');
  assert.equal(camera.ok, true);
  await sendPicture(1, camera.epoch, 1000);
  const off = await source('off');
  assert.equal(off.ok, true);
  await until(async () => (await b.status()).remote === 'off', 'camera not revoked');
  assert.equal((await source('screen', camera.epoch)).ok, false);
  const screen = await source('screen', off.epoch);
  assert.equal(screen.ok, true);
  a.frame(generation, camera.epoch, 2000, 1);
  await sendPicture(2, screen.epoch, 3000);

  // Camera and desktop pictures share an authenticated voice connection.
  // Remote epochs are assigned by the receiver, independently of arrival order.
  assert.equal((await a.status()).dual, true);
  const again = await source('camera');
  assert.equal(again.ok, true);
  const reverse = await b.visual({ op: 'source', source: 'camera', generation });
  assert.equal(reverse.ok, true);
  await until(async () => {
    const [out, back] = await Promise.all([a.status(), b.status()]);
    return out.remote === 'camera' && out.localCamera && out.local === 'screen' &&
      back.remote === 'screen' && back.remoteCamera;
  }, 'dual screen and bidirectional cameras');
  const [out, back] = await Promise.all([a.status(), b.status()]);
  const expected = [
    a.frame(generation, again.epoch, 40000, 1),
    a.frame(generation, screen.epoch, 41000, 2),
  ];
  const returned = b.frame(generation, reverse.epoch, 42000, 1);
  expected[0].writeBigUInt64LE(BigInt(back.tracks.camera.remoteEpoch), 12);
  expected[1].writeBigUInt64LE(BigInt(back.tracks.screen.remoteEpoch), 12);
  returned.writeBigUInt64LE(BigInt(out.tracks.camera.remoteEpoch), 12);
  await until(() => b.frames.length === 2 && a.frames.length === 1, 'missing simultaneous pictures');
  assert.deepEqual(b.frames.splice(0).sort((x, y) => x[32] - y[32]), expected);
  assert.deepEqual(a.frames.shift(), returned);
  assert.equal((await a.visual({ op: 'source', source: 'off', track: 'screen', generation })).ok, true);
  a.frame(generation, screen.epoch, 70000, 2); // stale screen must not supersede the camera
  await sendPicture(1, again.epoch, 80000);
  assert.equal((await b.status()).remoteEpoch, back.tracks.camera.remoteEpoch);
  console.log('Linux dual screen and both cameras delivered, scoped stop preserved camera');

  if (late) {
    assert.equal((await a.visual({ op: 'detach' })).ok, true);
    assert.equal((await a.visual({ op: 'upgrade', media: { linux: true } })).ok, false);
    assert.equal((await a.status()).ok, false);
    console.log('Linux late grant, detach and stale control rejection passed');
  } else {
    await wait(3250); // stop refreshing the capture lease
    assert.equal((await a.status()).local, 'off');
    await until(async () => (await b.status()).remote === 'off', 'lease failed to expire');
  }
  for (const peer of [a, b]) assert.equal(await peer.send({ op: 'alive' }), true);
  console.log('Linux native loopback passed: microphone, mute, camera, revoke, screen, voice survival');
}
try {
  if (process.argv[3] === '--group') await group();
  else await direct();
} finally {
  await Promise.all(clients.map(async child => {
    if (child.exitCode !== null || child.signalCode) return;
    const done = once(child, 'exit');
    child.stdin.end();
    await done;
  }));
}
