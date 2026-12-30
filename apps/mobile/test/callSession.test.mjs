import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls, hasVoiceEngine } from '../callSession.ts';
import { callable } from '../calling.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const invite = { id: 'call', peer: 'other', direction: 'incoming', state: 'ringing', signal: null };
function device(options = {}) {
  const requests = [], media = [], failures = [];
  let view, revision = 0, approved = true, alive = true;
  const page = { version: 1, peers: ['other'], active: options.active ?? null, history: [], missed: 0, seen: 0 };
  const engine = {
    ...options.visual,
    voiceHome: options.control,
    voicePermission: async () => { media.push('permission'); return options.permission ?? true; },
    voiceOpen: async () => { media.push('open'); return 'local'; },
    voiceConnect: async (id, remote) => { media.push(remote); return true; },
    voiceClose: async () => { media.push('close'); },
    voiceMute: async (id, value) => { media.push(['mute', value]); return true; },
    voiceAlive: async () => alive,
  };
  const calls = createCalls({
    approved: peer => approved && peer === 'other', uuid: () => 'call', prepareAudio: options.prepare,
    homes: options.control && (() => ({
      route: async report => { report?.(options.direct()); return 'peerHome'; },
      stop() {},
    })),
    screenRequiresContinuation: options.phone, mediaVersion: options.mediaVersion, continuation: options.continuation,
    ownerURL: options.ownerURL, observation: options.observation,
    publish: actions => { view = actions; }, failed: error => failures.push(error), engine,
    request: async command => {
      requests.push(command);
      if (command.action === 'signal' && command.generation > 1) await options.post?.();
      switch (command.action) {
        case 'invite': page.active = { ...invite, direction: 'outgoing' }; break;
        case 'accept': page.active = { ...page.active, state: 'connected', camera: command.mode === 'video' }; break;
        case 'camera': page.active.camera = command.enabled; break;
        case 'screen':
          if (command.enabled) await options.reserve?.();
          page.active.screen = command.enabled;
          break;
        case 'cancel': case 'decline': case 'end': page.active = null; break;
        case 'seen': page.missed = 0; page.seen = command.through; break;
      }
      if (command.holding) return { version: 1, peers: [], active: structuredClone(page.active), history: [] };
      return structuredClone(page);
    },
  });
  return {
    page, media, requests, failures, calls, engine, get view() { return view; },
    wake: () => { calls.wake(++revision); return settle(); },
    revoke() { approved = false; calls.tick(); },
    tick(healthy) { alive = healthy; calls.tick(); return settle(); },
  };
}

test('a system invitation has one owner through answer, mute, end and foreground teardown', async () => {
  const actions = [];
  const status = { state: 'idle', active: false, pairing: 'paired' };
  const active = { ...invite, ringEvent: 'event', expiresAt: Date.now() + 29000 };
  let releases = 0;
  const d = device({ active, prepare: async () => { releases++; }, visual: {
    voiceTone: async (_, cue) => { actions.push(cue); return true; },
    incomingCallsSupported: true, ringStatus: async () => JSON.stringify(status),
    ringPresent: async event => { actions.push(event); return true; },
    ringAction: async (id, action) => { actions.push([id, action]); return true; },
  } });
  await d.wake();
  await d.wake();
  assert.equal(d.view.current, undefined);
  assert.equal(d.view.busy, true);
  d.view.answer('call', 'voice');
  d.view.start('other', 'voice');
  assert.deepEqual(actions, ['event']);
  assert.equal(releases, 0);
  assert.deepEqual(d.media, []);
  Object.assign(status, { state: 'connected', active: true, callId: 'call', muted: false });
  d.page.active = { ...active, state: 'connected', answeredAt: Date.now() };
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.audioClaimed, true);
  d.view.mute('call', true);
  status.muted = true;
  await d.tick(true);
  assert.equal(d.view.current.muted, true);
  d.view.end('call');
  d.calls.dispose();
  assert.deepEqual(actions, ['event', ['call', 'mute'], ['call', 'end']]);
  assert.equal(releases, 1);
  assert.deepEqual(d.media, []);
  assert.ok(d.requests.every(request => request.action === 'sync'));
});

test('outgoing ringing never restarts on sync and a decline has one terminal cue', async t => {
  const heard = [];
  const d = device({ visual: { voiceTone: async (_, cue) => { heard.push(cue); return true; } } });
  t.after(() => d.calls.dispose());
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  assert.deepEqual(heard, ['connecting']);
  d.page.active.ringing = true;
  await d.wake();
  await d.wake();
  assert.deepEqual(heard, ['connecting', 'ringback']);
  d.page.history.push({ ...d.page.active, outcome: 'declined', answeredAt: null, seq: 1 });
  d.page.active = null;
  await d.wake();
  await d.wake();
  assert.deepEqual(heard, ['connecting', 'ringback', 'busy']);
});

