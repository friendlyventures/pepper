import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Only the owner snapshot, platform actions and audio adapter are synthetic.
// Drive the same foreground and lock-screen events as useMailbox.
function device(t, overrides = {}, binding = {}) {
  const startedAt = Date.now();
  const page = { version: 1, peers: ['contact'], history: [], missed: 0, seen: 0,
    active: { id: 'call', peer: 'contact', direction: 'incoming', state: 'ringing',
      startedAt, expiresAt: startedAt + 30000, answeredAt: null, signal: null } };
  const media = [];
  const requests = [];
  let view, revision = 0;
  const engine = {
    async voicePermission() { media.push('permission'); return true; },
    async voiceOpen() { media.push('open'); return 'local'; },
    async voiceConnect() { media.push('connect'); return true; },
    async voiceMute() { return true; },
    async voiceLease() { return true; },
    async voiceAlive() { return true; },
    async voiceClose() { media.push('close'); },
    ...overrides,
  };
  const calls = createCalls({
    engine, approved: peer => peer === 'contact', uuid: () => 'other', continuation: () => true,
    ...binding,
    publish: next => { view = next; },
    failed: message => media.push(message),
    async request(command) {
      requests.push(command);
      if (command.action === 'accept' && page.active.expiresAt <= Date.now()) throw Error('expired');
      if (command.action === 'accept') Object.assign(page.active, {
        state: 'connected', answeredAt: Date.now(), signal: { generation: 1, data: 'remote' },
      });
      return structuredClone(page);
    },
  });
  t.after(() => calls.dispose());
  return {
    calls, page, media, requests, get view() { return view; },
    async wake() { calls.wake(++revision); await settle(); },
    async tick() { calls.tick(); await settle(); },
  };
}

test('a delayed in-app mute reply cannot mask a newer lock-screen unmute', async t => {
  const ack = Promise.withResolvers();
  let micMuted = false;
  const d = device(t, {
    async voiceMute(id, muted) {
      micMuted = muted;
      return muted ? ack.promise : true;
    },
  });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  assert.equal(d.view.current.phase, 'active');
  d.view.mute('call', true);
  assert.equal(micMuted, true);
  assert.ok(d.calls.background());
  // Android applies the notification action before notifying JavaScript.
  micMuted = false;
  d.calls.nativeAction({ id: 'call', action: 'mute', muted: micMuted });
  ack.resolve(true);
  await settle();
  d.calls.foreground();
  await settle();
  assert.equal(d.view.current.muted, micMuted);
});

for (const reason of ['previous call still closing', 'temporary status failure']) {
  test('foreground ring recovers after ' + reason, async t => {
    let blocked = true;
    const shown = [];
    const d = device(t, {
      incomingCallsSupported: true,
      async ringStatus() {
        if (blocked && reason === 'temporary status failure') throw Error('temporarily unavailable');
        return JSON.stringify(blocked
          ? { active: true, state: 'connected', callId: 'old', pairing: 'paired' }
          : { active: false, state: 'idle', pairing: 'paired' });
      },
      async ringPresent(event, expires) {
        if (blocked) return false;
        shown.push({ event, expires });
        return true;
      },
      async ringAction() { return true; },
    });
    d.page.active.ringEvent = 'new-event';
    await d.wake();
    assert.deepEqual(shown, []);
    assert.equal(d.view.busy, true);
    assert.equal(d.view.current, undefined);
    d.view.start('contact', 'voice');
    d.view.answer('call', 'voice');
    blocked = false;
    await d.tick();
    await d.wake();
    await d.tick();
    assert.deepEqual(shown, [{ event: 'new-event', expires: d.page.active.expiresAt }]);
    assert.deepEqual(d.media, []);
    assert.ok(d.requests.every(command => command.action === 'sync'));
  });
}

test('an OS refusal such as Do Not Disturb is final for that ring event', async t => {
  let presentations = 0;
  const d = device(t, {
    incomingCallsSupported: true,
    async ringStatus() { return JSON.stringify({ active: false, state: 'idle', pairing: 'paired' }); },
    async ringPresent() { presentations++; return false; },
    async ringAction() { return true; },
  });
  d.page.active.ringEvent = 'quiet';
  await d.wake();
  await d.tick();
  await d.wake();
  await d.tick();
  assert.equal(presentations, 1);
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.media, []);
});

