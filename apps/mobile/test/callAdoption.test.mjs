import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const media = { video: true, screenSend: true, screenReceive: true };
const connected = id => ({
  id, peer: 'peer', mode: 'voice', direction: 'incoming', state: 'connected',
  ringEvent: 'event-' + id, startedAt: Date.now() - 3000, answeredAt: Date.now() - 1000,
  expiresAt: Date.now() + 30000, signal: { generation: 1, data: 'remote' },
});

// The home authorizes the winning device, native confirms the existing
// transport, then the two devices report visual readiness independently.
function device(t, { caller = false, legacy = false, native = true, retain = false, grant = true, adoption } = {}) {
  let view, revision = 0;
  const detached = [], commands = [], audio = [], adopted = [], capture = [], system = [], failures = [];
  const page = { version: 1, peers: ['peer'], active: caller ? null : connected('a'), history: [], missed: 0, seen: 0 };
  if (!legacy) page.callsAdoptVisual = 1;
  const status = { state: 'connected', active: true, callId: 'a', muted: false };
  const track = { ready: false, generation: 1, local: 'off', remote: 'off' };
  const engine = {
    voiceLease: retain ? assert.fail : undefined,
    voiceDetachVisual: async (id, event) => { detached.push([id, event]); return true; },
    videoSupported: true, screenSendSupported: true, screenReceiveSupported: true,
    voicePermission: async () => { audio.push('mic'); return true; },
    voiceMediaPermission: async () => { capture.push('permission'); return true; },
    voiceOpen: async () => { audio.push('open'); return 'local'; },
    voiceOpenMedia: async () => { audio.push('open media'); return 'local'; },
    voiceConnect: async () => { audio.push('connect'); return true; },
    voiceMute: async (_, muted) => { audio.push(muted ? 'mute' : 'unmute'); return true; },
    voiceClose: async () => { audio.push('close'); },
    voiceAlive: async () => true,
    ...(native && { voiceAdoptVisual: async (id, event) => {
      adopted.push([id, event]);
      return adoption ?? true;
    } }),
    voiceVisualStatus: async () => ({ ...track }),
    voiceCamera: async (id, on) => {
      capture.push([id, 'camera', on]);
      track.local = on ? 'camera' : 'off';
      return true;
    },
    voiceScreen: async (id, on) => {
      capture.push([id, 'screen', on]);
      track.local = on ? 'screen' : 'off';
      return true;
    },
    ...(!caller && {
      incomingCallsSupported: true, ringVideoSupported: true,
      ringStatus: async () => JSON.stringify(status),
      ringPresent: assert.fail,
      ringAction: async (id, action) => {
        system.push([id, action]);
        if (action === 'end') status.active = false;
        else status.muted = action === 'mute';
        return true;
      },
    }),
  };
  const calls = createCalls({
    engine, continuation: () => retain, approved: peer => peer === 'peer', uuid: () => 'a', mediaVersion: () => 1,
    publish: actions => { view = actions; }, failed: message => failures.push(message),
    request: async command => {
      commands.push(structuredClone(command));
      if (command.action === 'invite')
        page.active = { id: command.id, peer: command.peer, direction: 'outgoing', state: 'ringing', signal: null };
      if (command.adoptVisual && grant) Object.assign(page.active, { adoptVisual: true, peerMedia: media });
      if (command.action === 'camera' || command.action === 'screen') page.active[command.action] = command.enabled;
      return structuredClone(page);
    },
  });
  t.after(() => calls.dispose());
  const wake = () => { calls.wake(++revision); return settle(); };
  const tick = () => { calls.tick(); return settle(); };
  return {
    page, status, track, detached, audio, capture, system, adopted, failures, commands, calls, wake, tick,
    get view() { return view; },
    get grants() { return commands.filter(command => command.adoptVisual); },
    async dial() {
      await wake();
      view.start('peer', 'voice');
      await settle();
      Object.assign(page.active, { state: 'connected', signal: { generation: 1, data: 'remote' } });
      await wake();
      assert.equal(view.current.phase, 'active');
    },
  };
}

test('a system answer upgrades the matching session without taking over native audio', async t => {
  const gate = Promise.withResolvers();
  const d = device(t, { adoption: gate.promise });
  await d.wake();
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.ok(d.grants.length > 0);
  for (const request of d.grants) {
    assert.equal(request.action, 'sync');
    assert.deepEqual(request.adoptVisual, { id: 'a', event: 'event-a' });
    assert.deepEqual(request.media, media);
    assert.ok(!('probe' in request) && !('holding' in request));
  }
  assert.deepEqual(d.adopted, [['a', 'event-a']]);
  assert.ok(!d.view.current.visual?.ready);
  gate.resolve(true);
  await settle();
  await d.tick();
  d.view.camera?.('a', true);
  d.view.screen?.('a', true);
  await settle();
  assert.deepEqual(d.capture, []);

  d.track.ready = true;
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.visual?.ready, true);
  assert.deepEqual(d.capture, []);
  d.view.camera('a', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'camera');
  assert.deepEqual(d.capture, [['a', 'camera', true]]);
  d.view.mute('a', true);
  await settle();
  assert.equal(d.view.current.muted, true);
  assert.equal(d.view.current.visual.local, 'camera');
  d.view.end('a');
  await settle();
  assert.deepEqual(d.system, [['a', 'mute'], ['a', 'end']]);
  assert.deepEqual(d.audio, []);
  assert.deepEqual(d.adopted, [['a', 'event-a']]);
  assert.ok(d.commands.every(c => ['sync', 'camera'].includes(c.action)));
  assert.deepEqual(d.failures, []);
});

