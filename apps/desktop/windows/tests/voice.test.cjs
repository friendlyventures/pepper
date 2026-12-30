const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { createVoice, probe } = require('../electron/voice.cjs');

const id = '5897b429-7732-493c-8b79-48361fcf95de';
const other = 'cb17a4a6-0b00-430e-b578-17818851733a';

function fixture(audio, host, groups = false) {
  const state = { allowed: false, focused: true, workers: [], live: [], tones: [] };
  const holds = new Map();
  let next = 0;
  const blocker = {
    start(type) { holds.set(next, type); return next++; },
    stop(key) { return holds.delete(key); },
  };
  state.holds = () => [...holds.values()];
  function launch(binary, args, options) {
    assert.equal(binary, 'helper');
    if (args[0] !== '--voice-tone') assert.deepEqual(args, ['--voice']);
    assert.equal(options.stdio[2], 'ignore');
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), commands: [], killed: false,
      kill() { this.killed = true; },
      reply(value) { this.stdout.write(JSON.stringify(value) + '\n'); },
    });
    child.stdin.on('data', line => child.commands.push(JSON.parse(line)));
    if (args[0] === '--voice-tone') {
      state.tones.push({ args, child });
      queueMicrotask(() => child.stdout.write('playing\n'));
    } else state.workers.push(child);
    return child;
  }
  return Object.assign(state, createVoice('helper', () => state.allowed, () => state.focused, live => state.live.push(live), launch, audio, host, groups, blocker));
}

const endpoint = 'c'.repeat(64);
const home = 'a'.repeat(64);
const address = '203.0.113.1:5522';
const homeOffer = JSON.stringify({ id: home, ips: ['192.0.2.44:5522'] });
const proof = JSON.stringify({ id: endpoint, ips: [address] });

function observe(state, key, action, generation = 1) {
  const body = action === 'observe' ? { addresses: ['192.0.2.44:5522'], ttlMs: 3200 } : { address, endpoint };
  state.accountReply(home, { action, id: key, endpoint, generation },
    JSON.stringify({ status: 200, body: { version: 1, owner: home, ...body } }));
}

async function open(state, key = id, paired, peer, caller = true) {
  state.allowed = true;
  assert.equal(await state.call('permission'), true);
  if (paired) state.accountReply(paired, { action: 'sync' }, JSON.stringify({
    status: 200, body: { version: 1, callsHome: peer && 1, active: { id: key, peer, direction: caller ? 'outgoing' : 'incoming', state: 'connected' } },
  }));
  const opening = state.call('open', key, caller);
  const child = state.workers.at(-1);
  assert.deepEqual(child.commands, [{ op: 'open', id: key, caller }]);
  const offer = JSON.stringify({ id: endpoint, ips: ['192.0.2.20:5522'] });
  child.reply(offer);
  assert.equal(await opening, offer);
  return child;
}

test('unsupported helpers and non-user actions cannot initiate calls', async () => {
  function run(output, error) {
    return (_, args, options, done) => {
      assert.deepEqual(args, ['--voice-version', '--observation', '--home', '--audio', '--visual']);
      done(error, output);
      return {};
    };
  }
  assert.equal(await probe('helper', run('pepper-voice/1\r\n')), true);
  assert.equal(await probe('helper', run('pepper-voice/1+observation')), 'observation');
  assert.equal(await probe('helper', run('pepper-voice/1+observation+home')), 'home');
  assert.equal(await probe('helper', run('pepper-voice/1+observation+home+audio')), 'audio');
  assert.equal(await probe('helper', run('pepper-voice/1+observation+home+audio+visual')), 'visual');
  assert.equal(await probe('helper', run('pepper-voice/2')), false);
  assert.equal(await probe('helper', run('pepper-voice/1', new Error())), false);

  const source = readFileSync(require.resolve('../electron/runtime-preload.cjs'), 'utf8');
  const calls = [];
  const userActivation = { isActive: false };
  let publish;
  function load(enabled) {
    const ipcRenderer = { on: (_, callback) => { publish = callback; }, sendSync: () => enabled, invoke: async (...args) => { calls.push(args); return true; } };
    const module = {};
    runInNewContext(source, {
      module, require: () => ({ ipcRenderer }), process: { platform: 'win32' }, navigator: { userActivation }, performance,
    });
    return module.exports.voice;
  }
  assert.equal(load(false), undefined);
  assert.equal(typeof load('observation').voiceProbe, 'function');
  assert.equal(load('observation').voiceHome, undefined);
  assert.equal(typeof load('home').voiceHome, 'function');
  assert.equal(load('home').voiceChooseAudioRoute, undefined);
  assert.equal(typeof load('audio').voiceHome, 'function');
  assert.equal(await load('audio').voiceChooseAudioRoute(id), false);
  assert.equal(load('audio').voiceScreenIntent, undefined);
  assert.equal(load('audio').voiceOpenMedia, undefined);
  assert.equal(load('audio').voiceAdoptVisual, undefined);
  const visual = load('visual');
  assert.equal(visual.voiceVisualReady(), false);
  assert.equal(await visual.voiceAdoptVisual(id, ''), false);
  publish(null, true);
  assert.equal(await visual.voiceAdoptVisual(id, 'foreign-event'), false);
  assert.equal(visual.voiceVisualReady(), true);
  assert.equal(visual.voiceCameraReady(), false);
  publish(null, true, true);
  assert.equal(visual.voiceCameraReady(), true);
  publish(null, false);
  assert.equal(visual.voiceCameraReady(), false);
  assert.equal(visual.voiceVisualReady(), false);
  assert.equal(typeof visual.voiceHome, 'function');
  assert.equal(typeof visual.voiceChooseAudioRoute, 'function');
  assert.equal(visual.voiceScreenIntent(id), false);
  assert.equal(await visual.voiceMediaPermission(), false);
  const voice = load(true);
  assert.equal(voice.voiceProbe, undefined);
  assert.equal(await voice.voicePermission(), false);
  assert.equal(calls.length, 0);
  assert.equal(await visual.voiceCameraQuality('save'), true);
  assert.equal(await visual.voiceCameraQuality('other'), false);
  assert.equal(calls.length, 0);
  await visual.voiceVisualStatus(id);
  assert.deepEqual(calls.pop(), ['runtime:voice', 'visualStatus', id, 'save']);
  userActivation.isActive = true;
  assert.equal(await voice.voicePermission(), true);
  assert.deepEqual(calls, [['runtime:voice', 'permission']]);
  assert.equal(visual.voicePrepareScreen, undefined);
  assert.equal(visual.voiceScreenIntent(id), false);
  assert.equal(visual.voiceCameraIntent(id), false);
  publish(null, true);
  assert.equal(visual.voiceScreenIntent(id), true);
  assert.deepEqual(calls.at(-1), ['runtime:voice', 'screenIntent', id]);
  assert.equal(visual.voiceCameraIntent(id), false);
  publish(null, true, true);
  assert.equal(visual.voiceCameraIntent(id), true);
  assert.deepEqual(calls.at(-1), ['runtime:voice', 'cameraIntent', id]);
  userActivation.isActive = false;
  assert.equal(visual.voiceScreenIntent(id), false);
  assert.equal(visual.voiceCameraIntent(id), false);
  assert.equal(calls.length, 3);
});

