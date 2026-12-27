import assert from 'node:assert/strict';
import test from 'node:test';
import { createUpdateLifecycle, deferAutomaticUpdate } from '../updateLifecycle.ts';

function fixture(t, overrides = {}) {
  const check = t.mock.fn(async () => true);
  const download = t.mock.fn(async () => true);
  const reload = t.mock.fn(async () => {});
  const states = [];
  const app = createUpdateLifecycle({
    check, download, pending: () => false, safe: () => true,
    keyboardVisible: () => false, hasPendingSend: () => false,
    confirmRestart: async () => assert.fail('unexpected warning'),
    nextFrame: async () => {}, reload, render: state => states.push(state), ...overrides,
  });
  async function resume() {
    await app.change('background');
    await app.change('active');
  }
  return { app, check, download, reload, states, resume };
}

test('stage once in the foreground, activate only on a real return', async t => {
  for (const pending of [true, false]) {
    const { app, check, states, download, reload, resume } = fixture(t, { pending: () => pending });
    for (const phase of ['background', 'active', 'inactive', 'active']) await app.change(phase);
    assert.equal(check.mock.callCount(), pending ? 0 : 1);
    assert.equal(download.mock.callCount(), pending ? 0 : 1);
    assert.equal(states.at(-1), 'ready');
    assert.equal(reload.mock.callCount(), 0);
    await resume();
    await app.change('active');
    assert.equal(reload.mock.callCount(), 1);
  }
});

test('a tap joins automatic staging, but resuming mid-download never interrupts the session', async t => {
  for (const background of [true, false]) {
    const request = Promise.withResolvers();
    const download = t.mock.fn(() => request.promise);
    const { app, reload, states, resume } = fixture(t, { download });
    const discovery = app.change('active');
    await Promise.resolve();
    assert.equal(states.at(-1), 'available');
    const install = app.install(() => true);
    if (background) await resume();
    request.resolve(true);
    await Promise.all([discovery, install]);
    assert.equal(download.mock.callCount(), 1);
    if (background) {
      assert.equal(reload.mock.callCount(), 0);
      assert.equal(states.at(-1), 'ready');
      await resume();
    }
    assert.equal(reload.mock.callCount(), 1);
  }
});

test('a busy return or incoming native handoff defers automatic activation until a later return', async t => {
  let safe = true;
  let interrupt = () => {};
  const { app, resume, reload } = fixture(t, {
    safe: () => safe, nextFrame: async () => interrupt(),
  });
  await app.change('active');
  safe = false;
  await resume();
  assert.equal(await app.install(() => true), 'busy');
  safe = true;
  await app.change('active');
  await app.change('background');
  deferAutomaticUpdate();
  await app.change('active');
  interrupt = deferAutomaticUpdate;
  await resume();
  interrupt = () => { safe = false; };
  await resume();
  assert.equal(reload.mock.callCount(), 0);
  safe = true;
  interrupt = () => {};
  await resume();
  assert.equal(reload.mock.callCount(), 1);
});

test('an empty composer can update with the keyboard or a picker still visible', async t => {
  for (const keyboard of [true, false]) {
    const { app, resume, reload } = fixture(t, { keyboardVisible: () => keyboard });
    await app.change('active');
    if (!keyboard) app.block('automatic');
    await resume();
    assert.equal(reload.mock.callCount(), 0);
    await app.install(() => true);
    assert.equal(reload.mock.callCount(), 1);
  }
});

test('pending work asks once per explicit restart and never overrides automatic protection', async t => {
  for (const queued of [true, false]) {
    let accept = false;
    const confirmRestart = t.mock.fn(async () => accept);
    const { app, resume, states, reload } = fixture(t, { hasPendingSend: () => queued, confirmRestart });
    await app.change('active');
    if (!queued) app.block('confirm');
    await resume();
    assert.equal(confirmRestart.mock.callCount(), 0);
    await app.install(() => true);
    assert.equal(states.at(-1), 'ready');
    assert.equal(reload.mock.callCount(), 0);
    accept = true;
    await Promise.all([app.install(() => true), app.install(() => true)]);
    assert.equal(confirmRestart.mock.callCount(), 2);
    assert.equal(reload.mock.callCount(), 1);
  }
});

test('a slow download checks the draft at restart, including changes after the tap', async t => {
  for (const endedWithDraft of [true, false]) {
    const staged = Promise.withResolvers();
    const confirmRestart = t.mock.fn(async () => false);
    const { app, reload } = fixture(t, { download: () => staged.promise, confirmRestart });
    const discovery = app.change('active');
    await Promise.resolve();
    if (!endedWithDraft) app.block('confirm');
    const install = app.install(() => true);
    assert.equal(confirmRestart.mock.callCount(), 0);
    app.block(endedWithDraft ? 'confirm' : undefined);
    staged.resolve(true);
    await Promise.all([discovery, install]);
    assert.equal(confirmRestart.mock.callCount(), Number(endedWithDraft));
    assert.equal(reload.mock.callCount(), Number(!endedWithDraft));
  }
});