test('older runtimes and voice-only peers never offer or dispatch camera calls', async () => {
  const d = device();
  await d.wake();
  assert.equal(hasVoiceEngine({ ...d.engine, voiceMute: undefined }), false);
  assert.equal(hasVoiceEngine({ ...d.engine, voiceSupported: false }), false);
  const peer = { id: 'other' };
  const ctx = { account: { id: 'me' }, contacts: [peer], calls: { ...d.view, video: true } };
  assert.equal(callable(ctx, peer, 'voice'), true);
  assert.equal(callable(ctx, peer, 'video'), false);
  d.view.start('other', 'video');
  d.view.start('unsupported', 'voice');
  assert.deepEqual(d.media, []);
  assert.equal(d.requests.length, 1);
});

test('ringing, a lost answer race, or a stale connected snapshot cannot start capture', async () => {
  const grant = Promise.withResolvers();
  const d = device({ active: invite, permission: grant.promise });
  await d.wake();
  assert.equal(d.view.current.phase, 'incoming');
  assert.deepEqual(d.media, []);
  d.view.answer('call', 'voice');
  d.page.active = null;
  await d.wake();
  grant.resolve(true);
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'sync']);
  d.page.active = { ...invite, state: 'connected', signal: { generation: 1, data: 'remote' } };
  await d.wake();
  assert.deepEqual(d.media, ['permission']);
});

test('explicit answer, live mute, recovery, revocation and old callbacks are scoped to one call', async () => {
  const d = device({ active: invite });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'accept', 'signal']);
  assert.deepEqual(d.media, ['permission', 'open']);
  d.page.active.signal = { generation: 1, data: 'remote' };
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  const old = d.view;
  old.mute('call', true);
  await settle();
  assert.equal(d.view.current.muted, true);
  await d.tick(false);
  assert.equal(d.view.current.phase, 'reconnecting');
  await d.tick(true);
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  d.revoke();
  await settle();
  old.answer('call', 'voice');
  old.start('other', 'voice');
  assert.deepEqual(d.media, ['permission', 'open', 'remote', ['mute', false], ['mute', true], 'close']);
  assert.equal(d.view.current, undefined);
});

test('retry preserves the active call and mute, only dialing an acknowledged matching generation', async () => {
  for (const caller of [true, false]) {
    const ops = [];
    const send = Promise.withResolvers();
    let state = 'up';
    const d = device({
      active: caller ? undefined : invite, direct: () => state, post: () => send.promise,
      control: async (_, json) => {
        const op = JSON.parse(json);
        ops.push(op);
        return JSON.stringify(op.op === 'directPrepare' ? { id: 'fresh', ips: [] } : { ok: true });
      },
    });
    d.page.callsHome = 1;
    await d.wake();
    if (caller) d.view.start('other', 'voice');
    else d.view.answer('call', 'voice');
    await settle();
    d.view.mute('call', true);
    d.page.active.state = 'connected';
    d.page.active.signal = { generation: 1, data: 'original' };
    await d.wake();
    assert.equal(d.view.current.route, 'peerHome');
    state = 'lost';
    await d.tick(true);
    assert.equal(ops.length, caller ? 1 : 0);
    d.page.active.signal = { generation: 2, data: JSON.stringify({ id: 'replacement', ips: [] }) };
    if (!caller) await d.wake();
    await d.tick(true);
    assert.deepEqual(ops, [{ op: 'directPrepare', generation: 2 }]);
    assert.equal(d.requests.at(-1).generation, 2);
    send.resolve();
    await settle();
    await d.tick(true);
    await d.tick(true);
    assert.equal(ops.length, 2);
    assert.deepEqual(ops[1], { op: 'directAllow', generation: 2, remote: { id: 'replacement', ips: [] } });
    assert.equal(d.view.current.muted, true);
    assert.deepEqual(d.media, ['permission', 'open', 'original']);
    d.calls.dispose();
  }
});

test('an unanswered fresh offer is revoked without ending a healthy private route', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const ops = [];
  const d = device({
    direct: () => ops.length === 1 ? 'pending' : 'lost',
    control: async (_, command) => {
      ops.push(JSON.parse(command).op);
      return '{"id":"new","ips":[]}';
    },
  });
  d.page.callsHome = 1;
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  d.page.active.state = 'connected';
  d.page.active.signal = { generation: 1, data: 'original' };
  await d.wake();
  // The peer starts discovery after receiving our offer. IPv4 can take
  // three seconds on each side while Iroh waits for IPv6.
  t.mock.timers.tick(8100);
  await d.tick(true);
  assert.deepEqual(ops, ['directPrepare']);
  t.mock.timers.tick(5000);
  await d.tick(true);
  assert.deepEqual(ops, ['directPrepare', 'directRevoke']);
  t.mock.timers.tick(1000);
  await d.tick(true);
  assert.equal(d.requests.at(-1).generation, 3);
  assert.equal(d.view.current.route, 'peerHome');
  assert.equal(d.view.current.phase, 'active');
  d.calls.dispose();
});