test('a failed, missing or incompatible helper proof never advertises a visual call', async () => {
  const { visualProbe } = require('../electron/voice.cjs');
  function result(output, error) {
    return visualProbe('helper', (_, args, options, done) => {
      assert.deepEqual(args, ['--visual-version']);
      done(error, output);
      return {};
    });
  }
  assert.equal(await result('pepper-visual/1\r\n'), true);
  assert.equal(await result('pepper-visual/1', new Error()), false);
  assert.equal(await result(''), false);
  assert.equal(await result('pepper-visual/2'), false);
  assert.equal(await result('pepper-presenter/1'), false);
  const { cameraProbe } = require('../electron/voice.cjs');
  for (const present of [true, false]) {
    assert.equal(await cameraProbe('helper', (_, args, options, done) => {
      assert.deepEqual(args, ['--camera-present']);
      done(present ? null : new Error(), 'pepper-camera/1');
      return {};
    }), present);
  }
});

test('missing endpoints or a late device check cannot authorize capture', async () => {
  let complete;
  const f = fixture({ ready: () => new Promise(resolve => { complete = resolve; }) });
  f.allowed = true;
  const missing = f.call('permission');
  complete(false);
  assert.equal(await missing, false);
  const delayed = f.call('permission');
  f.reset();
  complete(true);
  assert.equal(await delayed, false);
  await assert.rejects(f.call('open', id, false));
  assert.equal(f.workers.length, 0);
});

test('ringing needs a live account invitation and expires on answer or reset without opening the mic', async () => {
  const f = fixture({ audible: () => true });
  const snapshot = active => f.accountReply(home, { action: 'sync' },
    JSON.stringify({ status: 200, body: { version: 1, active } }));
  const incoming = { id, direction: 'incoming', state: 'ringing', expiresAt: Date.now() + 15000 };
  assert.equal(await f.call('tone', id, 'incoming'), false);
  snapshot({ ...incoming, expiresAt: Date.now() - 1 });
  assert.equal(await f.call('tone', id, 'incoming'), false);
  snapshot({ ...incoming, ringEvent: 'system-handled' });
  assert.equal(await f.call('tone', id, 'incoming'), false);
  snapshot(incoming);
  assert.equal(await f.call('tone', id, 'incoming'), true);
  assert.equal(await f.call('tone', id, 'incoming'), true);
  assert.equal(f.tones.length, 1);
  assert.deepEqual(f.tones[0].args, ['--voice-tone', 'incoming']);
  await f.call('tone', other, 'stop');
  assert.equal(f.tones[0].child.killed, false);
  snapshot({ ...incoming, state: 'connected' });
  assert.equal(f.tones[0].child.killed, true);
  snapshot({ ...incoming, id: other });
  assert.equal(await f.call('tone', other, 'incoming'), true);
  f.reset();
  assert.equal(f.tones[1].child.killed, true);
  assert.equal(await f.call('tone', other, 'incoming'), false);
  assert.equal(f.workers.length, 0);
});

test('one fixed call cue at a time, including a single disconnect after voice close', async () => {
  const audio = { audible: () => true, ready: async () => true };
  const f = fixture(audio);
  assert.equal(await f.call('tone', id, 'connecting'), false);
  const worker = await open(f);
  assert.equal(await f.call('tone', id, 'connecting'), true);
  assert.equal(await f.call('tone', id, 'arbitrary.wav'), false);
  assert.equal(await f.call('tone', other, 'connected'), false);
  const connect = f.call('connect', id, 'remote', false);
  worker.reply(true);
  await connect;
  const liveCue = async cue => {
    const pending = f.call('tone', id, cue);
    assert.deepEqual(worker.commands.at(-1), { op: 'tone', cue });
    worker.reply(true);
    assert.equal(await pending, true);
  };
  await liveCue('connected');
  assert.equal(f.tones[0].child.killed, true);
  await liveCue('reconnecting');
  await liveCue('stop');
  assert.equal(f.tones.length, 1);
  await f.call('close', id);
  assert.equal(worker.killed, true);
  assert.equal(await f.call('tone', id, 'disconnected'), true);
  assert.equal(await f.call('tone', id, 'disconnected'), false);
  await f.call('tone', id, 'stop');
  assert.equal(f.tones[1].child.killed, true);
});

test('a terminal sound survives early close exactly once and never survives reset', async t => {
  const f = fixture({ audible: () => true, ready: async () => true });
  t.after(f.reset);
  f.allowed = true;
  assert.ok(await f.call('permission'));
  assert.ok(await f.call('tone', id, 'connecting'));
  await f.call('close', id);
  assert.ok(f.tones[0].child.killed);
  assert.equal(await f.call('tone', other, 'busy'), false);
  assert.ok(await f.call('tone', id, 'busy'));
  assert.deepEqual(f.tones[1].args, ['--voice-tone', 'busy']);
  f.tones[1].child.emit('exit');
  assert.equal(await f.call('tone', id, 'disconnected'), false);
  await open(f, other);
  assert.ok(await f.call('tone', other, 'busy'));
  await f.call('close', other);
  assert.equal(f.tones[2].child.killed, false);
  f.tones[2].child.emit('exit');
  assert.equal(await f.call('tone', other, 'disconnected'), false);
  await open(f);
  f.reset();
  assert.equal(await f.call('tone', id, 'disconnected'), false);
  assert.equal(f.tones.length, 3);
});