test('the caller upgrades ordinary voice only after peer capabilities arrive, then waits for the track', async t => {
  const d = device(t, { caller: true });
  await d.dial();
  const initial = ['mic', 'open', 'connect', 'unmute'];
  assert.deepEqual(d.audio, initial);
  assert.deepEqual(d.adopted, []);
  d.page.active.peerMedia = media;
  await d.wake();
  await d.tick();
  assert.deepEqual(d.adopted, [['a', '']]);
  assert.ok(!d.view.current.visual?.ready);
  d.view.screen?.('a', true);
  await settle();
  assert.ok(!d.commands.some(c => c.action === 'screen'));
  d.track.ready = true;
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.visual?.ready, true);
  assert.deepEqual(d.capture, []);
  d.view.screen('a', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'screen');
  assert.deepEqual(d.capture, [['a', 'screen', true]]);
  assert.deepEqual(d.audio, initial);
  assert.deepEqual(d.adopted, [['a', '']]);
  assert.deepEqual(d.grants, []);
  assert.equal(d.commands.filter(c => c.action === 'signal').length, 1);
  assert.deepEqual(d.failures, []);
});

test('a different, inactive, or not yet connected native call cannot claim the invitation', async t => {
  for (const change of [{ callId: 'b' }, { active: false }, { state: 'connecting' }, { state: 'reconnecting' }]) {
    const d = device(t);
    Object.assign(d.status, change);
    await d.wake();
    await d.tick();
    await d.wake();
    assert.deepEqual(d.grants, []);
    assert.deepEqual(d.adopted, []);
    assert.deepEqual(d.capture, []);
    assert.deepEqual(d.audio, []);
  }
});

test('peer capabilities alone cannot substitute for the system winner grant', async t => {
  const d = device(t, { grant: false });
  d.page.active.peerMedia = media;
  await d.wake();
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.deepEqual(d.adopted, []);
  assert.deepEqual(d.capture, []);
  assert.deepEqual(d.audio, []);
});

test('legacy home or bridge leaves both ends in voice', async t => {
  for (const options of [{ legacy: true }, { native: false }]) {
    for (const caller of [false, true]) {
      const d = device(t, { ...options, caller });
      if (caller) {
        await d.dial();
        d.page.active.peerMedia = media;
      }
      d.track.ready = true;
      await d.wake();
      await d.tick();
      assert.equal(d.view.current.phase, 'active');
      assert.ok(!d.view.current.visual?.ready);
      assert.deepEqual(d.grants, []);
      assert.deepEqual(d.adopted, []);
      assert.deepEqual(d.capture, []);
    }
  }
});

test('a late visual adoption cannot attach to a replacement system call or a disposed controller', async t => {
  for (const dispose of [false, true]) {
    const gate = Promise.withResolvers();
    const d = device(t, { adoption: gate.promise });
    await d.wake();
    await d.tick();
    await d.wake();
    assert.deepEqual(d.adopted, [['a', 'event-a']]);
    if (dispose) d.calls.dispose();
    else {
      d.page.active = connected('b');
      await d.wake();
    }
    d.track.ready = true;
    gate.resolve(true);
    await settle();
    await d.tick();
    assert.equal(d.view?.current, undefined);
    assert.deepEqual(d.adopted, [['a', 'event-a']]);
    assert.deepEqual(d.capture, []);
    assert.deepEqual(d.audio, []);
  }
});

test('a foreground-approved broadcast can continue on native system audio until the peer withdraws', async t => {
  const d = device(t, { retain: true });
  await d.wake();
  d.track.ready = true;
  await d.tick();
  d.view.screen('a', true);
  await settle();
  assert.equal(d.view.current.visual.local, 'screen');
  assert.equal(d.calls.background(), true);
  assert.deepEqual(d.capture, [['a', 'screen', true]]);
  delete d.page.active.peerMedia;
  d.calls.foreground();
  await settle();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.visual, undefined);
  assert.deepEqual(d.capture, [['a', 'screen', true], ['a', 'screen', false]]);
  assert.deepEqual(d.detached, [['a', 'event-a']]);
  assert.deepEqual(d.audio, []);
});

test('a video offer answered by the phone starts with audio only and can upgrade after unlock', async t => {
  const d = device(t);
  d.page.callsRingVideo = 1;
  d.page.ringRegistered = true;
  d.page.active = null;
  await d.wake();
  assert.equal(d.commands[0].ringVideo, undefined);
  assert.equal(d.commands.at(-1).ringVideo, true);
  d.page.active = { ...connected('a'), mode: 'video' };
  await d.wake();
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.phase, 'active');
  assert.deepEqual(d.audio, []);
  assert.deepEqual(d.capture, []);
  assert.deepEqual(d.adopted, [['a', 'event-a']]);
  assert.ok(d.grants.every(c => !('ringVideo' in c)));
  d.track.ready = true;
  await d.tick();
  await d.wake();
  assert.equal(d.view.current.visual?.local, 'off');
  assert.equal(d.view.current.visual?.ready, true);
  assert.deepEqual(d.capture, []);
});
