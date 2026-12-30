import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalls } from '../callSession.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Drive the real controller. Only the owner replies and native callbacks are synthetic.
async function desktop(t, { windows = false, reserve, route, picker = true, canShare = () => true } = {}) {
  let view, revision = 0;
  const events = [];
  const page = { version: 1, peers: ['other'], videoPeers: [], active: null, history: [], missed: 0, seen: 0 };
  const status = { ready: false, generation: 1, local: 'off', remote: 'off' };
  const calls = createCalls({
    uuid: () => 'call', approved: peer => peer === 'other', mediaVersion: () => 1,
    publish: next => { view = next; }, failed: message => events.push(message),
    homes: route && (() => ({ route, stop() {} })),
    engine: {
      get screenSendSupported() { return canShare(); }, screenReceiveSupported: true, videoSupported: false,
      voiceHome: route && (async () => '{}'),
      voicePermission: async () => { events.push('mic'); return true; },
      voiceMediaPermission: async () => { events.push('camera'); return false; },
      voiceOpen: async () => 'audio', voiceOpenMedia: async () => 'media',
      voiceConnect: async () => true, voiceMute: async () => true, voiceAlive: async () => true,
      voiceClose: async () => {}, voiceVisualStatus: async () => ({ ...status }),
      ...(windows && {
        voicePrepareScreen(id) { events.push('prepare ' + id); return true; },
        voiceScreenIntent(id) { events.push('intent ' + id); return true; },
      }),
      voiceScreen: async (id, enabled) => {
        if (enabled) events.push('picker ' + id);
        status.local = enabled && picker ? 'screen' : 'off';
        return !enabled || picker;
      },
    },
    request: async command => {
      const { action, id, peer } = command;
      if (action === 'invite') {
        events.push(command.mode ?? 'voice');
        page.active = { id, peer, direction: 'outgoing', state: 'ringing', signal: null };
      } else if (action === 'screen') {
        if (command.enabled) {
          events.push('reserve ' + id);
          await reserve;
        }
        page.active.screen = command.enabled;
      } else if (action === 'end' || action === 'cancel') page.active = null;
      const reply = structuredClone(page);
      if (command.probe !== 'other') reply.peers = [];
      return reply;
    },
  });
  t.after(() => calls.dispose());
  if (route) page.callsHome = 1;
  const wake = () => { calls.wake(++revision); return settle(); };
  const tick = () => { calls.tick(); return settle(); };
  await wake();
  t.after(view.observe('other'));
  await settle();
  return {
    page, status, events, tick, wake, get view() { return view; },
    async answer(screenReceive = true) {
      Object.assign(page.active, {
        state: 'connected', signal: { generation: 1, data: 'remote' },
        peerMedia: { video: false, screenSend: false, screenReceive },
      });
      await wake();
      await tick();
    },
  };
}

test('Share Screen with no camera starts voice and waits for the direct track and presenter grant', async t => {
  const grant = Promise.withResolvers();
  const d = await desktop(t, { windows: true, reserve: grant.promise });
  assert.equal(d.view.canCall('other', 'video'), false);
  d.view.startScreen('other');
  assert.deepEqual(d.events, ['prepare call', 'mic']);
  await settle();
  assert.equal(d.view.current.phase, 'calling');
  await d.answer();
  assert.equal(d.view.current.phase, 'active');
  assert.deepEqual(d.events, ['prepare call', 'mic', 'voice']);
  d.status.ready = true;
  await d.tick();
  await d.tick();
  assert.deepEqual(d.events, ['prepare call', 'mic', 'voice', 'intent call', 'reserve call']);
  grant.resolve();
  await settle();
  await d.wake();
  await d.tick();
  assert.equal(d.view.current.visual.local, 'screen');
  assert.deepEqual(d.events, ['prepare call', 'mic', 'voice', 'intent call', 'reserve call', 'picker call']);
});

test('canceling the system picker leaves voice active without reopening on a poll', async t => {
  const d = await desktop(t, { picker: false });
  d.view.startScreen('other');
  await settle();
  d.status.ready = true;
  await d.answer();
  await d.wake();
  await d.tick();
  assert.equal(d.view.current.phase, 'active');
  assert.equal(d.view.current.visual.local, 'off');
  assert.deepEqual(d.events, ['mic', 'voice', 'reserve call', 'picker call']);
});

test('an answer on a voice-only device or a private home route never opens the picker', async t => {
  for (const [route, receivesScreen] of [['direct', false], ['peerHome', true]]) {
    const d = await desktop(t, { route: route === 'direct' ? undefined : async () => route });
    d.view.startScreen('other');
    await settle();
    d.status.ready = true;
    await d.answer(receivesScreen);
    await d.tick();
    assert.equal(d.view.current.route, route);
    assert.equal(d.view.current.phase, 'active');
    if (!receivesScreen) assert.match(d.events.pop(), /can’t receive a shared screen.*Voice is still connected/);
    assert.deepEqual(d.events, ['mic', 'voice']);
  }
});

for (const action of ['end', 'minimize']) {
  test(`a late presenter grant after ${action} cannot open the picker`, async t => {
    const grant = Promise.withResolvers();
    const d = await desktop(t, { reserve: grant.promise });
    d.view.startScreen('other');
    await settle();
    d.status.ready = true;
    await d.answer();
    assert.deepEqual(d.events, ['mic', 'voice', 'reserve call']);
    if (action === 'end') d.view.end('call');
    else d.view.minimize('call', true);
    grant.resolve();
    await settle();
    if (action === 'end') assert.equal(d.view.current, undefined);
    else {
      assert.equal(d.view.current.minimized, true);
      assert.equal(d.view.current.visual.local, 'off');
      assert.equal(d.view.current.visual.pending, false);
    }
    assert.deepEqual(d.events, ['mic', 'voice', 'reserve call']);
  });
}

test('a stale share action cannot prepare a screen or ask for permission after the peer goes offline', async t => {
  const d = await desktop(t, { windows: true });
  const stale = d.view;
  d.page.peers = [];
  await d.wake();
  stale.startScreen('other');
  await settle();
  assert.equal(d.view.current, undefined);
  assert.deepEqual(d.events, []);
});

test('the same peer becomes shareable after the desktop visual probe completes without a camera', async t => {
  let ready = false;
  const d = await desktop(t, { windows: true, canShare: () => ready });
  assert.equal(d.view.startScreen, undefined);
  ready = true;
  await d.wake();
  assert.equal(typeof d.view.startScreen, 'function');
  assert.equal(d.view.video, false);
  const old = d.view;
  ready = false;
  await d.wake();
  assert.equal(d.view.startScreen, undefined);
  old.startScreen('other');
  await settle();
  assert.deepEqual(d.events, []);
});

test('minimizing before the direct track is ready cancels the share, even after restoring', async t => {
  const d = await desktop(t);
  d.view.startScreen('other');
  await settle();
  await d.answer();
  d.view.minimize('call', true);
  d.view.minimize('call', false);
  d.status.ready = true;
  await d.tick();
  assert.equal(d.view.current.visual.ready, true);
  assert.deepEqual(d.events, ['mic', 'voice']);
});