test('duplicate live cues never restart playback or consume pending audio slots', async t => {
  const f = fixture({ audible: () => true, ready: async () => true });
  t.after(f.reset);
  const child = await open(f);
  const connect = f.call('connect', id, 'remote', false);
  child.reply(true);
  await connect;
  for (const cue of ['connected', 'reconnecting', 'stop', 'reconnecting']) {
    const before = child.commands.length;
    const requests = Array.from({length: 5}, () => f.call('tone', id, cue));
    assert.equal(child.commands.length, before + 1);
    child.reply(true);
    assert.ok((await Promise.all(requests)).every(Boolean));
  }
  assert.equal(await f.call('tone', id, 'connected'), false);
  assert.equal(await f.call('tone', id, 'connecting'), false);
  assert.equal(f.tones.length, 0);
});

test('audio menu owns output selection and a late choice cannot cross hangup', async () => {
  let choose;
  const audio = {
    ready: async () => true,
    pick: list => new Promise(resolve => { assert.equal(list.selected, 0); choose = resolve; }),
    cancel: () => choose(1),
  };
  const f = fixture(audio);
  const child = await open(f);
  await assert.rejects(f.call('choose', id));
  const pending = f.call('connect', id, 'offer', true);
  child.reply(true);
  await pending;
  const route = f.call('route', id);
  child.reply('bluetooth');
  assert.equal(await route, 'bluetooth');
  f.focused = false;
  assert.equal(await f.call('choose', id), false);
  f.focused = true;
  const menu = async () => {
    const selection = f.call('choose', id, 42);
    assert.deepEqual(child.commands.at(-1), { op: 'outputs' });
    child.reply({ names: ['Headphones', 'Speakers'], selected: 0 });
    assert.equal(await f.call('choose', id), false);
    return { selection };
  };
  const first = await menu();
  choose(2);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(child.commands.at(-1), { op: 'select', index: 2 });
  child.reply(true);
  assert.equal(await first.selection, true);
  const last = await menu();
  await f.call('close', id);
  assert.equal(await last.selection, false);
  assert.equal(child.commands.filter(c => c.op === 'select').length, 1);
});

test('blur keeps an open audio worker but closing to tray revokes it and any unused permission', async () => {
  const f = fixture();
  const worker = await open(f);
  f.background();
  assert.equal(worker.killed, false);
  f.tray();
  assert.equal(worker.killed, true);
  assert.equal(await f.call('permission'), true);
  f.tray();
  await assert.rejects(f.call('open', other, false));
  assert.equal(f.workers.length, 1);
});

test('permission is foreground only, single use and revoked on reset', async () => {
  const f = fixture();
  assert.equal(await f.call('permission'), false);
  f.allowed = true;
  f.focused = false;
  assert.equal(await f.call('permission'), false);
  await assert.rejects(f.call('open', id, false));
  f.focused = true;
  assert.equal(await f.call('permission'), true);
  f.reset();
  await assert.rejects(f.call('open', id, false));
  assert.equal(f.workers.length, 0);
  const worker = await open(f);
  f.allowed = false;
  await assert.rejects(f.call('connect', id, 'remote', true));
  assert.equal(worker.killed, true);
  f.allowed = true;
  await assert.rejects(f.call('open', id, true));
  assert.equal(f.workers.length, 1);
});

test('hangup interrupts a handshake and delayed worker events cannot touch the next call', async () => {
  const f = fixture();
  const first = await open(f);
  const connecting = f.call('connect', id, 'remote', true);
  await assert.rejects(f.call('mute', id, false));
  const rejected = assert.rejects(connecting);
  await f.call('close', id);
  await rejected;
  assert.equal(first.killed, true);

  assert.deepEqual(f.live, []);
  const second = await open(f, other);
  first.reply(true);
  first.emit('exit', 0);
  await f.call('close', id);
  await assert.rejects(f.call('connect', id, 'remote', true));
  const connected = f.call('connect', other, 'remote', true);
  assert.deepEqual(f.holds(), []);
  assert.deepEqual(second.commands.at(-1), { op: 'connect', offer: 'remote', muted: true });
  second.reply(true);
  assert.equal(await connected, true);
  assert.deepEqual(f.holds(), ['prevent-app-suspension']);
  const lost = f.call('alive', other);
  second.reply(false);
  assert.equal(await lost, false);
  assert.equal(second.killed, false);
  assert.deepEqual(f.live, [true]);
  const muted = f.call('mute', other, false);
  second.reply(true);
  assert.equal(await muted, true);
  const stopped = f.call('alive', other);
  second.emit('exit', 1);
  assert.deepEqual(f.holds(), []);
  await assert.rejects(stopped);
  await f.call('close', other);
  assert.equal(second.killed, true);
  assert.deepEqual(f.live, [true, false]);
});

test('a delayed presentation receipt cannot erase an accepted incoming call', async () => {
  const f = fixture();
  f.allowed = true;
  assert.equal(await f.call('permission'), true);
  for (const [action, state] of [['accept', 'connected'], ['ringing', 'ringing']]) {
    f.accountReply(home, { action, id }, JSON.stringify({
      status: 200, body: { version: 1, active: { id, direction: 'incoming', state } },
    }));
  }
  const opening = f.call('open', id, false);
  const child = f.workers.at(-1);
  child.reply(JSON.stringify({ id: endpoint, ips: ['192.0.2.20:5522'] }));
  await opening;
  observe(f, id, 'observe');
  const probing = f.call('probe', id, home, homeOffer);
  child.reply(true);
  assert.equal(await probing, true);
  await f.call('close', id);
});

