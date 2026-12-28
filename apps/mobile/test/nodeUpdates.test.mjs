import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const requests = [];
let reply;
export const manageNode = async (device, command) => {
  requests.push({ device, command });
  return reply.promise;
};

let cursor;
const state = [];
export const useCallback = fn => fn;
export const useRef = current => state[cursor++] ??= { current };
export function useLayoutEffect(mount, deps) {
  const key = cursor++;
  const last = state[key];
  if (last && deps.every((v, i) => Object.is(v, last.deps[i]))) return;
  last?.cleanup?.();
  state[key] = { deps, cleanup: mount() };
}
export function useState(initial) {
  const key = cursor++;
  if (!(key in state)) state[key] = initial;
  return [state[key], value => { state[key] = typeof value === 'function' ? value(state[key]) : value; }];
}
export const localTime = n => new Date(n).toISOString().slice(11, 16);

async function setup() {
  state.length = requests.length = 0;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (['react', './nodeApi', './localClock'].includes(name)) return { url: import.meta.url, shortCircuit: true };
      return next(name === 'expo-crypto' ? 'node:crypto' : name, context);
    },
  });
  const { useNodeUpdates: mount, updateWindow } = await import('../nodeUpdates.ts');
  hooks.deregister();
  assert.equal(updateWindow(23), '23:00 – 01:00');
  const owner = {};
  function render(connection = 'online', device = owner) {
    cursor = 0;
    return mount(device, connection, () => {});
  }
  const initial = render();
  assert.equal(initial.controls, undefined);
  const stale = initial.revision.current;
  const status = { current: '0.63.0', available: '0.63.1', phase: 'idle', automatic: false, hour: 2 };
  initial.receive(stale, status);
  return { render, initial, stale, status };
}

test('a delegated admin can check but cannot configure or retain access after revocation', async () => {
  const { render, initial, stale, status } = await setup();
  initial.receive(stale, status, 'admin');
  const admin = render().controls;
  assert.equal(admin.canConfigure, false);
  admin.configure(true, 9);
  reply = Promise.withResolvers();
  admin.check();
  assert.deepEqual(requests.map(r => r.command.action), ['check']);
  initial.receive(initial.revision.current, status, 'member');
  assert.equal(render().controls, undefined);
  reply.resolve(status);
  await setImmediate();
  assert.equal(render().controls, undefined);
  admin.check();
  assert.equal(requests.length, 1);
  initial.receive(initial.revision.current, status, 'owner');
  assert.equal(render().controls.canConfigure, true);
});

test('owner update controls ignore stale sync and reconcile an interrupted install on reconnect', async () => {
  const { render, initial, stale, status } = await setup();
  render('offline').controls.install();
  assert.equal(requests.length, 0);
  reply = Promise.withResolvers();
  render().controls.configure(true, 23);
  reply.resolve({ ...status, hour: 23, automatic: true });
  await setImmediate();
  initial.receive(stale, status);
  assert.equal(render().controls.hour, 23);
  assert.equal(render().controls.automatic, true);

  reply = Promise.withResolvers();
  const panel = render().controls;
  panel.install();
  panel.install();
  assert.equal(requests.length, 2);
  const { requestId, version } = requests[1].command;
  assert.equal(version, status.available);
  assert.ok(requestId);
  reply.reject(new Error('connection lost'));
  await setImmediate();
  assert.ok(render().controls.error);
  initial.receive(initial.revision.current, { ...status, available: null, phase: 'rolledBack', requestId });
  assert.equal(render().controls.error, '');
  assert.equal(render().controls.summary, 'Previous version restored');
  assert.equal(render('revoked').controls, undefined);
  initial.receive(initial.revision.current, undefined);
  assert.equal(render().controls, undefined);
});

test('only a confirmed installation can be left running through reconnect and trial', async () => {
  const { render, initial, status } = await setup();
  reply = Promise.withResolvers();
  render().controls.show();
  render().controls.install();
  const starting = render().controls;
  assert.equal(starting.stage, 'requesting');
  assert.ok(starting.working && starting.installing && starting.disabled);
  assert.equal(starting.canBackground, false);
  assert.equal(render('offline').controls.canBackground, false);
  const { version, requestId } = requests[0].command;
  reply.resolve({ ...status, requestId, phase: 'preparing' });
  await setImmediate();
  const running = render().controls;
  assert.ok(running.canBackground && running.working);
  assert.equal(running.stage, 'preparing');
  running.close();
  const offline = render('offline').controls;
  assert.equal(offline.visible, false);
  assert.equal(offline.stage, 'reconnecting');
  assert.equal(offline.step, 1);
  assert.ok(offline.canBackground && offline.working);
  offline.show();
  function sync(patch) {
    initial.receive(initial.revision.current, { ...status, requestId, available: null, ...patch });
    return render().controls;
  }
  const restarting = sync({ phase: 'restarting' });
  assert.equal(restarting.stage, 'restarting');
  assert.equal(restarting.step, 2);
  const verifying = sync({ phase: 'checking', current: version, detail: 'Connected. Checking the new version…' });
  assert.equal(verifying.stage, 'verifying');
  assert.equal(verifying.step, 3);
  assert.ok(verifying.visible && verifying.working && verifying.canBackground);
  const done = sync({ phase: 'updated', current: version });
  assert.equal(done.stage, 'updated');
  assert.equal(done.working, false);
  const checking = sync({ phase: 'checking', current: version });
  assert.equal(checking.stage, 'checking');
  assert.equal(checking.installing, false);
  const failed = sync({ phase: 'failed', current: version });
  assert.equal(failed.checkLabel, 'Check again');
  assert.equal(failed.disabled, false);
});