test('a restart confirmation cannot follow a different screen, handoff, session or node update', async t => {
  for (const interrupt of ['blur', 'handoff', 'background', 'node']) {
    let focused = true;
    const answer = Promise.withResolvers();
    const { app, reload, states } = fixture(t, { confirmRestart: () => answer.promise });
    await app.change('active');
    app.block('confirm');
    const install = app.install(() => focused);
    if (interrupt === 'blur') focused = false;
    if (interrupt === 'handoff') deferAutomaticUpdate();
    if (interrupt === 'background') await app.change('background');
    if (interrupt === 'node') app.block('all');
    answer.resolve(true);
    await install;
    assert.equal(reload.mock.callCount(), 0);
    assert.equal(states.at(-1), 'ready');
  }
});

test('an offer discovered while suspended waits for foreground to stage', async t => {
  const response = Promise.withResolvers();
  const { app, resume, download, reload } = fixture(t, { check: () => response.promise });
  const discovery = app.change('active');
  await app.change('background');
  response.resolve(true);
  await discovery;
  assert.equal(download.mock.callCount(), 0);
  await app.change('active');
  assert.equal(download.mock.callCount(), 1);
  assert.equal(reload.mock.callCount(), 0);
  await resume();
  assert.equal(reload.mock.callCount(), 1);
});

test('node ordering gates a pending OTA even during resume and allows explicit recovery', async t => {
  const { app, resume, download, reload } = fixture(t, {
    nextFrame: async () => app.block('all'),
  });
  await app.change('active');
  await resume();
  await resume();
  assert.equal(download.mock.callCount(), 1);
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(await app.install(() => true), 'busy');
  app.block('automatic');
  await resume();
  assert.equal(reload.mock.callCount(), 0);
  assert.equal(await app.install(() => false), 'busy');
  await app.install(() => true);
  assert.equal(reload.mock.callCount(), 1);
});

test('failed downloads can be retried and withdrawn updates never restart the app', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let withdrawn = false;
  const { app, check, reload, states } = fixture(t, {
    download: async () => {
      if (!withdrawn) throw new Error('offline');
      return false;
    },
  });
  await app.change('active');
  assert.equal(states.at(-1), 'available');
  assert.equal(await app.install(() => true), 'failed');
  assert.equal(states.at(-1), 'available');
  withdrawn = true;
  await app.install(() => true);
  assert.equal(states.at(-1), 'hidden');
  t.mock.timers.tick(120_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(check.mock.callCount(), 2);
  assert.equal(reload.mock.callCount(), 0);
});

test('an OTA published mid-chat stages once without interrupting the user', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { app, check, states, download, reload } = fixture(t);
  check.mock.mockImplementationOnce(async () => false);
  await app.change('active');
  app.reconnect();
  t.mock.timers.tick(60_000);
  assert.equal(check.mock.callCount(), 1);
  await app.change('inactive');
  t.mock.timers.tick(300_000);
  assert.equal(check.mock.callCount(), 1);
  await app.change('active');
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states, ['available', 'ready']);
  app.reconnect();
  t.mock.timers.tick(600_000);
  assert.equal(check.mock.callCount(), 2);
  assert.equal(download.mock.callCount(), 1);
  assert.equal(reload.mock.callCount(), 0);
});

test('a check that finishes during an inactive prompt waits for focus to stage', async t => {
  const response = Promise.withResolvers();
  const { app, download, reload } = fixture(t, { check: () => response.promise });
  const discovery = app.change('active');
  await app.change('inactive');
  response.resolve(true);
  await discovery;
  assert.equal(download.mock.callCount(), 0);
  await app.change('active');
  assert.equal(download.mock.callCount(), 1);
  assert.equal(reload.mock.callCount(), 0);
});

test('reconnection stages a missed update once and never restarts a foreground chat', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = Promise.withResolvers();
  const check = t.mock.fn(async () => { throw new Error('offline'); });
  const { app, states, download, reload, resume } = fixture(t, { check });
  await app.change('active');
  check.mock.mockImplementation(() => request.promise);
  app.reconnect();
  app.reconnect();
  t.mock.timers.tick(1000);
  assert.equal(check.mock.callCount(), 2);
  app.reconnect();
  t.mock.timers.tick(60000);
  request.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  app.reconnect();
  t.mock.timers.tick(60000);
  assert.equal(check.mock.callCount(), 2);
  assert.equal(download.mock.callCount(), 1);
  assert.equal(states.at(-1), 'ready');
  assert.equal(reload.mock.callCount(), 0);
  await resume();
  assert.equal(reload.mock.callCount(), 1);
});

test('interrupted staging backs off, pauses in background and retries on return', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const download = t.mock.fn(async () => { throw new Error('offline'); });
  const { app, check, states, reload } = fixture(t, { download });
  await app.change('active');
  t.mock.timers.tick(5000);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  assert.equal(download.mock.callCount(), 2);
  await app.change('background');
  app.reconnect();
  t.mock.timers.tick(60000);
  assert.equal(download.mock.callCount(), 2);
  download.mock.mockImplementation(async () => true);
  await app.change('active');
  assert.equal(check.mock.callCount(), 1);
  assert.equal(download.mock.callCount(), 3);
  assert.equal(states.at(-1), 'ready');
  assert.equal(reload.mock.callCount(), 0);
});