test('a late tap on an expired foreground ring does not request the microphone', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const d = device(t);
  d.page.active.expiresAt = Date.now() + 1000;
  await d.wake();
  assert.equal(d.view.current.phase, 'incoming');
  t.mock.timers.tick(1001);
  await d.tick();
  d.view.answer('call', 'voice');
  await settle();
  assert.deepEqual(d.media, []);
  assert.ok(d.requests.every(command => command.action === 'sync'));
});

test('permission granted after the ring deadline cannot take over audio or answer', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const grant = Promise.withResolvers();
  const d = device(t, { voicePermission: () => grant.promise }, {
    async prepareAudio() { d.media.push('prepare'); },
  });
  d.page.active.expiresAt = Date.now() + 1000;
  await d.wake();
  d.view.answer('call', 'voice');
  t.mock.timers.tick(1001);
  grant.resolve(true);
  await settle();
  assert.deepEqual(d.media, []);
  assert.ok(d.requests.every(command => command.action === 'sync'));
});

test('loss of route status clears a stale Direct label without ending audio', async t => {
  let state = 'direct';
  const d = device(t, { async voiceHome() {} }, {
    homes: () => ({
      async route() {
        if (state === 'failed') throw Error('status unavailable');
        return state;
      },
      stop() {},
    }),
  });
  d.page.callsHome = 1;
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  assert.equal(d.view.current.route, 'direct');
  state = undefined;
  await d.tick();
  assert.equal(d.view.current.route, undefined);
  state = 'direct';
  await d.tick();
  assert.equal(d.view.current.route, 'direct');
  state = 'failed';
  await d.tick();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.route, undefined);
  state = 'peerHome';
  await d.tick();
  assert.equal(d.view.current.route, 'peerHome');
});

test('a route sample taken before reconnect cannot restore a stale Direct label', async t => {
  let alive = true;
  const stale = Promise.withResolvers();
  let route = stale.promise;
  const d = device(t, {
    async voiceHome() {},
    async voiceAlive() { return alive; },
  }, {
    homes: () => ({ route: async () => route, stop() {} }),
  });
  d.page.callsHome = 1;
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  assert.equal(d.view.current.phase, 'active');
  alive = false;
  await d.tick();
  assert.equal(d.view.current.phase, 'reconnecting');
  alive = true;
  route = 'localHome';
  await d.tick();
  assert.equal(d.view.current.phase, 'active');
  stale.resolve('direct');
  await settle();
  assert.notEqual(d.view.current.route, 'direct');
  await d.tick();
  assert.equal(d.view.current.route, 'localHome');
});

test('foreground tones follow transitions once, with silent sibling answer and teardown', async t => {
  const played = [];
  const voiceTone = async (id, cue) => { played.push(cue); return true; };
  const sibling = device(t, { voiceTone });
  await sibling.wake();
  await sibling.wake();
  sibling.page.active = null;
  await sibling.wake();
  assert.deepEqual(played, ['incoming', 'stop']);
  played.length = 0;
  const d = device(t, { voiceTone });
  await d.wake();
  d.view.answer('call', 'voice');
  await settle();
  await d.wake();
  assert.deepEqual(played, ['incoming', 'stop', 'connecting', 'connected']);
  d.view.end('call');
  await settle();
  assert.deepEqual(played.slice(4), ['disconnected']);
  const last = device(t, { voiceTone });
  await last.wake();
  last.calls.dispose();
  assert.deepEqual(played.slice(5), ['incoming', 'stop']);
});

test('route picker follows OS selection and ignores a stale pre-selection query', async t => {
  const stale = Promise.withResolvers();
  let selected = false, taps = 0;
  const d = device(t, {
    async voiceAudioRoute() { return selected ? 'bluetooth' : stale.promise; },
    async voiceChooseAudioRoute() { taps++; selected = true; return true; },
  });
  await d.wake();
  assert.equal(d.view.chooseAudioRoute, undefined);
  d.view.answer('call', 'voice');
  await settle();
  const choose = d.view.chooseAudioRoute;
  choose('call');
  choose('call');
  await settle();
  assert.equal(d.view.current.audioRoute, 'bluetooth');
  stale.resolve('speaker');
  await settle();
  assert.equal(d.view.current.audioRoute, 'bluetooth');
  d.view.end('call');
  choose('call');
  assert.equal(taps, 1);
});