test('observation belongs to the accepted call and paired home, never opens audio by itself', async () => {
  const wrong = 'b'.repeat(64);
  const f = fixture();
  const child = await open(f, id, home);
  observe(f, id, 'observe', 2);
  assert.equal(await f.call('probe', id, home, homeOffer), false);
  observe(f, id, 'observe');
  assert.equal(await f.call('probe', id, wrong, homeOffer), false);
  assert.equal(await f.call('probe', id, home, proof), false);
  await assert.rejects(f.call('probe', other, home, homeOffer));
  const pending = f.call('probe', id, home, homeOffer);
  await assert.rejects(f.call('connectObserved', id, 'remote', true));
  child.reply(true);
  assert.equal(await pending, true);
  assert.equal(await f.call('confirm', id, home, proof), '');
  observe(f, id, 'observation');
  assert.equal(await f.call('confirm', id, wrong, proof), '');
  assert.equal(await f.call('confirm', id, home, homeOffer), '');
  const confirming = f.call('confirm', id, home, proof);
  child.reply('revised');
  assert.equal(await confirming, 'revised');
  assert.equal(await f.call('confirm', id, home, proof), '');
  assert.deepEqual(child.commands.slice(1), [
    { op: 'probe', paired: home, home: homeOffer },
    { op: 'confirm', paired: home, report: proof },
  ]);
  assert.deepEqual(f.live, []);
  const connecting = f.call('connectObserved', id, 'remote', true);
  assert.deepEqual(child.commands.at(-1), { op: 'connectObserved', offer: 'remote', muted: true });
  child.reply(true);
  assert.equal(await connecting, true);
  await f.call('close', id);
  const second = await open(f, other);
  observe(f, other, 'observe');
  assert.equal(await f.call('probe', other, home, homeOffer), false);
  await assert.rejects(f.call('connectObserved', other, 'remote', true));
  assert.equal(second.commands.length, 1);
  f.reset();
});

test('failed discovery keeps direct setup available and hangup aborts an outstanding probe', async () => {
  const f = fixture();
  for (const success of [false, true]) {
    const child = await open(f, id, home);
    observe(f, id, 'observe');
    const pending = f.call('probe', id, home, homeOffer);
    child.reply(success);
    assert.equal(await pending, success);
    observe(f, id, 'observation');
    const confirming = f.call('confirm', id, home, proof);
    if (success) child.reply('');
    assert.equal(await confirming, '');
    await assert.rejects(f.call('connectObserved', id, 'remote', true));
    const direct = f.call('connect', id, 'remote', true);
    child.reply(true);
    assert.equal(await direct, true);
    await f.call('close', id);
  }
  const child = await open(f, other, home);
  observe(f, other, 'observe');
  const canceled = assert.rejects(f.call('probe', other, home, homeOffer));
  await f.call('close', other);
  await canceled;
  assert.equal(child.killed, true);
  child.reply(true);
  await assert.rejects(f.call('confirm', other, home, proof));
});

test('home control runs during a direct handshake and only spends authenticated leases', async () => {
  const f = fixture();
  const peer = 'b'.repeat(64);
  const listener = 'd'.repeat(64);
  const own = { leg: '1'.repeat(64), media: '2'.repeat(64) };
  const remote = { leg: '3'.repeat(64), media: '4'.repeat(64) };
  const addresses = ['[2001:db8::2]:5012', '192.0.2.12:5012'];
  const child = await open(f, id, home, peer);
  const connecting = f.call('connect', id, 'remote', true);
  function account(command, reply, owner = home, elapsed = 0) {
    f.accountReply(owner, { id, ...command }, JSON.stringify({ status: 200, body: { version: 1, ...reply } }),
      performance.now() - elapsed);
  }
  const control = cmd => f.call('home', id, JSON.stringify(cmd));
  function respond(reply) {
    const { op, sequence, json } = child.commands.at(-1);
    assert.equal(op, 'home');
    child.reply({ sequence, result: JSON.stringify(reply) });
    return JSON.parse(json);
  }
  const nomination = { host: peer, listener };
  const prepare = { op: 'prepare', generation: 1, slot: 2, listener };
  account({ action: 'homes' }, { homes: [nomination] }, peer);
  assert.equal(await control(prepare), '');
  const first = { host: home, listener: 'f'.repeat(64) };
  account({ action: 'homes' }, { homes: [first] });
  account({ action: 'homes' }, { homes: [{ ...first, listener: 'e'.repeat(64) }, nomination] });
  assert.equal(await control(prepare), '');
  account({ action: 'homes' }, { homes: [first, nomination] });
  assert.equal(await control({ ...prepare, listener: peer }), '');
  assert.equal(await control({ ...prepare, slot: 1 }), '');
  const preparing = control(prepare);
  respond(own);
  assert.deepEqual(JSON.parse(await preparing), own);

  const offer = { action: 'offerHome', generation: 1, host: peer, device: own };
  const request = { action: 'home', generation: 1, ...nomination, caller: own, callee: remote };
  const grant = { ...nomination, ready: true, addresses, ttlMs: 12000 };
  const allow = { ...prepare, op: 'allow', addresses, ttlMs: 12000, peer: remote };
  account(offer, { ...nomination, peer: remote });
  account(offer, { ...nomination, peer: own });
  account({ ...request, callee: own }, grant);
  assert.equal(await control(allow), '');
  account(request, grant, home, 15000);
  assert.equal(await control(allow), '');
  account(request, grant, home, 2000);
  assert.equal(await control({ ...allow, addresses: ['127.0.0.1:4444'] }), '');
  assert.equal(await control({ ...allow, peer: own }), '');
  assert.equal(await control({ ...allow, ttlMs: 12001 }), '');
  const allowed = control(allow);
  const sent = respond({ ok: true });
  assert.ok(sent.ttlMs > 0 && sent.ttlMs <= 10000);
  assert.deepEqual(sent.addresses, addresses);
  assert.equal(JSON.parse(await allowed).ok, true);
  assert.equal(await control(allow), '');
  assert.deepEqual(f.live, []);
  child.reply(true);
  assert.equal(await connecting, true);

  account(request, grant);
  const renewal = control(allow);
  respond({ ok: true });
  assert.equal(JSON.parse(await renewal).ok, true);
  const revoke = control({ op: 'revoke', generation: 1, slot: 2 });
  respond({ ok: true });
  assert.equal(JSON.parse(await revoke).ok, true);
  account({ action: 'homes' }, { homes: [first, nomination] });
  assert.equal(await control(prepare), '');
  account(request, grant);
  assert.equal(await control(allow), '');
  const status = control({ op: 'status' });
  await f.call('close', id);
  assert.equal(await status, '');
  assert.equal(child.killed, true);
  assert.equal(await control(prepare), '');
});

