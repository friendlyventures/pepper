import assert from 'node:assert/strict';
import test from 'node:test';
import { callRouteLabel, callStatus, callVisual, groupCallRoster, recordLabel } from './callDisplay.ts';

const visual = { ready: true, local: 'off', remote: 'camera', camera: true, screen: true };
const call = { id: 'current', phase: 'active', visual };
const calls = { current: call, camera() {}, screen() {} };

test('the stage separates route from elapsed time without hiding a pending action or stale connection', () => {
  const active = { ...call, connectedAt: 0, route: 'direct' };
  assert.equal(callRouteLabel(active), 'Direct call');
  assert.equal(callStatus(active, 391000, 'Camera on', 'stage'), '6:31');
  assert.equal(callStatus(active, 391000, 'Preparing to share…', 'stage'), 'Preparing to share… · 6:31');
  assert.equal(callRouteLabel({ ...active, route: 'peerHome' }), 'Via their node');
  const reconnect = { ...active, phase: 'reconnecting' };
  assert.equal(callRouteLabel(reconnect), undefined);
  assert.equal(callStatus(reconnect, 391000, undefined, 'stage'), 'Reconnecting…');
});

test('three-person preview uses the joined roster and distinguishes identical names', () => {
  const members = [{ id: 'me', name: 'A' }, { id: 'a123', name: 'Sam' }, { id: 'b123', name: 'Sam' }];
  const peer = { id: 'group:one', group: { members, pending: [{ id: 'p', name: 'Pat' }] } };
  assert.deepEqual(groupCallRoster(peer, 'me').map(p => p.name), ['You', 'Sam · a123', 'Sam · b123']);
  const room = { starter: 'a123', members: ['me', 'a123'], joining: ['b123'] };
  assert.deepEqual(groupCallRoster(peer, 'me', room).map(p => p.status), ['In call', 'Started call', 'Joining…']);
  // The starter can leave while the two remaining members keep talking.
  const pair = { ...room, members: ['me', 'b123'], joining: [] };
  assert.deepEqual(groupCallRoster(peer, 'me', pair, 'active').map(p => p.status),
    ['In call', 'Not in call', 'In call']);
  assert.deepEqual(groupCallRoster(peer, 'other'), []);
  members.push({ id: 'p', name: 'Pat' });
  assert.deepEqual(groupCallRoster(peer, 'me'), []);
});

test('a group voice call never inherits camera controls, screen sharing or a home route', () => {
  const live = { ...call, room: { starter: 'a', members: ['a', 'b'], joining: ['c'] } };
  const state = callVisual(live, calls, true);
  assert.equal(state.remote, 'off');
  assert.ok(!state.preview && !state.startCamera && !state.startScreen);
  assert.equal(callStatus({ ...live, route: 'direct' }, 0), 'Direct call');
  assert.equal(callStatus({ ...live, route: 'peerHome' }, 0), 'Reconnecting…');
  assert.equal(recordLabel({ peer: 'group:one', kind: 'voice', outcome: 'missed' }), 'Missed group call');
});

test('sharing requires a ready path, a free presenter slot and local capture support', () => {
  const controls = callVisual(call, calls, true);
  assert.ok(controls.startCamera && controls.startScreen);
  const presentation = callVisual({ ...call, visual: { ...visual, remote: 'screen' } }, calls, true);
  assert.equal(presentation.remote, 'screen');
  assert.ok(!presentation.startScreen && presentation.startCamera);
  assert.ok(!callVisual(call, { ...calls, screen: undefined }, true).startScreen);
  const waiting = callVisual({ ...call, visual: { ...visual, ready: false } }, calls, true);
  assert.ok(!waiting.startScreen && !waiting.startCamera && waiting.remote === 'off');
  const fallback = callVisual({ ...call, route: 'peerHome' }, calls, true);
  assert.ok(!fallback.startScreen && !fallback.startCamera && fallback.remote === 'off');
});

test('a screen can switch to camera only while active and ready, with one choice in flight', () => {
  const shared = { ...call, visual: { ...visual, local: 'screen' } };
  const live = callVisual(shared, calls, true);
  assert.ok(live.startCamera && live.sharing && !live.startScreen);
  for (const blocked of [{ minimized: true }, { route: 'localHome' }, { phase: 'reconnecting' },
    { visual: { ...shared.visual, camera: false } }]) {
    assert.ok(!callVisual({ ...shared, ...blocked }, calls, true).startCamera);
  }
  const switching = callVisual({ ...shared, visual: { ...shared.visual, pendingSource: 'camera' } }, calls, true);
  assert.equal(switching.stopCameraLabel, 'Cancel camera');
  assert.ok(!switching.startScreen && !switching.startCamera && !switching.preview);
  const failed = { ...shared, phase: 'failed', failure: 'No answer' };
  const hidden = callVisual(failed, calls, true);
  assert.ok(!hidden.sharing && !hidden.cameraOn && !hidden.startCamera && hidden.remote === 'off');
  assert.equal(callStatus(failed, 0), 'No answer');
});