test('a release hint only nudges the active idle session and never replaces sync or pending work', async () => {
  const { render, initial, status } = await setup();
  reply = Promise.withResolvers();
  const panel = render().controls;
  const late = panel.checkInBackground();
  await panel.checkInBackground();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].command.action, 'check');
  assert.equal(render().controls.working, false);
  const failed = { ...status, phase: 'failed', available: null };
  initial.receive(initial.revision.current, failed);
  assert.equal(render().controls.canCheckForRelease, false);
  reply.resolve(status);
  await late;
  await panel.checkInBackground();
  assert.equal(render().controls.stage, 'failed');
  assert.equal(requests.length, 1);
  initial.receive(initial.revision.current, status);
  reply = Promise.withResolvers();
  const ready = render().controls;
  ready.install();
  await ready.checkInBackground();
  assert.equal(requests.length, 2);
  reply.reject(new Error('connection lost'));
  await setImmediate();
  const interrupted = render().controls;
  await interrupted.checkInBackground();
  assert.ok(render().controls.error);
  assert.equal(requests.length, 2);
  render('online', {});
  await ready.checkInBackground();
  assert.equal(requests.length, 2);
});

test('a check that beats install is not acceptance and leaves the node offer retryable', async () => {
  const { render, initial, status } = await setup();
  reply = Promise.withResolvers();
  render().controls.orderClient(assert.fail);
  reply.resolve({ ...status, phase: 'checking', requestId: 'previous-update' });
  await setImmediate();
  const check = render().controls;
  assert.equal(check.ordering, false);
  assert.equal(check.canBackground, false);
  assert.ok(check.error);
  initial.receive(initial.revision.current, status);
  const again = render().controls;
  assert.equal(again.disabled, false);
  assert.equal(again.available, status.available);
});

test('one press waits through a lost response and trial, then updates the client once', async t => {
  const { render, initial, status } = await setup();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let installs = 0;
  reply = Promise.withResolvers();
  const panel = render().controls;
  panel.orderClient(() => installs++);
  panel.orderClient(assert.fail);
  assert.equal(requests.length, 1);
  const { requestId, version } = requests[0].command;
  reply.reject(new Error('connection lost'));
  await setImmediate();
  const committed = { ...status, requestId, current: version, available: null, phase: 'updated' };
  function sync(patch, connection) {
    initial.receive(initial.revision.current, { ...committed, ...patch });
    render(connection);
    t.mock.timers.tick(100);
    return render(connection).controls;
  }
  assert.ok(sync({ phase: 'restarting' }, 'offline').ordering);
  assert.ok(sync({ phase: 'checking' }).ordering);
  assert.ok(sync({ requestId: 'another-install' }).ordering);
  assert.ok(sync({ current: status.current }).ordering);
  assert.ok(sync({}, 'offline').ordering);
  assert.equal(installs, 0);
  assert.equal(sync({}).ordering, false);
  sync({});
  assert.equal(installs, 1);
});

test('rollback, offline and timeout leave a client-only action, never a delayed restart', async t => {
  const { render, initial, status } = await setup();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  render('offline').controls.orderClient(assert.fail);
  assert.ok(render('offline').controls.orderError);
  assert.equal(requests.length, 0);
  for (const failure of ['rolledBack', 'timeout']) {
    reply = Promise.withResolvers();
    initial.receive(initial.revision.current, status);
    render().controls.orderClient(assert.fail);
    const { requestId, version } = requests.at(-1).command;
    reply.resolve({ ...status, requestId, phase: 'preparing' });
    await setImmediate();
    assert.ok(render().controls.ordering);
    if (failure === 'rolledBack') {
      initial.receive(initial.revision.current, { ...status, requestId, phase: failure, available: null });
      render();
      t.mock.timers.tick(1);
    } else t.mock.timers.tick(5 * 60_000);
    assert.ok(render().controls.orderError);
    assert.equal(render().controls.ordering, false);
    initial.receive(initial.revision.current, { ...status, requestId, phase: 'updated', current: version, available: null });
    render();
    t.mock.timers.tick(1);
  }
});

test('a session change cancels the handoff and ignores late install responses', async t => {
  const { render, status } = await setup();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  reply = Promise.withResolvers();
  render().controls.orderClient(assert.fail);
  const { requestId, version } = requests[0].command;
  const other = {};
  const next = render('online', other);
  assert.equal(next.controls, undefined);
  next.receive(next.revision.current, status);
  reply.resolve({ ...status, requestId, current: version, available: null, phase: 'updated' });
  await setImmediate();
  const panel = render('online', other).controls;
  assert.equal(panel.disabled, false);
  assert.equal(panel.current, status.current);
  assert.equal(panel.ordering, false);
  t.mock.timers.tick(1);
});