async function retryFixture(caller) {
  const f = fixture();
  const peer = 'b'.repeat(64);
  const child = await open(f, id, home, peer, caller);
  const connected = f.call('connect', id, 'remote', true);
  child.reply(true);
  await connected;
  const control = command => f.call('home', id, JSON.stringify(command));
  function answer(value, request = child.commands.at(-1)) {
    child.reply({ sequence: request.sequence, result: JSON.stringify(value) });
  }
  function account(command, body, owner = home) {
    f.accountReply(owner, { id, ...command }, JSON.stringify({ status: 200, body: { version: 1, ...body } }), performance.now());
  }
  function exchange(generation, local, remote, owner = home) {
    account(local ? { action: 'signal', generation, data: JSON.stringify(local) } : { action: 'sync' }, {
      active: { id, peer, state: 'connected', direction: caller ? 'outgoing' : 'incoming',
        signal: { generation, data: JSON.stringify(remote) } },
    }, owner);
  }
  const status = control({ op: 'status' });
  answer({ direct: 'lost', retry: 1, route: 2 });
  await status;
  return { child, control, answer, account, exchange, reset: f.reset };
}

test('retry uses only the new socket, the authenticated owner proof and the exact acknowledged signal pair', async () => {
  const { child, control, answer, account, exchange, reset } = await retryFixture(true);
  const local = { id: '1'.repeat(64), ips: ['192.0.2.50:6000'] };
  const remote = { id: '2'.repeat(64), ips: ['192.0.2.51:6001'] };
  const cmd = (op, extra) => control({ op, generation: 2, ...extra });
  const preparing = cmd('directPrepare');
  assert.equal(child.commands.at(-1).op, 'retry');
  answer(local);
  assert.deepEqual(JSON.parse(await preparing), local);
  assert.equal(await cmd('directPrepare'), '');
  const probe = { paired: home, home: JSON.parse(homeOffer) };
  const token = { generation: 2, endpoint: local.id };
  const grant = { owner: home, addresses: probe.home.ips, ttlMs: 4000 };
  account({ action: 'observe', ...token, generation: 1 }, grant);
  assert.equal(await cmd('directProbe', probe), '');
  account({ action: 'observe', ...token }, grant);
  const probing = cmd('directProbe', probe);
  answer({ ok: true });
  await probing;
  const confirm = { paired: home, report: { id: local.id, ips: [address] } };
  account({ action: 'observation', ...token }, { owner: home, endpoint: local.id, address });
  assert.equal(await cmd('directConfirm', { ...confirm, report: remote }), '');
  const confirming = cmd('directConfirm', confirm);
  const revised = { id: local.id, ips: [...local.ips, address] };
  answer(revised);
  await confirming;
  assert.equal(await cmd('directConfirm', confirm), '');
  exchange(2, local, remote);
  exchange(2, revised, remote, remote.id);
  assert.equal(await cmd('directAllow', { remote }), '');
  exchange(2, revised, remote);
  assert.equal(await cmd('directAllow', { remote: { ...remote, ips: [address] } }), '');
  const allowed = cmd('directAllow', { remote });
  answer({ ok: true });
  assert.equal(JSON.parse(await allowed).ok, true);
  assert.equal(await cmd('directAllow', { remote }), '');
  reset();
});

test('only the caller initiates a retry and revoke bypasses a blocked prepare', async () => {
  const { child, control, answer, exchange, reset } = await retryFixture(false);
  const prepare = { op: 'directPrepare', generation: 3 };
  const remote = { id: '2'.repeat(64), ips: ['192.0.2.51:6001'] };
  assert.equal(await control(prepare), '');
  exchange(3, null, remote);
  const pending = control(prepare);
  const first = child.commands.at(-1);
  const revoke = control({ op: 'directRevoke', generation: 3 });
  assert.equal(child.commands.at(-1).op, 'home');
  answer({ ok: true });
  assert.equal(JSON.parse(await revoke).ok, true);
  answer(remote, first);
  assert.equal(await pending, '');
  assert.equal(await control(prepare), '');
  assert.equal(await control({ ...prepare, generation: 2 }), '');
  reset();
});

