const assert = require('node:assert/strict');
const test = require('node:test');
const { mediaSession } = require('../electron/voice-visual.cjs');

test('detached placement belongs to one live authorized remote, never to renderer handles', async () => {
  const commands = [];
  const peer = 'a'.repeat(64);
  const accepted = { id: 'call', peer, state: 'connected', mode: 'voice', direction: 'incoming',
    peerMedia: { video: true, screenSend: true } };
  const target = {};
  let place, closed;
  const host = {
    visible: () => true, focused: () => true,
    viewer(id, options, state, move, clear) {
      place = rect => move(target, rect);
      closed = false;
      return { opened: Promise.resolve(true), close() { closed = true; clear(); }, update() {} };
    },
    size: () => ({ width: 800, height: 600, scale: 1, zoomFactor: 1 }),
    destination: window => window === target ? '123' : 'unexpected',
  };
  let remote = 'camera';
  const send = async command => {
    commands.push(command);
    return JSON.stringify(command.op === 'status'
      ? { ready: true, generation: 1, remote, local: 'off' } : { ok: true });
  };
  let awake;
  const media = mediaSession({ ...accepted, accepted, endpoint: 'b'.repeat(64), sent: performance.now() },
    false, host, send, { display: enabled => { awake = enabled; } });
  const rect = { x: 0, y: 0, width: 640, height: 320, zoom: 1, panX: 0, panY: 0 };
  assert.equal(await media.call('viewer', {}), false);
  await media.call('visualStatus');
  assert.equal(awake, false);
  await media.call('scene', { ...rect, viewer: '666' });
  assert.equal(awake, true);
  assert.deepEqual(commands.at(-1), { op: 'scene', rect });
  assert.equal(await media.call('viewer', {}), true);
  assert.equal(await media.call('viewer', {}), false);
  place({ ...rect, viewer: '666' });
  await media.call('scene', null);
  assert.deepEqual(commands.at(-1), { op: 'scene', rect, viewer: '123' });
  place({ ...rect, preview: { ...rect } });
  assert.equal(awake, false);
  assert.equal(commands.at(-1).rect, null);
  const stale = place;
  await media.call('viewer', null);
  assert.equal(closed, true);
  remote = 'screen';
  await media.call('visualStatus');
  assert.equal(await media.call('viewer', {}), true);
  place(rect);
  stale(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(awake, true);
  place(rect);
  place(null);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(awake, false, 'late scene approval after minimizing must not prevent sleep');
  place(rect);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands.at(-1), { op: 'scene', rect, viewer: '123' });
  media.reply({}, { active: null }, performance.now());
  assert.equal(awake, false);
  assert.equal(closed, true);
  place(rect);
  assert.equal(commands.at(-1).rect, null);
  assert.equal(await media.call('viewer', {}), false);
});
