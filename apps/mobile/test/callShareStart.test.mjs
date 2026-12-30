import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Drive the real controller. The device and the home can complete independently.
async function device(t, { camera = true, openCamera, speaker, ready = true, windows, reserve, picker = true, stopScreen,
  route, receive = true, incoming = false } = {}) {
  let view, revision = 0, screenGeneration = 0;
  const events = [], failures = [], mutes = [];
  const page = { version: 1, peers: ['other'], videoPeers: ['other'], active: null, history: [], missed: 0, seen: 0 };
  const status = { ready, generation: 1, local: 'off', remote: 'off' };
  const ring = { id: 'call', peer: 'other', state: 'ringing', signal: null };
  const connected = { state: 'connected', signal: { generation: 1, data: 'remote' },
    peerMedia: { video: receive, screenSend: false, screenReceive: receive } };
  if (incoming) page.active = { ...ring, mode: 'video', direction: 'incoming' };
  if (route) page.callsHome = 1;
  const calls = createCalls({
    uuid: () => 'call', approved: peer => peer === 'other', mediaVersion: () => 1,
    publish: next => { view = next; }, failed: message => failures.push(message),
    homes: route && (() => ({ route: async () => route, stop() {} })),
    engine: {
      screenSendSupported: true, screenReceiveSupported: true, videoSupported: camera,
      voiceVideoSpeaker: speaker,
      voiceHome: route && (async () => '{}'),
      voicePermission: async () => { events.push('mic'); return true; },
      voiceMediaPermission: async () => { events.push('mic and camera'); return true; },
      voiceOpen: async () => 'audio', voiceOpenMedia: async () => 'media',
      voiceConnect: async () => true, voiceAlive: async () => true,
      voiceMute: async (_, muted) => { mutes.push(muted); return true; },
      voiceClose: async () => {}, voiceVisualStatus: async () => ({ ...status }),
      voiceCamera: async (_, enabled) => {
        events.push(enabled ? 'camera on' : 'camera off');
        if (enabled && openCamera && !openCamera()) return false;
        if (enabled && status.local !== 'off') return false;
        if (enabled || status.local === 'camera') status.local = enabled ? 'camera' : 'off';
        return true;
      },
      ...(windows && {
        voiceScreenIntent() { events.push('share intent'); return true; },
        voiceCameraIntent() { events.push('camera intent'); return true; },
      }),
      voiceScreen: async (_, enabled) => {
        const operation = ++screenGeneration;
        if (!enabled) {
          events.push('stop screen');
          await stopScreen;
          if (status.local === 'screen') status.local = 'off';
          return true;
        }
        events.push('picker');
        if (status.local !== 'off' || !await picker) return false;
        // A stopped native operation can still deliver its older success callback.
        if (operation === screenGeneration) status.local = 'screen';
        return true;
      },
    },
    request: async command => {
      const { action, mode = 'voice' } = command;
      if (action === 'invite') {
        events.push('invite ' + mode);
        page.active = { ...ring, direction: 'outgoing', mode, camera: mode === 'video' };
      } else if (action === 'accept') {
        events.push('accept ' + mode);
        Object.assign(page.active, connected, { camera: mode === 'video' });
      } else if (action === 'screen') {
        if (command.enabled) {
          events.push('reserve');
          await reserve;
        }
        page.active.screen = command.enabled;
      } else if (action === 'camera') page.active.camera = command.enabled;
      else if (action === 'end' || action === 'cancel') page.active = null;
      return structuredClone(page);
    },
  });
  t.after(() => calls.dispose());
  const wake = () => { calls.wake(++revision); return settle(); };
  const tick = () => { calls.tick(); return settle(); };
  await wake();
  return {
    page, status, events, failures, mutes, tick, wake, get view() { return view; },
    async connect(mode = 'voice') {
      if (incoming) view.answer('call', mode);
      else {
        view.start('other', mode);
        await settle();
        assert.equal(view.current.phase, 'calling');
        Object.assign(page.active, connected);
        await wake();
      }
      await settle();
      await tick();
      assert.equal(view.current.phase, 'active');
    },
  };
}