test('a visual call requires the authenticated offer and a fresh local decision for each source', async t => {
  const peer = 'b'.repeat(64);
  let approvals = 0;
  const state = fixture(undefined, {
    focused: () => state.focused, visible: () => true,
    owner: () => ({ hwnd: '42', pid: 123 }),
    cameraAllowed: () => true,
    confirmCamera: async () => { approvals++; return { device: 'b'.repeat(16) }; },
    size: () => ({ width: 400, height: 300, scale: 1.5, zoomFactor: 1 }),
  });
  t.after(() => state.reset());
  state.allowed = true;
  const remote = JSON.stringify({ id: 'e'.repeat(64), ips: [address] });
  const local = JSON.stringify({ id: endpoint, ips: ['192.0.2.15:2000'] });
  const active = { id, state: 'connected', peer, mode: 'voice', direction: 'outgoing',
    peerMedia: { video: true, screenSend: true, screenReceive: true }, camera: false, screen: false };
  const page = (command, endpoint = home) => state.accountReply(endpoint, command, JSON.stringify({
    status: 200, body: { version: 1, callsHome: 1, active },
  }), performance.now());

  await state.call('permission');
  await assert.rejects(state.call('openMedia', id, true), /unavailable/);
  await state.call('permission');
  page({ action: 'sync' });
  const opening = state.call('openMedia', id, true, { hwnd: 'untrusted' });
  const child = state.workers.at(-1);
  assert.deepEqual(child.commands[0], { op: 'open', id, caller: true, media: { hwnd: '42', pid: 123 } });
  child.reply(local);
  assert.equal(await opening, local);
  active.signal = { generation: 1, data: remote };
  const signal = { action: 'signal', id, generation: 1, data: local };
  page(signal, peer);
  await assert.rejects(state.call('connect', id, remote, true), /unavailable/);
  page(signal);
  await assert.rejects(state.call('connect', id, local, true), /unavailable/);
  const connect = state.call('connect', id, remote, true);
  child.reply(true);
  await connect;

  assert.equal(await state.call('detachVisual', id, ''), false);
  const commands = [];
  let picker;
  let stoppedEpoch;
  let withdrawals;
  child.stdin.on('data', line => {
    const { op, sequence, json } = JSON.parse(line);
    if (op !== 'visual') return child.reply(true);
    const command = JSON.parse(json);
    commands.push(command);
    const respond = result => child.reply({ sequence, result: JSON.stringify(result) });
    if (command.rect === null && withdrawals) withdrawals.push(respond);
    else if (command.source === 'screen') picker = respond;
    else if (command.source === 'off') respond({ ok: true, epoch: stoppedEpoch });
    else if (command.op === 'status') respond({
      ready: true, generation: 1, local: 'off', remote: 'screen',
      remoteWidth: 1280, remoteHeight: 720, epoch: 999,
    });
    else respond({ ok: true });
  });
  assert.deepEqual(await state.call('visualStatus', id), {
    ready: true, generation: 1, local: 'off', remote: 'screen', remoteWidth: 1280, remoteHeight: 720,
  });
  assert.deepEqual(state.holds(), ['prevent-app-suspension']);
  const rect = { x: 4, y: 60, width: 392, height: 160, zoom: 2, panX: -5, panY: 0, hwnd: 'other' };
  assert.ok(await state.call('scene', id, rect));
  assert.deepEqual(state.holds(), ['prevent-app-suspension', 'prevent-display-sleep']);
  assert.deepEqual(commands.at(-1).rect, { x: 6, y: 90, width: 588, height: 240, zoom: 2, panX: -7.5, panY: 0 });
  const preview = { x: 303, y: 21, width: 89, height: 139, hwnd: 'untrusted' };
  assert.ok(await state.call('scene', id, { ...rect, preview }));
  assert.deepEqual(commands.at(-1).rect.preview, { x: 455, y: 32, width: 133, height: 208 });
  assert.equal(await state.call('scene', id, { ...rect, preview: { ...preview, x: 304 } }), false);
  assert.equal(commands.at(-1).rect, null);
  assert.equal(await state.call('scene', id, { ...rect, width: 500 }), false);
  assert.deepEqual(state.holds(), ['prevent-app-suspension']);
  assert.equal(commands.at(-1).rect, null);
  assert.equal(await state.call('camera', id, true, false), false);
  assert.ok(await state.call('camera', id, true, true));
  assert.equal(approvals, 1);
  assert.equal(commands.at(-1).device, 'b'.repeat(16));
  // Overlapping hide requests from recent layouts must never consume
  // the slot needed to release the actual capture device.
  withdrawals = [];
  const hiding = Array.from({ length: 4 }, () => state.call('scene', id, null));
  assert.ok(await state.call('camera', id, false));
  assert.equal(commands.at(-1).source, 'off');
  for (const reply of withdrawals) reply({ ok: true });
  withdrawals = undefined;
  await Promise.all(hiding);
  await state.call('visualStatus', id);
  const request = { action: 'screen', id, enabled: true };
  active.screen = true;
  page(request);
  assert.equal(await state.call('screen', id, true), false);
  await state.call('screenIntent', id);
  page(request, peer);
  assert.equal(await state.call('screen', id, true), false);
  assert.ok(await state.call('camera', id, true, true));
  await state.call('screenIntent', id);
  await state.call('camera', id, false);
  page(request);
  assert.equal(await state.call('screen', id, true), false, 'camera disappeared without an acknowledged epoch');
  assert.equal(await state.call('screen', id, true), false, 'the gesture cannot be replayed');
  assert.ok(await state.call('camera', id, true, true));
  await state.call('screenIntent', id);
  stoppedEpoch = 2;
  const stopping = state.call('camera', id, false);
  page(request);
  const sharing = state.call('screen', id, true);
  assert.ok(await stopping);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(commands.at(-1).expected, 2);
  assert.equal(typeof picker, 'function');
  picker({ ok: true });
  assert.ok(await sharing);
  assert.ok(await state.call('cameraIntent', id));
  stoppedEpoch = 4;
  assert.ok(await state.call('screen', id, false));
  active.screen = false;
  page({ action: 'screen', id, enabled: false });
  const priorApprovals = approvals;
  assert.ok(await state.call('camera', id, true, false));
  assert.equal(approvals, priorApprovals + 1);
  assert.equal(commands.at(-1).expected, 4);
  assert.equal(await state.call('cameraIntent', id), false);
  assert.ok(await state.call('camera', id, false));
  assert.equal(await state.call('camera', id, true, false), false, 'handoff cannot be replayed');
  assert.ok(await state.call('screenIntent', id));
  active.screen = true;
  page(request);
  const late = state.call('screen', id, true);
  assert.ok(await state.call('mute', id, true));
  await state.hide();
  assert.deepEqual(state.holds(), ['prevent-app-suspension']);
  picker({ ok: true });
  assert.equal(await late, false);
  assert.equal(await state.call('screen', id, true), false);
  assert.equal(commands.filter(c => c.source === 'screen').length, 2);
  assert.equal(commands.at(-2).source, 'off');
  assert.equal(commands.at(-1).rect, null);
  assert.ok(await state.call('alive', id));
});