test('a cancelled audio handoff cannot revive a call or start the microphone', async () => {
  const release = Promise.withResolvers();
  const d = device({ active: invite, prepare: () => release.promise });
  await d.wake();
  assert.equal(d.view.audioClaimed, false);
  d.view.answer('call', 'voice');
  await settle();
  assert.equal(d.view.audioClaimed, true);
  d.view.end('call');
  release.resolve();
  await settle();
  assert.equal(d.view.audioClaimed, false);
  assert.deepEqual(d.requests.map(r => r.action), ['sync', 'decline']);
  assert.deepEqual(d.media, ['permission']);
});

test('ringing mute survives a late offer and signaling recovery', async () => {
  const d = device();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  d.view.mute('call', true);
  d.page.active.state = 'connected';
  d.page.active.signal = { generation: 1, data: 'answer' };
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  assert.deepEqual(d.media, ['permission', 'open', 'answer']);
  await d.tick(false);
  await d.tick(true);
  assert.equal(d.view.current.muted, true);
  d.calls.dispose();
});

test('invite and hangup wait for consent, then call history advances only the calls cursor', async () => {
  const d = device();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  assert.equal(d.view.current.phase, 'calling');
  assert.deepEqual(d.media, ['permission']);
  d.view.end('call');
  await settle();
  assert.equal(d.requests.at(-1).action, 'cancel');
  d.page.history = [{ seq: 17, id: 'prior', peer: 'other', direction: 'incoming', startedAt: 100, answeredAt: null, endedAt: 200, outcome: 'missed' }];
  d.page.missed = 1;
  await d.wake();
  assert.equal(d.view.missed, 1);
  d.view.openHistory();
  await settle();
  assert.deepEqual(d.requests.at(-1), { action: 'seen', through: 17 });
  assert.equal(d.view.missed, 0);
  assert.equal(d.view.history[0].durationMs, 0);
  const old = d.view;
  d.calls.dispose();
  old.start('other', 'voice');
  assert.equal(d.view, undefined);
  assert.deepEqual(d.media, ['permission']);
});

test('Android permission resumes only after confirming the same still-ringing call', async () => {
  for (const valid of [false, true]) {
    const grant = Promise.withResolvers();
    const d = device({ active: invite, permission: grant.promise });
    await d.wake();
    d.view.answer('call', 'voice');
    assert.equal(d.calls.pauseForPermission(), true);
    grant.resolve(true);
    await d.tick(true);
    assert.deepEqual(d.media, ['permission']);
    if (!valid) d.page.active = null;
    await d.wake();
    assert.deepEqual(d.requests.map(r => r.action), valid
      ? ['sync', 'sync', 'accept', 'signal'] : ['sync', 'sync']);
    assert.equal(d.calls.pauseForPermission(), false);
    d.calls.dispose();
  }
});

test('losing the last route gives thirty seconds from the first loss report', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = device({ active: invite });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  d.page.active.signal = { generation: 1, data: 'remote' };
  await d.wake();
  t.mock.timers.tick(2000);
  await d.tick(false);
  t.mock.timers.tick(29999);
  await d.tick(false);
  assert.equal(d.view.current.phase, 'reconnecting');
  assert.equal(d.media.includes('close'), false);
  t.mock.timers.tick(1);
  await d.tick(false);
  assert.equal(d.view.current.failure, 'Connection lost');
  d.view.end('call');
  assert.equal(d.view.current, undefined);
  assert.equal(d.media.at(-1), 'close');
  assert.equal(d.requests.at(-1).action, 'end');
});

test('reopening without a push restores missed, cancelled and answered calls without ringing again', async () => {
  const d = device({ visual: {
    incomingCallsSupported: true, ringPresent: assert.fail, voiceTone: assert.fail,
    ringStatus: async () => '{"active":false}',
  } });
  d.page.history = ['missed', 'canceled', 'completed'].map((outcome, index) => ({
    seq: index + 1, id: 'prior-' + index, direction: 'incoming', peer: 'other',
    startedAt: 100, answeredAt: index === 2 ? 150 : null, endedAt: 200, outcome,
  }));
  d.page.missed = 1;
  await d.wake();
  await d.wake();
  assert.deepEqual(d.view.history.map(row => [row.outcome, row.durationMs]),
    [['completed', 50], ['cancelled', 0], ['missed', 0]]);
  assert.equal(d.view.missed, 1);
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.media, []);
  assert.deepEqual(d.failures, []);
});

test('unchanged mailbox wakes skip calls and an empty heartbeat preserves visible history', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = device();
  const row = { seq: 17, id: 'prior', peer: 'other', direction: 'incoming', startedAt: 100, answeredAt: null, endedAt: 200, outcome: 'missed' };
  d.page.history = [row];
  await d.wake();
  const previous = d.view;
  d.page.history = [];
  for (let i = 0; i < 100; i++) d.calls.wake(1);
  await settle();
  assert.equal(d.requests.length, 1);
  t.mock.timers.tick(15000);
  await d.tick(true);
  assert.deepEqual(d.requests.at(-1), { action: 'sync', after: 17 });
  assert.equal(d.view, previous);
  d.page.history = [{ ...row, seq: 18, id: 'next' }];
  await d.wake();
  assert.deepEqual(d.view.history.map(r => r.id), ['next', 'prior']);
  d.calls.dispose();
});