test('canceling camera during video setup survives late peer approval and visual readiness', async t => {
  const d = await device(t, { ready: false });
  d.view.start('other', 'video');
  assert.equal(d.view.camera, undefined);
  d.view.mute('call', true);
  await settle();
  assert.equal(d.view.current.visual.pendingSource, 'camera');
  d.view.camera('call', false);
  await settle();
  assert.equal(d.view.current.visual.pending, false);
  Object.assign(d.page.active, { state: 'connected', signal: { generation: 1, data: 'remote' },
    peerMedia: { video: true, screenSend: false, screenReceive: true } });
  await d.wake();
  d.status.ready = true;
  await d.tick();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  assert.equal(d.view.current.visual.ready, true);
  assert.equal(d.view.current.visual.local, 'off');
  assert.ok(!d.events.includes('camera on'));
  d.view.camera('call', true);
  await settle();
  assert.equal(d.events.filter(e => e === 'camera on').length, 1);
});

test('voice without a camera waits for a direct track, a share gesture and a presenter grant', async t => {
  const grant = Promise.withResolvers();
  const d = await device(t, { camera: false, ready: false, windows: true, reserve: grant.promise });
  assert.equal(d.view.canCall('other', 'video'), false);
  await d.connect();
  d.view.screen('call', true);
  d.status.ready = true;
  await d.tick();
  assert.deepEqual(d.events, ['mic', 'invite voice']);
  d.view.screen('call', true);
  assert.equal(d.events.at(-1), 'share intent');
  d.view.screen('call', true);
  await settle();
  assert.deepEqual(d.events.slice(2), ['share intent', 'reserve']);
  grant.resolve();
  await settle();
  await d.tick();
  assert.equal(d.view.current.visual.local, 'screen');
  assert.deepEqual(d.events.slice(2), ['share intent', 'reserve', 'picker']);
  assert.deepEqual(d.failures, []);
});

test('answering video with audio only allows sharing without opening the camera', async t => {
  const d = await device(t, { incoming: true });
  await d.connect('voice');
  d.view.screen('call', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'screen');
  d.view.minimize('call', true);
  assert.equal(d.view.current.visual.local, 'screen');
  d.view.screen('call', false);
  await settle();
  await d.tick();
  assert.deepEqual(d.events, ['mic', 'accept voice', 'reserve', 'picker', 'stop screen']);
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(d.view.current.minimized, true);
  assert.equal(d.view.current.phase, 'active');
});

for (const mode of ['voice', 'video']) {
  test(mode + ' can switch camera → screen → camera with no overlap and no unmute', async t => {
    const stopped = Promise.withResolvers();
    const d = await device(t, { stopScreen: stopped.promise, windows: mode === 'video' });
    await d.connect(mode);
    if (mode === 'voice') {
      assert.equal(d.view.current.visual.local, 'off');
      d.view.camera('call', true);
      await settle();
    }
    assert.equal(d.view.current.visual.local, 'camera');
    d.view.mute('call', true);
    await settle();
    d.view.screen('call', true);
    await settle();
    assert.equal(d.view.current.visual.local, 'screen');
    assert.deepEqual(d.events.slice(-3), ['camera off', 'reserve', 'picker']);
    d.view.camera('call', true);
    if (mode === 'video') assert.ok(d.events.includes('camera intent'));
    await settle();
    assert.equal(d.events.at(-1), 'stop screen');
    stopped.resolve();
    await settle();
    await d.wake();
    await d.tick();
    assert.equal(d.view.current.visual.local, 'camera');
    assert.equal(d.view.current.muted, true);
    assert.equal(d.mutes.at(-1), true);
    assert.equal(d.page.active.camera, true);
    assert.equal(d.page.active.screen, false);
    assert.deepEqual(d.events.slice(-2), ['stop screen', 'camera on']);
    assert.deepEqual(d.failures, []);
  });
}

test('canceling the picker in video leaves audio active without silently restoring the camera', async t => {
  const d = await device(t, { picker: false });
  await d.connect('video');
  d.view.screen('call', true);
  await settle();
  await d.wake();
  await d.tick();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(d.page.active.screen, false);
  assert.deepEqual(d.events, ['mic and camera', 'invite video', 'camera on', 'camera off', 'reserve', 'picker', 'stop screen']);
});

test('a voice-only answer or a private home route cannot open a picker', async t => {
  for (const options of [{ receive: false }, { route: 'peerHome' }]) {
    const d = await device(t, options);
    await d.connect();
    assert.equal(d.view.current.route, options.route ?? 'direct');
    d.view.screen?.('call', true);
    await settle();
    assert.deepEqual(d.events, ['mic', 'invite voice']);
    assert.deepEqual(d.failures, []);
  }
});