test('an unavailable renderer or a minimized call never offers new capture', () => {
  const missing = callVisual(call, calls, false);
  assert.ok(!missing.startCamera && !missing.startScreen && missing.remote === 'off');
  const hidden = callVisual({ ...call, minimized: true }, calls, true);
  assert.ok(!hidden.startCamera && !hidden.startScreen);
  const pending = { ...visual, pendingSource: 'camera', pending: true };
  const camera = callVisual({ ...call, visual: pending }, calls, false);
  assert.ok(camera.cameraOn && !camera.preview && !camera.flip);
  assert.equal(camera.stopCameraLabel, 'Cancel camera');
  const live = callVisual({ ...call, visual: { ...visual, local: 'screen' } }, calls, false);
  assert.equal(live.stopScreenLabel, 'Stop sharing');
  assert.ok(live.sharing && !live.startCamera);
});

test('stop remains available while choosing a source or reconnecting but never targets a new call', () => {
  const choosing = { ...call, visual: { ...visual, pending: true, pendingSource: 'screen' } };
  const pending = callVisual(choosing, calls, true);
  assert.equal(pending.stopScreenLabel, 'Cancel sharing');
  assert.ok(pending.sharing && !pending.startCamera && !pending.startScreen);
  const camera = { ...call, visual: { ...visual, local: 'camera' } };
  assert.ok(callVisual(camera, calls, true).preview);
  assert.ok(callVisual(camera, calls, true).startScreen);
  const swap = callVisual({ ...camera, visual: { ...camera.visual, pending: true, pendingSource: 'screen' } }, calls, true);
  assert.equal(swap.stopScreenLabel, 'Cancel sharing');
  assert.ok(swap.sharing && !swap.cameraOn && !swap.flip && !swap.startScreen);
  const sender = { ...call, minimized: true, visual: { ...visual, local: 'screen' } };
  const minimized = callVisual(sender, calls, true);
  assert.equal(minimized.stopScreenLabel, 'Stop sharing');
  assert.ok(minimized.sharing && !minimized.startCamera && !minimized.startScreen);
  const reconnecting = callVisual({ ...camera, phase: 'reconnecting' }, calls, true);
  assert.ok(reconnecting.cameraOn && !reconnecting.preview && reconnecting.remote === 'off');
  const stale = callVisual(camera, { ...calls, current: { id: 'next' } }, true);
  assert.ok(!stale.cameraOn && !stale.preview && stale.remote === 'off');
});

test('both Stop controls and preview survive dual capture and its pending permission prompts', () => {
  for (const state of [
    { local: 'camera', localCamera: true, pendingSource: 'screen' },
    { local: 'screen', pendingSource: 'camera' },
    { local: 'screen', localCamera: true },
  ]) {
    const stage = callVisual({ ...call, visual: { ...visual, dual: true, ...state } }, calls, true);
    assert.ok(stage.cameraOn && stage.sharing);
    assert.ok(!stage.startCamera && !stage.startScreen);
    assert.equal(stage.preview, !!state.localCamera);
    assert.equal(stage.stopCameraLabel, state.pendingSource === 'camera' ? 'Cancel camera' : 'Turn off camera');
    assert.equal(stage.stopScreenLabel, state.pendingSource === 'screen' ? 'Cancel sharing' : 'Stop sharing');
  }
});

test('video dialing keeps the stage without previewing or starting capture until connected', () => {
  const dial = { ...call, phase: 'calling', kind: 'video', visual: undefined };
  const initial = callVisual(dial, calls, true);
  assert.ok(initial.setup && !initial.cameraOn && !initial.startCamera && !initial.startScreen);
  for (const phase of ['calling', 'ringing', 'connecting']) {
    const pending = callVisual({ ...dial, phase, visual: { ...visual, pendingSource: 'camera' } }, calls, true);
    assert.ok(pending.setup && pending.cameraOn && !pending.preview && pending.remote === 'off');
    assert.equal(pending.stopCameraLabel, 'Cancel camera');
    assert.ok(!pending.startCamera && !pending.startScreen);
  }
  for (const change of [{ phase: 'incoming' }, { kind: 'voice' }, { minimized: true }, { phase: 'failed' }])
    assert.equal(callVisual({ ...dial, ...change }, calls, true).setup, false);
});

test('a remote source must keep its surface while waiting for the first presented frame', () => {
  for (const remote of ['screen', 'camera']) {
    const view = { ...visual, remote, local: 'camera' };
    const state = callVisual({ ...call, visual: view }, calls, true);
    assert.equal(state.remote, remote);
    assert.equal(state.sending, remote === 'screen' ? 'Waiting for screen…' : 'Waiting for video…');
    const ready = { ...view, remoteWidth: 720, remoteHeight: 1280 };
    assert.equal(callVisual({ ...call, visual: ready }, calls, true).sending, 'Camera on');
    const failed = { ...ready, local: 'off', cameraFailed: true };
    const retry = callVisual({ ...call, visual: failed }, calls, true);
    assert.equal(retry.remote, remote);
    assert.equal(retry.sending, 'Camera unavailable');
    assert.ok(retry.startCamera);
  }
});