test('only an accepted call can probe its own account and signal a verified same-socket result', async () => {
  const owner = 'a'.repeat(64), endpoint = 'b'.repeat(64);
  const local = JSON.stringify({ id: endpoint, ips: ['192.0.2.1:9000'] });
  const observed = JSON.stringify({ id: endpoint, ips: ['192.0.2.2:9000'] });
  for (const outcome of ['ok', 'old', 'wrong-owner', 'wrong-device', 'cancel']) {
    const log = [];
    const d = device({
      active: invite, ownerURL: 'iroh://' + owner,
      observation: async ({ action, id, generation, endpoint: sender }) => {
        log.push(action);
        assert.deepEqual([id, generation, sender], ['call', 1, endpoint]);
        if (action === 'observe') return {
          version: 1, owner: outcome === 'wrong-owner' ? endpoint : owner,
          addresses: ['192.0.2.3:4433'], ttlMs: 5000,
        };
        return { version: 1, owner, endpoint: outcome === 'wrong-device' ? owner : endpoint, address: '192.0.2.2:9000' };
      },
    });
    Object.assign(d.engine, {
      voiceOpen: async () => local,
      voiceProbe: async (_, paired, home) => {
        log.push('probe');
        assert.equal(paired, owner);
        assert.equal(JSON.parse(home).id, owner);
        if (outcome === 'cancel') d.view.end('call');
        return true;
      },
      voiceConfirm: async (_, paired, report) => {
        log.push('confirm');
        assert.equal(paired, owner);
        assert.equal(report, observed);
        return observed;
      },
      voiceConnectObserved: async () => { log.push('connect'); return true; },
    });
    if (outcome !== 'old') d.page.callsObservation = 1;
    await d.wake();
    assert.deepEqual(log, []);
    d.view.answer('call', 'voice');
    await settle();
    const signal = d.requests.find(c => c.action === 'signal');
    if (outcome === 'cancel') assert.equal(signal, undefined);
    else {
      assert.equal(signal.data, outcome === 'ok' ? observed : local);
      d.page.active.signal = { generation: 1, data: 'peer' };
      await d.wake();
    }
    assert.deepEqual(log, {
      ok: ['observe', 'probe', 'observation', 'confirm', 'connect'],
      old: [], 'wrong-owner': ['observe'], 'wrong-device': ['observe', 'probe', 'observation'],
      cancel: ['observe', 'probe'],
    }[outcome]);
    d.calls.dispose();
  }
});

test('calling or answering goes straight to OS permission and honors denial', async () => {
  for (const incoming of [false, true]) {
    const d = device({ active: incoming ? invite : null, permission: false });
    await d.wake();
    assert.deepEqual(d.media, []);
    if (incoming) d.view.answer('call', 'voice');
    else d.view.start('other', 'voice');
    await settle();
    assert.deepEqual(d.media, ['permission']);
    assert.deepEqual(d.requests.map(r => r.action), ['sync']);
    d.calls.dispose();
  }
});

function visualDevice(incoming = false, screen = false, reserve, continuation, phone = false) {
  const actions = [];
  const capabilities = { video: true, screenSend: screen, screenReceive: true };
  const state = { ready: true, local: 'off', remote: 'off', generation: 1 };
  const d = device({
    mediaVersion: () => 1,
    reserve, continuation, phone,
    active: incoming ? { ...invite, mode: 'video', peerMedia: capabilities } : null,
    visual: {
      videoSupported: true, screenReceiveSupported: true, screenSendSupported: screen,
      voiceMediaPermission: async () => { actions.push('cameraPermission'); return true; },
      voiceOpenMedia: async () => { actions.push('openMedia'); return 'local'; },
      voiceVisualStatus: async () => ({ ...state }),
      voiceCamera: async (_, on) => {
        actions.push(on ? 'startCamera' : 'stopCamera');
        state.localCamera = on;
        if (!state.dual || state.local !== 'screen') state.local = on ? 'camera' : 'off';
        return true;
      },
      voiceScreen: async (_, on) => {
        actions.push(on ? 'picker' : 'stopShare');
        state.local = on ? 'screen' : state.dual && state.localCamera ? 'camera' : 'off';
        return true;
      },
    },
  });
  d.page.videoPeers = ['other'];
  async function connect(peerMedia = capabilities) {
    d.page.active.peerMedia = peerMedia;
    d.page.active.state = 'connected';
    d.page.active.signal = { generation: 1, data: 'remote' };
    await d.wake();
    await d.tick(true);
  }
  return { d, state, actions, connect };
}