test('dual video protects each gesture and never coalesces stops across sources', async t => {
  let allow = true;
  const state = fixture(undefined, {
    focused: () => true, visible: () => true, owner: () => ({ hwnd: '42', pid: 123 }),
    cameraAllowed: () => true, confirmCamera: async () => allow,
  });
  t.after(state.reset);
  state.allowed = true;
  const active = { id, peer: 'b'.repeat(64), state: 'connected', mode: 'voice', direction: 'outgoing',
    peerMedia: { video: true, screenSend: true, screenReceive: true } };
  const page = command => state.accountReply(home, command, JSON.stringify({
    status: 200, body: { version: 1, active },
  }), performance.now());
  await state.call('permission');
  page({ action: 'sync' });
  const opening = state.call('openMedia', id, true);
  const child = state.workers.at(-1);
  child.reply(proof);
  await opening;
  active.signal = { generation: 1, data: homeOffer };
  page({ action: 'signal', id, generation: 1, data: proof });
  const connect = state.call('connect', id, homeOffer, true);
  child.reply(true);
  await connect;

  let pick, hold = false;
  const stops = [], delayed = [], revoked = [], grants = [];
  const view = { ready: true, dual: true, generation: 1, local: 'off', remote: 'screen', remoteCamera: true };
  child.stdin.on('data', line => {
    const { op, sequence, json } = JSON.parse(line);
    if (op !== 'visual') return child.reply(true);
    const cmd = JSON.parse(json);
    const reply = result => child.reply({ sequence, result: JSON.stringify(result) });
    if (cmd.op === 'status') {
      grants.push([cmd.camera, cmd.screen]);
      return reply(view);
    }
    if (cmd.op === 'withdraw') revoked.push(cmd.track);
    if (cmd.source === 'screen') { pick = reply; return; }
    if (cmd.source === 'off') {
      stops.push(cmd.track);
      if (hold) { delayed.push(reply); return; }
    }
    reply({ ok: true });
  });
  assert.deepEqual(await state.call('visualStatus', id), { ...view, localCamera: false });
  const startShare = async () => {
    assert.ok(await state.call('screenIntent', id));
    active.screen = true;
    page({ action: 'screen', id, enabled: true });
    return state.call('screen', id, true);
  };
  assert.ok(await state.call('camera', id, true, true));
  assert.equal(await state.call('screen', id, true), false);
  const cancelled = startShare();
  await new Promise(resolve => setImmediate(resolve));
  pick({ ok: false });
  assert.equal(await cancelled, false);
  assert.deepEqual(stops, ['screen']);
  assert.equal(await state.call('camera', id, true, true), false, 'camera remained active');
  const sharing = startShare();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(await state.call('camera', id, false));
  pick({ ok: true });
  assert.ok(await sharing, 'camera stop does not cancel screen picker');
  assert.equal(await state.call('camera', id, true, false), false);
  allow = false;
  assert.equal(await state.call('camera', id, true, true), false);
  assert.equal(await state.call('screenIntent', id), false, 'sharing survived camera denial');
  allow = true;
  assert.ok(await state.call('camera', id, true, true));
  view.local = 'screen';
  view.localCamera = true;
  assert.deepEqual(await state.call('visualStatus', id), view);
  assert.deepEqual(grants.at(-1), [true, true]);
  active.peerMedia.screenSend = false;
  page({ action: 'sync' });
  assert.deepEqual(revoked, ['screen']);
  assert.deepEqual(await state.call('visualStatus', id), { ...view, remote: 'camera' });
  assert.deepEqual(grants.at(-1), [true, false]);
  hold = true;
  const release = [state.call('camera', id, false), state.call('screen', id, false), state.hide()];
  assert.deepEqual(stops, ['screen', 'camera', 'camera', 'screen', undefined]);
  for (const reply of delayed.reverse()) reply({ ok: true });
  await Promise.all(release);
  active.peerMedia.video = false;
  page({ action: 'sync' });
  active.peerMedia.video = true;
  page({ action: 'sync' });
  assert.deepEqual(revoked, ['screen', 'camera']);
  assert.equal((await state.call('visualStatus', id)).remote, 'off');
  assert.deepEqual(grants.at(-1), [false, false]);
  assert.ok(await state.call('alive', id));
});