test('end, cancel or minimize while awaiting a presenter grant prevents the picker', async t => {
  for (const action of ['end', 'cancel', 'minimize']) {
    const grant = Promise.withResolvers();
    const d = await device(t, { reserve: grant.promise });
    await d.connect();
    d.view.screen('call', true);
    await settle();
    assert.equal(d.events.at(-1), 'reserve');
    if (action === 'end') d.view.end('call');
    else if (action === 'cancel') d.view.screen('call', false);
    else d.view.minimize('call', true);
    grant.resolve();
    await settle();
    assert.ok(!d.events.includes('picker'));
    if (action === 'end') assert.equal(d.view.current, undefined);
    else {
      assert.equal(d.view.current.visual.pending, false);
      assert.equal(d.view.current.visual.local, 'off');
      assert.equal(d.page.active.screen, false);
    }
  }
});

test('retained buttons cannot start a camera or picker after minimizing', async t => {
  for (const source of ['camera', 'screen']) {
    const d = await device(t, { windows: true });
    await d.connect();
    const expanded = d.view;
    expanded.minimize('call', true);
    expanded[source]('call', true);
    await settle();
    assert.deepEqual(d.events, ['mic', 'invite voice']);
    assert.equal(d.view.current.visual.local, 'off');
  }
});

test('minimize invalidates a pending picker even if it reports success after restoring', async t => {
  const picker = Promise.withResolvers();
  const d = await device(t, { picker: picker.promise });
  await d.connect();
  d.view.screen('call', true);
  await settle();
  assert.equal(d.events.at(-1), 'picker');
  d.view.minimize('call', true);
  d.view.minimize('call', false);
  picker.resolve(true);
  await settle();
  assert.equal(d.view.current.visual.local, 'off');
  assert.equal(d.view.current.visual.pending, false);
  assert.equal(d.page.active.screen, false);
  assert.equal(d.events.at(-1), 'stop screen');
});

test('cancel or minimize during a delayed screen stop prevents a late camera start', async t => {
  for (const cancel of [true, false]) {
    const stopped = Promise.withResolvers();
    const d = await device(t, { stopScreen: stopped.promise });
    await d.connect();
    d.view.screen('call', true);
    await settle();
    assert.equal(d.view.current.visual.local, 'screen');
    d.view.camera('call', true);
    await settle();
    assert.equal(d.view.current.visual.pendingSource, 'camera');
    if (cancel) d.view.camera('call', false);
    else {
      d.view.minimize('call', true);
      d.view.minimize('call', false);
    }
    stopped.resolve();
    await settle();
    await d.tick();
    assert.ok(!d.events.includes('camera on'));
    assert.equal(d.view.current.phase, 'active');
    assert.equal(d.view.current.visual.local, 'off');
    assert.equal(d.view.current.visual.pending, false);
    assert.equal(d.page.active.screen, false);
  }
});

test('a refused or interrupted camera leaves audio intact and waits for an explicit retry', async t => {
  let available = false;
  const d = await device(t, { openCamera: () => available });
  await d.connect('voice');
  d.view.mute('call', true);
  d.view.camera('call', true);
  await settle();
  assert.equal(d.view.current.visual.cameraFailed, true);
  assert.equal(d.view.current.visual.local, 'off');
  available = true;
  await d.wake();
  await d.tick();
  assert.equal(d.events.filter(e => e === 'camera on').length, 1);
  d.view.camera('call', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'camera');
  assert.ok(!d.view.current.visual.cameraFailed);
  d.status.local = 'off';
  await d.tick();
  assert.equal(d.view.current.visual.cameraFailed, true);
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.muted, true);
  assert.equal(d.events.filter(e => e === 'camera on').length, 2);
  assert.deepEqual(d.failures, []);
});

test('speaker default follows the first local direct video choice once, including a later upgrade', async t => {
  for (const incoming of [false, true]) {
    for (const mode of ['voice', 'video']) {
      const speaker = [];
      const d = await device(t, { incoming, speaker: async id => { speaker.push(id); return true; } });
      await d.connect(mode);
      d.status.remote = 'camera';
      await d.tick();
      assert.deepEqual(speaker, mode === 'video' ? ['call'] : []);
      d.view.camera('call', mode !== 'video');
      await settle();
      if (mode === 'video') d.view.camera('call', true);
      await settle();
      await d.tick();
      assert.deepEqual(speaker, ['call']);
    }
  }
});

test('neither an audio fallback nor a failed voice-to-camera upgrade changes output', async t => {
  const speaker = [];
  const audio = await device(t, { openCamera: () => false, speaker: async id => speaker.push(id) });
  await audio.connect();
  audio.view.camera('call', true);
  await settle();
  const privateCall = await device(t, { route: 'peerHome', speaker: async id => speaker.push(id) });
  await privateCall.connect('video');
  await privateCall.tick();
  assert.deepEqual(speaker, []);
});