test('a video invite can be answered without ever opening the local camera', async () => {
  const { d, actions, connect, state } = visualDevice(true);
  await d.wake();
  assert.equal(d.view.current.kind, 'video');
  d.view.answer('call', 'voice');
  await settle();
  state.remote = 'camera';
  await connect();
  assert.equal(d.view.current.visual.remote, 'camera');
  assert.equal(d.view.current.visual.local, 'off');
  assert.deepEqual(actions, ['openMedia']);
  assert.equal(d.requests.find(x => x.action === 'accept').mode, undefined);
  d.calls.dispose();
});

test('dual video keeps both cameras through sharing, and independently stops each track', async () => {
  const { d, actions, connect, state } = visualDevice(false, true);
  Object.assign(state, { dual: true, remote: 'camera', remoteCamera: true });
  await d.wake();
  d.view.start('other', 'video');
  await settle();
  await connect();
  d.view.screen('call', true);
  await settle();
  await d.tick(true);
  assert.equal(d.view.current.visual.local, 'screen');
  assert.equal(d.view.current.visual.localCamera, true);
  d.view.screen('call', false);
  await settle();
  assert.equal(d.view.current.visual.local, 'camera');
  assert.deepEqual(actions.slice(2), ['startCamera', 'picker', 'stopShare']);

  d.view.screen('call', true);
  await settle();
  d.view.camera('call', false);
  await settle();
  assert.equal(d.view.current.visual.localCamera, false);
  assert.equal(d.view.current.visual.local, 'screen');
  d.view.camera('call', true);
  await settle();
  await d.tick(true);
  assert.equal(d.view.current.visual.local, 'screen');
  assert.equal(d.view.current.visual.localCamera, true);
  state.generation++;
  await d.tick(true);
  assert.deepEqual(actions.slice(-2), ['stopCamera', 'stopShare']);
  assert.equal(d.view.current.visual.local, 'off');
  state.remote = 'screen';
  await d.tick(true);
  assert.equal(d.view.current.visual.remote, 'screen');
  assert.equal(d.view.current.visual.remoteCamera, true);
  assert.equal(d.view.current.visual.localCamera, false);
  d.calls.dispose();
});

test('a canceled picker leaves the camera alone, and a late grant never resurrects it', async () => {
  for (const accepted of [false, true]) {
    const { d, actions, connect, state } = visualDevice(false, true);
    state.dual = true;
    const picker = Promise.withResolvers();
    const screen = d.engine.voiceScreen;
    d.engine.voiceScreen = async (id, on) => {
      if (on && !await picker.promise) return false;
      return screen(id, on);
    };
    await d.wake();
    d.view.start('other', 'video');
    await settle();
    await connect();
    d.view.screen('call', true);
    await settle();
    if (accepted) d.view.camera('call', false);
    picker.resolve(accepted);
    await settle();
    await d.tick(true);
    assert.equal(d.view.current.visual.local, accepted ? 'screen' : 'camera');
    assert.equal(d.view.current.visual.localCamera, !accepted);
    assert.equal(d.view.current.visual.pending, false);
    assert.equal(actions.filter(action => action === 'startCamera').length, 1);
    d.calls.dispose();
  }
});

test('sharing replaces the camera once, preserves mute and cannot outlive a canceled switch', async () => {
  for (const cancel of [true, false]) {
    const { d, actions, connect } = visualDevice(false, true);
    const stop = Promise.withResolvers();
    const camera = d.engine.voiceCamera;
    d.engine.voiceCamera = async (id, on) => {
      if (!on) await stop.promise;
      return camera(id, on);
    };
    d.engine.flipCameraSupported = false;
    d.engine.voiceFlipCamera = assert.fail;
    d.engine.voiceScreenIntent = () => { actions.push('intent'); return true; };
    await d.wake();
    d.view.start('other', 'video');
    await settle();
    await connect();
    assert.equal(d.view.current.visual.local, 'camera');
    assert.equal(d.view.flipCamera, undefined);
    d.view.mute('call', true);
    await settle();
    d.view.screen('call', true);
    d.view.screen('call', true);
    assert.equal(d.view.current.visual.pendingSource, 'screen');
    assert.equal(actions.at(-1), 'intent');
    if (cancel) d.view.screen('call', false);
    stop.resolve();
    await settle();
    assert.equal(d.view.current.muted, true);
    assert.deepEqual(actions.slice(3), cancel ? ['intent', 'stopShare', 'stopCamera'] : ['intent', 'stopCamera', 'picker']);
    assert.equal(d.view.current.visual.local, cancel ? 'off' : 'screen');
    if (!cancel) {
      d.view.minimize('call', true);
      d.view.screen('call', false);
      await settle();
      assert.equal(d.view.current.minimized, true);
      assert.equal(d.view.current.visual.local, 'off');
      assert.equal(d.view.current.muted, true);
    }
    d.calls.dispose();
  }
});