test('an ordinary caller can upgrade only the same authenticated audio session without starting a camera', async t => {
  const peer = 'b'.repeat(64);
  const host = { visible: () => true, focused: () => true, cameraAllowed: () => true,
    confirmCamera: assert.fail, owner: () => ({ hwnd: '42', pid: 123 }) };
  const f = fixture(undefined, host);
  t.after(f.reset);
  f.allowed = true;
  const remote = JSON.stringify({ id: 'e'.repeat(64), ips: [address] });
  const active = { id, peer, state: 'connected', direction: 'outgoing', mode: 'voice' };
  const page = (command, node = home) => f.accountReply(node, command,
    JSON.stringify({ status: 200, body: { version: 1, active } }), performance.now());
  const sync = { action: 'sync' };
  await f.call('permission');
  page(sync);
  const opening = f.call('open', id, true);
  const child = f.workers[0];
  child.reply(proof);
  assert.equal(await opening, proof);
  active.signal = { generation: 1, data: remote };
  page({ action: 'signal', id, data: proof, generation: 1 });
  const connect = f.call('connect', id, remote, false);
  child.reply(true);
  assert.ok(await connect);
  const upgrade = (event = '') => f.call('adoptVisual', id, event);
  assert.equal(await upgrade(), false);
  active.peerMedia = { video: true, screenSend: true, screenReceive: true };
  page(sync, peer);
  assert.equal(await upgrade(), false);
  page(sync);
  assert.equal(await upgrade('forged-event'), false);
  assert.equal(child.commands.length, 2);
  const answer = result => child.reply({ sequence: child.commands.at(-1).sequence, result: JSON.stringify(result) });
  const waiting = upgrade();
  assert.deepEqual(JSON.parse(child.commands.at(-1).json), { op: 'upgrade', media: host.owner() });
  assert.equal(await upgrade(), false);
  answer({ ok: false });
  assert.equal(await waiting, false);
  const pending = upgrade();
  answer({ ok: true });
  assert.ok(await pending);
  const checking = f.call('visualStatus', id);
  answer({ ready: true, generation: 1, local: 'off', remote: 'off' });
  assert.equal((await checking).ready, true);
  assert.deepEqual(f.holds(), ['prevent-app-suspension']);
  assert.equal(await f.call('camera', id, true, false), false);
  assert.equal(f.workers.length, 1);
  assert.equal(child.commands.length, 5);
  async function sources(local, remote) {
    const pending = f.call('visualStatus', id);
    answer({ ready: true, generation: 1, local, remote });
    await pending;
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await sources('camera', 'off');
  f.background();
  assert.deepEqual(f.holds(), ['prevent-app-suspension', 'prevent-display-sleep']);
  t.mock.timers.tick(10001);
  assert.deepEqual(f.holds(), ['prevent-app-suspension']);
  await sources('screen', 'off');
  assert.deepEqual(f.holds(), ['prevent-app-suspension', 'prevent-display-sleep']);
  await sources('off', 'camera');
  assert.deepEqual(f.holds(), ['prevent-app-suspension']);
  await sources('off', 'off');
  assert.deepEqual(f.holds(), ['prevent-app-suspension']);
  assert.equal(await f.call('detachVisual', id, 'foreign-event'), false);
  const stop = child.commands.length;
  delete active.peerMedia;
  page(sync);
  const detach = f.call('detachVisual', id, '');
  const revoked = child.commands.slice(stop);
  assert.deepEqual(revoked.map(command => JSON.parse(command.json).op), ['source', 'scene', 'detach']);
  for (const command of revoked) child.reply({ sequence: command.sequence, result: '{"ok":true}' });
  assert.ok(await detach);
  active.peerMedia = { video: true, screenSend: true, screenReceive: true };
  page(sync);
  assert.equal(await upgrade(), false);
  assert.equal(await f.call('camera', id, true, true), false);
  const alive = f.call('alive', id);
  child.reply(true);
  assert.ok(await alive);
  f.reset();
  assert.deepEqual(f.holds(), []);
});

test('camera arrival refreshes on idle sync without repeating the presenter proof', async () => {
  const { readiness } = require('../electron/voice-visual.cjs');
  let camera = false, checks = 0;
  const events = [];
  const gate = readiness(async () => { checks++; return true; },
    (...event) => events.push(event), async () => camera);
  const sync = async (sent, active = null) => {
    gate.sync('a', sent, JSON.stringify({ status: 200, body: { version: 1, active } }));
    await new Promise(resolve => setImmediate(resolve));
  };
  await sync(1);
  camera = true;
  await sync(50);
  await sync(16000, {});
  assert.deepEqual(events, [[true, false]]);
  await sync(17000);
  assert.deepEqual(events, [[true, false], [true, true]]);
  assert.equal(checks, 1);
});

test('only an authenticated session can activate the presenter once and stale probes are discarded', async () => {
  const { readiness } = require('../electron/voice-visual.cjs');
  const pending = [], events = [];
  const gate = readiness(() => new Promise(resolve => pending.push(resolve)), ready => events.push(ready));
  const ok = JSON.stringify({ status: 200, body: { version: 1 } });
  const denied = JSON.stringify({ status: 401 });
  gate.sync('a', 1, denied);
  assert.equal(pending.length, 0);
  gate.sync('a', 2, ok);
  gate.sync('a', 3, ok);
  assert.equal(gate.ready(), false);
  assert.equal(pending.length, 1);
  gate.sync('b', 4, ok);
  gate.sync('a', 3, ok);
  assert.equal(pending.length, 2);
  pending.shift()(true);
  await Promise.resolve();
  assert.equal(gate.ready(), false);
  pending.shift()(true);
  await Promise.resolve();
  assert.equal(gate.ready(), true);
  gate.sync('b', 5, ok);
  assert.equal(pending.length, 0);
  gate.sync('b', 6, denied);
  assert.deepEqual(events, [true, false]);
  assert.equal(gate.ready(), false);
  gate.sync('c', performance.now() + 1, ok);
  gate.reset();
  pending.shift()(true);
  await Promise.resolve();
  assert.equal(gate.ready(), false);
});

test('a foreground group invitation has its own ringtone grant, independent from direct sync', async () => {
  let audible = false;
  const f = fixture({ audible: () => audible }, undefined, true);
  const update = (action, active) => f.accountReply(home, { action, op: 'sync' },
    JSON.stringify({ status: 200, body: { version: 1, active } }));
  const invite = { id, group: 'group:alice:trip', state: 'invited', expiresAt: Date.now() + 15000 };
  update('group', invite);
  assert.equal(await f.call('tone', id, 'incoming'), false);
  assert.equal(f.tones.length, 0);
  audible = true;
  update('group', { ...invite, expiresAt: Date.now() - 1 });
  assert.equal(await f.call('tone', id, 'incoming'), false);
  update('group', invite);
  assert.equal(await f.call('tone', id, 'ringback'), false);
  assert.equal(await f.call('tone', id, 'incoming'), true);
  update('sync', null);
  assert.equal(f.tones[0].child.killed, false);
  update('group', null);
  assert.equal(f.tones[0].child.killed, true);
  update('sync', { id: other, direction: 'incoming', state: 'ringing', expiresAt: invite.expiresAt });
  assert.equal(await f.call('tone', other, 'incoming'), true);
  update('group', invite);
  assert.equal(await f.call('tone', id, 'incoming'), false);
  assert.equal(f.tones[1].child.killed, false);
  update('sync', { id: other, state: 'ringing', ringEvent: 'system-handled', expiresAt: invite.expiresAt });
  update('group', invite);
  assert.equal(f.tones[1].child.killed, true);
  assert.equal(await f.call('tone', id, 'incoming'), false);
  f.reset();
  assert.equal(f.workers.length, 0);
});

test('camera selection stays local and requires explicit approval on a visible window', async () => {
  const { confirmCamera } = require('../electron/voice.cjs');
  const cameras = [{ name: 'Desk', id: 'a'.repeat(16) }, { name: 'A&B\n', id: 'b'.repeat(16) }];
  let options = cameras, visible = true, focus = true, click = true, opened = 0;
  const ask = () => confirmCamera('helper', { isFocused: () => focus }, () => visible, {
    Menu: { buildFromTemplate(rows) {
      opened++;
      assert.equal(rows[2].label, '2. A&&B');
      return { popup({ callback }) { if (click) rows[2].click(); callback(); } };
    } },
    dialog: { async showMessageBox() {
      opened++;
      focus = false;
      setImmediate(() => { focus = true; });
      return { response: click ? 1 : 0 };
    } },
  }, (_, args, opts, done) => {
    assert.deepEqual(args, ['--camera-options']);
    done(null, JSON.stringify(options));
    return {};
  });
  assert.deepEqual(await ask(), { device: cameras[1].id });
  click = false;
  assert.equal(await ask(), false);
  options = cameras.slice(0, 1);
  click = true;
  assert.deepEqual(await ask(), { device: cameras[0].id });
  options = [];
  assert.equal(await ask(), false);
  options = [cameras[0], cameras[0]];
  assert.equal(await ask(), false);
  visible = false;
  options = cameras;
  assert.equal(await ask(), false);
  assert.equal(opened, 3);
});
