import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnectionTitle, nodeConnectionLabel } from '../useConnectionTitle.ts';

test('Settings names a known live path and does not infer one on an older client or while disconnected', () => {
  assert.equal(nodeConnectionLabel('online', 'direct'), 'Direct');
  assert.equal(nodeConnectionLabel('online', 'relay'), 'Via relay');
  assert.equal(nodeConnectionLabel('online'), 'Connected to node');
  assert.equal(nodeConnectionLabel('offline', 'direct'), 'Node offline');
  assert.equal(nodeConnectionLabel('connecting', 'relay'), 'Connecting…');
});

function setup(t, disconnected) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  t.mock.method(performance, 'now', () => Date.now());
  const shown = [];
  const controller = createConnectionTitle(title => shown.push(title), disconnected);
  return { ...controller, shown, tick: ms => t.mock.timers.tick(ms) };
}

test('a chat handoff keeps the status visible through catch-up without implying the contact is offline', t => {
  const { update, shown, tick } = setup(t, 'Reconnecting…');
  update({ connection: 'offline' });
  tick(390);
  update({ connection: 'online' });
  tick(1000);
  assert.deepEqual(shown, []);
  update({ connection: 'offline' });
  tick(900);
  update({ connection: 'online', catchingUp: true });
  tick(1600);
  update({ connection: 'online' });
  assert.deepEqual(shown, ['Reconnecting…', 'Updating…', undefined]);
});

test('a 500 ms launch and a quick offline retry stay silent', t => {
  const { update, shown, tick } = setup(t);
  update({ connection: 'connecting' });
  tick(350);
  update({ connection: 'connecting', catchingUp: true });
  tick(150);
  update({ connection: 'online' });
  tick(1000);
  update({ connection: 'offline' });
  tick(500);
  update({ connection: 'offline', catchingUp: true });
  tick(100);
  update({ connection: 'online' });
  tick(1000);
  assert.deepEqual(shown, []);
});

test('foreground reconnect shares one grace period with sync and holds from first display', t => {
  const { update, shown, tick } = setup(t);
  update({ connection: 'online', checkingConnection: true });
  tick(600);
  update({ connection: 'online', catchingUp: true });
  tick(149);
  assert.deepEqual(shown, []);
  tick(1);
  update({ connection: 'online' });
  tick(699);
  assert.deepEqual(shown, ['Updating…']);
  tick(1);
  assert.deepEqual(shown, ['Updating…', undefined]);
  update({ connection: 'connecting' });
  tick(750);
  assert.equal(shown.at(-1), 'Connecting…');
});

test('brief final sync and retry do not flash intermediate states', t => {
  const { update, shown, tick } = setup(t);
  update({ connection: 'connecting' });
  tick(750);
  update({ connection: 'offline' });
  tick(80);
  update({ connection: 'offline', catchingUp: true });
  tick(100);
  update({ connection: 'online' });
  tick(520);
  assert.deepEqual(shown, ['Connecting…', undefined]);
});

test('persistent failure clears immediately on recovery and a long sync stays visible', t => {
  const { update, shown, tick } = setup(t);
  update({ connection: 'offline' });
  tick(750);
  update({ connection: 'offline', catchingUp: true });
  assert.deepEqual(shown, ['Offline', undefined]);
  tick(750);
  update({ connection: 'connecting' });
  tick(50);
  update({ connection: 'online' });
  tick(650);
  assert.deepEqual(shown, ['Offline', undefined, 'Updating…', undefined]);
});

test('revocation and demo clear immediately, disposal cancels any pending display', t => {
  const { update, shown, tick, dispose } = setup(t);
  for (const connection of ['revoked', 'demo']) {
    update({ connection: 'connecting' });
    tick(750);
    update({ connection, catchingUp: true });
    assert.equal(shown.at(-1), undefined);
  }
  update({ connection: 'connecting' });
  tick(500);
  dispose();
  tick(1000);
  assert.deepEqual(shown, ['Connecting…', undefined, 'Connecting…', undefined]);
});