test('video availability follows the leased device and screen approval never starts a picker by itself', async () => {
  const { d, actions, connect, state } = visualDevice(false, true);
  await d.wake();
  assert.equal(d.view.canCall('other', 'video'), true);
  const old = d.view;
  d.page.videoPeers = [];
  await d.wake();
  old.start('other', 'video');
  assert.deepEqual(actions, []);
  d.view.start('other', 'voice');
  await settle();
  await connect();
  d.page.active.screen = true;
  await d.wake();
  assert.deepEqual(actions, ['openMedia']);
  d.view.screen('call', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'screen');
  state.ready = false;
  await d.tick(false);
  assert.deepEqual(actions, ['openMedia', 'picker', 'stopShare']);
  state.ready = true;
  state.generation = 2;
  await d.tick(true);
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(actions.filter(x => x === 'picker').length, 1);
  d.calls.dispose();
});

test('video starts only on a mutually ready track and never restarts after an interruption', async () => {
  const { d, actions, connect, state } = visualDevice();
  await d.wake();
  d.view.start('other', 'video');
  await settle();
  assert.deepEqual(actions, ['cameraPermission']);
  assert.equal(d.requests.at(-1).mode, 'video');
  state.ready = false;
  await connect();
  assert.deepEqual(actions, ['cameraPermission', 'openMedia']);
  state.ready = true;
  await d.tick(true);
  assert.equal(d.view.current.visual.local, 'camera');
  state.generation++;
  await d.tick(true);
  await d.tick(true);
  assert.equal(d.view.current.visual.local, 'off');
  assert.deepEqual(actions, ['cameraPermission', 'openMedia', 'startCamera', 'stopCamera']);
  d.calls.dispose();
});

test('canceling the camera while the track connects persists when it becomes ready', async () => {
  const { d, actions, connect, state } = visualDevice();
  await d.wake();
  d.view.start('other', 'video');
  await settle();
  state.ready = false;
  await connect();
  assert.equal(d.view.current.visual.pendingSource, 'camera');
  d.view.camera('call', false);
  state.ready = true;
  await d.tick(true);
  assert.equal(d.view.current.visual.pendingSource, undefined);
  assert.equal(actions.includes('startCamera'), false);
  d.calls.dispose();
});

test('Android keeps an active call through only its own pending camera permission prompt', async () => {
  const { d, connect } = visualDevice();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  await connect();
  const camera = Promise.withResolvers();
  d.engine.voiceCamera = () => camera.promise;
  d.engine.voiceCameraPermissionPending = id => id === 'call';
  assert.equal(d.calls.pauseForPermission(), false);
  d.view.camera('call', true);
  assert.equal(d.calls.pauseForPermission(), true);
  d.engine.voiceCameraPermissionPending = () => false;
  assert.equal(d.calls.pauseForPermission(), false);
  camera.resolve(false);
  await settle();
  assert.equal(d.view.current.visual.local, 'off');
  d.calls.dispose();
});

test('a delayed first presenter grant cannot start the picker for a second request', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const replies = [first, second];
  const { d, actions, connect } = visualDevice(false, true, () => replies.shift().promise);
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  await connect();
  d.view.screen('call', true);
  await settle();
  d.view.screen('call', false);
  d.view.screen('call', true);
  first.resolve();
  await settle();
  assert.equal(actions.includes('picker'), false);
  assert.equal(d.view.current.visual.pendingSource, 'screen');
  second.resolve();
  await settle();
  assert.equal(actions.filter(x => x === 'picker').length, 1);
  d.page.active.peerMedia.screenReceive = false;
  await d.wake();
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(d.view.screen, undefined);
  d.calls.dispose();
});

test('a voice-only answering device gets the original audio engine', async () => {
  const { d, actions, connect } = visualDevice();
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  await connect({ video: false, screenSend: false, screenReceive: false });
  assert.deepEqual(actions, []);
  assert.equal(d.view.current.visual, undefined);
  assert.equal(d.view.camera, undefined);
  d.calls.dispose();
});

test('Picture in Picture follows the received picture and never takes camera ownership', async t => {
  const { d, actions, state, connect } = visualDevice(false, true, undefined, () => true, true);
  t.after(() => d.calls.dispose());
  const opened = [];
  const os = Promise.withResolvers();
  d.engine.voiceLease = async () => true;
  d.engine.voicePictureInPicture = id => { opened.push(id); return os.promise; };
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  Object.assign(state, { remote: 'camera', remoteWidth: 720, remoteHeight: 1280 });
  await connect();
  assert.equal(d.view.pictureInPicture, undefined); // Older or unsupported device.
  d.engine.voicePictureInPictureSupported = true;
  state.remoteWidth = 0;
  await d.tick(true);
  assert.equal(d.view.pictureInPicture, undefined); // Still waiting for a frame.
  state.remoteWidth = 720;
  await d.tick(true);
  const open = d.view.pictureInPicture;
  open('previous');
  open('call');
  open('call');
  assert.deepEqual(opened, ['call']);
  assert.equal(d.calls.background(), true);
  state.pictureActive = true;
  os.resolve(true);
  await settle();
  open('call');
  assert.deepEqual(opened, ['call']);
  Object.assign(state, { remote: 'screen', remoteWidth: 1920, remoteHeight: 1080 });
  await d.tick(true);
  assert.equal(d.view.current.visual.remote, 'screen');
  assert.equal(d.view.current.minimized, true);
  d.calls.foreground();
  Object.assign(state, { pictureActive: false, restorePicture: true });
  await d.tick(true);
  state.restorePicture = false;
  assert.equal(d.view.current.minimized, false);
  d.engine.voicePictureInPicture = async id => { opened.push(id); return false; };
  d.view.pictureInPicture('call');
  await settle();
  assert.deepEqual(opened, ['call', 'call']);
  assert.deepEqual(actions, ['openMedia']);
  d.view.minimize('call', true);
  open('call');
  d.view.minimize('call', false);
  state.remote = 'off';
  await d.tick(true);
  assert.equal(d.view.pictureInPicture, undefined);
  open('call');
  assert.deepEqual(opened, ['call', 'call']);
  assert.equal(d.failures.length, 1);
  assert.equal(d.view.current.phase, 'active');
});

