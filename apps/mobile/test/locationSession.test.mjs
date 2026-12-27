import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const loader = registerHooks({
  resolve: (name, context, next) => next(name.startsWith('.') && !name.endsWith('.ts') ? name + '.ts' : name, context),
});
const { createLocationSession } = await import('../locationSession.ts');
const { parseLocation } = await import('../location.ts');
loader.deregister();

const initial = { latitude: 51, longitude: 0, accuracy: 12, timestamp: 1_798_143_800_000 };
function setup(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: initial.timestamp });
  const events = { ended: [], edits: [], warnings: [], begins: 0 };
  const book = {
    account: { id: 'me' }, connection: 'online', editMessage() {},
    contacts: [{ id: 'a' }, { id: 'bot', bot: {} }, { id: 'group:one', group: {} }, { id: 'me', saved: true }],
    send(peer, body) {
      return events.message = {
        sender: 'me', recipient: peer, id: 'draft', submissionId: 'draft', status: 'queued', body,
      };
    },
  };
  const session = createLocationSession({
    identify: () => 'session', book: () => book, initial: book.send,
    begin: async () => { events.begins++; if (events.denied) throw Error('Denied'); },
    end: async id => { events.ended.push(id); },
    display: share => { events.active = share; },
    lookup: () => events.message, cancel: () => { delete events.message; },
    warn: text => events.warnings.push(text),
    async edit(original, body) {
      assert.equal(original.id, 'server');
      events.edits.push(parseLocation(body));
      if (events.delay) await events.delay;
      if (events.offline) throw Error('Offline');
      events.message = { ...original, body, editedAt: Date.now() };
    },
  });
  async function confirm() {
    events.message = { ...events.message, id: 'server', status: 'saved' };
    session.advance();
    await setImmediate();
  }
  t.after(() => session.dispose());
  return { session, events, book, confirm };
}

test('only initiate a bounded live session for an online direct human chat after permission', async t => {
  const { session, book, events } = setup(t);
  for (const id of ['group:one', 'me', 'bot', 'unknown']) await assert.rejects(session.start(id, initial, 15));
  await assert.rejects(session.start('a', initial, 999));
  await assert.rejects(session.start('a', { ...initial, timestamp: Date.now() - 61000 }, 15));
  book.connection = 'offline';
  await assert.rejects(session.start('a', initial, 60));
  assert.equal(events.begins, 0);
  book.connection = 'online';
  events.denied = true;
  await assert.rejects(session.start('a', initial, 60), /Denied/);
  assert.equal(events.message, undefined);
  assert.equal(events.active, undefined);
  session.sendLocation('group:one', { ...initial, expiresAt: Date.now() + 1000 });
  assert.deepEqual(parseLocation(events.message.body), initial);
});

test('a delayed first pin is canceled without publishing a live position', async t => {
  const { session, events } = setup(t);
  await session.start('a', initial, 15);
  assert.deepEqual(parseLocation(events.message.body), initial);
  t.mock.timers.tick(45_000);
  assert.deepEqual(events.ended, ['session']);
  assert.equal(events.warnings.length, 1);
  assert.equal(events.message, undefined);
  assert.equal(events.edits.length, 0);
});

test('coalesce recent fixes, pin one ID, and freeze the in-flight point on stop', async t => {
  const { session, events, confirm } = setup(t);
  await session.start('a', initial, 480);
  await confirm();
  assert.equal(events.edits[0].expiresAt, initial.timestamp + 8 * 3600_000);
  const gate = Promise.withResolvers();
  events.delay = gate.promise;
  for (const latitude of [52, 53, 54]) {
    t.mock.timers.tick(5000);
    session.onFix('session', { ...initial, latitude, timestamp: Date.now() });
  }
  assert.deepEqual(events.edits.map(m => m.latitude), [51, 53]);
  session.stop();
  assert.deepEqual(events.ended, ['session']);
  assert.equal(events.active, undefined);
  session.onFix('session', { ...initial, latitude: 55, timestamp: Date.now() + 123 });
  gate.resolve();
  await setImmediate();
  assert.deepEqual(events.edits.map(m => m.latitude), [51, 53, 53]);
  assert.equal(events.edits[2].stoppedAt, Date.now());
});

test('deletion, account replacement, and expiry each end tracking without a delayed write', async t => {
  for (const mode of ['delete', 'account', 'expiry']) {
    await t.test(mode, async t => {
      const { session, events, book, confirm } = setup(t);
      await session.start('a', initial, 15);
      await confirm();
      if (mode === 'delete') delete events.message;
      if (mode === 'account') book.account.id = 'other';
      if (mode === 'expiry') t.mock.timers.tick(900_000);
      session.advance();
      session.onFix('session', { ...initial, timestamp: Date.now() + 1 });
      assert.deepEqual(events.ended, ['session']);
      assert.equal(events.edits.length, 1);
    });
  }
});

test('a native stop retries only the frozen point and reports an unconfirmed stop offline', async t => {
  const { session, events, confirm } = setup(t);
  await session.start('a', initial, 60);
  await confirm();
  events.offline = true;
  session.onStop('session');
  await setImmediate();
  t.mock.timers.tick(3000);
  await setImmediate();
  assert.equal(events.edits.length, 3);
  assert.deepEqual(events.edits[1], events.edits[2]);
  t.mock.timers.tick(30_000);
  assert.equal(events.warnings.length, 1);
  assert.deepEqual(events.ended, ['session']);
});
