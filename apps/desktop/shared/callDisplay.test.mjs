import assert from 'node:assert/strict';
import test from 'node:test';
import { callStatus, callVisual, groupCallRoster, recordLabel } from './callDisplay.ts';

const visual = { ready: true, local: 'off', remote: 'camera', camera: true, screen: true };
const call = { id: 'current', phase: 'active', visual };
const calls = { current: call, camera() {}, screen() {} };

test('three-person preview uses the joined roster and distinguishes identical names', () => {
  const members = [{ id: 'me', name: 'A' }, { id: 'a123', name: 'Sam' }, { id: 'b123', name: 'Sam' }];
  const peer = { id: 'group:one', group: { members, pending: [{ id: 'p', name: 'Pat' }] } };
  assert.deepEqual(groupCallRoster(peer, 'me').map(p => p.name), ['You', 'Sam · a123', 'Sam · b123']);
  const room = { starter: 'a123', members: ['me', 'a123'], joining: ['b123'] };
  assert.deepEqual(groupCallRoster(peer, 'me', room).map(p => p.status), ['In call', 'Started call', 'Joining…']);
  assert.deepEqual(groupCallRoster(peer, 'other'), []);
  members.push({ id: 'p', name: 'Pat' });
  assert.deepEqual(groupCallRoster(peer, 'me'), []);
});

test('a group voice call never inherits camera controls, screen sharing or a home route', () => {
  const live = { ...call, room: { starter: 'a', members: ['a', 'b'], joining: ['c'] } };
  const state = callVisual(live, calls);
  assert.equal(state.remote, 'off');
  assert.ok(!state.preview && !state.startCamera && !state.startScreen);
  assert.equal(callStatus({ ...live, route: 'direct' }, 0), 'Direct call');
  assert.equal(callStatus({ ...live, route: 'peerHome' }, 0), 'Reconnecting…');
  assert.equal(recordLabel({ peer: 'group:one', kind: 'voice', outcome: 'missed' }), 'Missed group call');
});

test('sharing requires a ready path, a free presenter slot and local capture support', () => {
  const controls = callVisual(call, calls);
  assert.ok(controls.startCamera && controls.startScreen);
  const presentation = callVisual({ ...call, visual: { ...visual, remote: 'screen' } }, calls);
  assert.equal(presentation.remote, 'screen');
  assert.ok(!presentation.startScreen && presentation.startCamera);
  assert.ok(!callVisual(call, { ...calls, screen: undefined }).startScreen);
  const waiting = callVisual({ ...call, visual: { ...visual, ready: false } }, calls);
  assert.ok(!waiting.startScreen && !waiting.startCamera && waiting.remote === 'off');
  const fallback = callVisual({ ...call, route: 'peerHome' }, calls);
  assert.ok(!fallback.startScreen && !fallback.startCamera && fallback.remote === 'off');
});

test('stop remains available while choosing a source or reconnecting but never targets a new call', () => {
  const choosing = { ...call, visual: { ...visual, pending: true, pendingSource: 'screen' } };
  const pending = callVisual(choosing, calls);
  assert.ok(pending.sharing && !pending.startCamera && !pending.startScreen);
  const camera = { ...call, visual: { ...visual, local: 'camera' } };
  assert.ok(callVisual(camera, calls).preview);
  const reconnecting = callVisual({ ...camera, phase: 'reconnecting' }, calls);
  assert.ok(reconnecting.cameraOn && !reconnecting.preview && reconnecting.remote === 'off');
  const stale = callVisual(camera, { ...calls, current: { id: 'next' } });
  assert.ok(!stale.cameraOn && !stale.preview && stale.remote === 'off');
});