test('only a confirmed manual PiP collapses the call, and only Expand or the strip returns', async t => {
  const { d, state, connect } = visualDevice(false, false, undefined, () => true, true);
  t.after(() => d.calls.dispose());
  const stopped = [];
  d.engine.voiceLease = async () => true;
  d.engine.voicePictureInPictureSupported = true;
  d.engine.voicePictureInPicture = async () => true;
  d.engine.voiceStopPictureInPicture = async id => { stopped.push(id); return true; };
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  Object.assign(state, { remote: 'camera', remoteWidth: 1280, remoteHeight: 720 });
  await connect();
  state.pictureActive = true; // Automatic on Home.
  await d.tick(true);
  assert.equal(d.view.current.minimized, false);
  assert.equal(d.view.pictureInPicture, undefined);
  for (const restore of [true, false]) {
    state.pictureActive = false;
    await d.tick(true);
    d.view.pictureInPicture('call');
    await settle();
    assert.equal(d.view.current.minimized, false);
    state.pictureActive = true;
    await d.tick(true);
    assert.equal(d.view.current.minimized, true);
    assert.equal(d.view.current.pictureActive, true);
    state.pictureActive = false;
    state.restorePicture = restore;
    await d.tick(true);
    state.restorePicture = false;
    assert.equal(d.view.current.minimized, !restore);
    assert.ok(!d.view.current.pictureActive);
    if (!restore) d.view.minimize('call', false);
  }
  assert.deepEqual(stopped, []);
  d.view.pictureInPicture('call');
  state.pictureActive = true;
  await settle();
  d.view.minimize('call', false);
  assert.deepEqual(stopped, ['call']);
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.minimized, false);
});

test('only a leased call keeps background audio and camera always stops', async () => {
  const { d, actions, connect } = visualDevice(false, false, undefined, () => true);
  const leases = [];
  d.engine.voiceLease = async (id, budget) => {
    leases.push(id);
    assert.ok(budget > 0 && budget <= 45000);
    return true;
  };
  d.page.missed = 2;
  await d.wake();
  d.view.start('other', 'video');
  await settle();
  assert.equal(d.calls.background(), false);
  await connect();
  assert.deepEqual(leases, ['call']);
  assert.equal(d.view.current.visual.local, 'camera');
  assert.equal(d.calls.background(), true);
  await settle();
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(d.view.missed, 2);
  assert.equal(d.requests.at(-1).holding, 'call');
  assert.equal(d.requests.at(-1).probe, undefined);
  assert.deepEqual(leases, ['call', 'call']);
  d.calls.nativeAction({ id: 'old', action: 'end' });
  d.calls.nativeAction({ id: 'call', action: 'mute', muted: true });
  assert.equal(d.view.current.muted, true);
  await d.tick(true);
  assert.equal(leases.length, 2);
  d.calls.foreground();
  await settle();
  assert.equal(d.requests.at(-1).holding, undefined);
  assert.equal(actions.filter(x => x === 'startCamera').length, 1);
  d.engine.voiceLease = async () => false;
  await d.wake();
  assert.equal(d.view.current.failure, 'Connection lost');
  d.view.end('call');
  assert.equal(d.view.current, undefined);
  assert.ok(d.media.includes('close'));
  d.calls.dispose();
});

test('losing the ongoing call notification prevents a stale presentation action', async () => {
  const { d, actions, connect } = visualDevice(false, true, undefined, () => true);
  d.engine.voiceLease = async () => true;
  let ready = true;
  d.engine.voiceBackgroundReady = () => ready;
  await d.wake();
  d.view.start('other', 'voice');
  await settle();
  await connect();
  assert.equal(d.view.current.visual.screen, true);
  ready = false;
  d.view.screen('call', true);
  await d.tick(true);
  assert.equal(d.view.current.visual.screen, false);
  assert.equal(d.requests.some(r => r.action === 'screen'), false);
  assert.equal(actions.includes('picker'), false);
  assert.equal(d.view.current.phase, 'active');
  d.calls.dispose();
});

test('Share immediately reserves the presenter on phones and Cancel still prevents the picker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const cancel of [true, false]) {
    const grant = Promise.withResolvers();
    const { d, actions, connect } = visualDevice(false, true, () => grant.promise, () => true, true);
    d.engine.voiceLease = async () => true;
    await d.wake();
    d.view.start('other', 'voice');
    await settle();
    await connect();
    d.view.screen('call', true);
    await settle();
    assert.equal(d.requests.filter(r => r.action === 'screen' && r.enabled).length, 1);
    assert.equal(actions.includes('picker'), false);
    if (cancel) d.view.screen('call', false);
    grant.resolve();
    await settle();
    assert.equal(actions.filter(x => x === 'picker').length, cancel ? 0 : 1);
    d.calls.dispose();
  }
});

test('only an already open system projection picker may survive moving to the background', async () => {
  for (const verified of [true, false]) {
    const { d, actions, connect } = visualDevice(false, true, undefined, () => true);
    const picker = Promise.withResolvers();
    d.engine.voiceLease = async () => true;
    d.engine.voiceBackgroundReady = () => true;
    d.engine.voiceScreenPermissionPending = id => verified && id === 'call';
    d.engine.voiceScreen = async (_, on) => {
      actions.push(on ? 'picker' : 'stopShare');
      return on ? picker.promise : true;
    };
    await d.wake();
    d.view.start('other', 'voice');
    await settle();
    await connect();
    d.page.active.screen = true;
    d.view.screen('call', true);
    await settle();
    assert.equal(actions.at(-1), 'picker');
    assert.equal(d.calls.background(), true);
    picker.resolve(true);
    await settle();
    assert.equal(d.view.current.visual.local, verified ? 'screen' : 'off');
    if (verified) d.calls.nativeAction({ id: 'call', action: 'stopScreen' });
    assert.equal(actions.at(-1), 'stopShare');
    assert.equal(d.view.current.visual.local, 'off');
    d.calls.dispose();
  }
});

test('unsupported or invisible background service cannot keep a call alive', async () => {
  for (const supported of [false, true]) {
    const d = device({ active: invite, continuation: () => supported });
    d.engine.voiceLease = async () => true;
    d.engine.voiceBackgroundReady = () => false;
    await d.wake();
    d.view.answer('call', 'voice');
    await settle();
    d.page.active.signal = { generation: 1, data: 'remote' };
    await d.wake();
    assert.equal(d.view.current.phase, 'active');
    assert.equal(d.calls.background(), false);
    d.calls.dispose();
  }
});

test('an external camera can attach and detach between calls without changing screen sharing', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  let present = false;
  const { d, actions } = visualDevice(false, true);
  d.engine.videoSupported = false;
  d.engine.voiceCameraAvailable = async () => present;
  await d.wake();
  assert.equal(d.view.canCall('other', 'video'), false);
  for (present of [true, false]) {
    t.mock.timers.tick(16000);
    await d.wake();
    assert.equal(d.view.canCall('other', 'video'), present);
    assert.deepEqual(d.requests.at(-1).media, { video: present, screenSend: true, screenReceive: true });
  }
  assert.deepEqual(actions, []);
  d.calls.dispose();
});

test('cancel while permission is pending never dials or plays a cue', async t => {
  const grant = Promise.withResolvers();
  const heard = [];
  const d = device({ permission: grant.promise, visual: { voiceTone: async (_, cue) => heard.push(cue) } });
  t.after(() => d.calls.dispose());
  await d.wake();
  d.view.start('other', 'voice');
  assert.equal(d.view.current.phase, 'calling');
  d.view.end(d.view.current.id);
  grant.resolve(true);
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.requests.map(r => r.action), ['sync']);
  assert.deepEqual(heard, []);
});

test('unanswered video gives one terminal cue before returning to its outcome', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const heard = [];
  const { d } = visualDevice();
  t.after(() => d.calls.dispose());
  d.engine.voiceTone = async (_, cue) => heard.push(cue);
  await d.wake();
  d.view.start('other', 'video');
  await settle();
  d.page.history.push({ ...d.page.active, mode: 'video', outcome: 'missed', answeredAt: null, seq: 1 });
  d.page.active = null;
  await d.wake();
  await d.wake();
  assert.equal(d.view.current.failure, 'No answer');
  assert.deepEqual(heard, ['connecting', 'busy']);
  t.mock.timers.tick(2300);
  assert.equal(d.view.current, undefined);
  assert.equal(d.view.history[0].kind, 'video');
  assert.deepEqual(heard, ['connecting', 'busy']);
});

test('mute and minimize during setup survive permission and connection', async t => {
  const grant = Promise.withResolvers();
  const d = device({ permission: grant.promise });
  t.after(() => d.calls.dispose());
  await d.wake();
  d.view.start('other', 'voice');
  d.view.mute('call', true);
  d.view.minimize('call', true);
  grant.resolve(true);
  await settle();
  Object.assign(d.page.active, { state: 'connected', signal: { generation: 1, data: 'remote' } });
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  assert.equal(d.view.current.minimized, true);
  assert.deepEqual(d.media, ['permission', 'open', 'remote']);
});
