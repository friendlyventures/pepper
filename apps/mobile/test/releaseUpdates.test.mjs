import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { binaryUpdate, internalInstallation, testFlightHeader, testFlightHistoryHeader } from '../releases.ts';

let reconnect, change, unmount, releases;
export const Platform = { OS: 'android' };
export const AppState = {
  currentState: 'active',
  addEventListener(_, listener) {
    change = state => { AppState.currentState = state; listener(state); };
    return { remove() {} };
  },
};
export const subscribeReconnect = listener => { reconnect = listener; return () => {}; };
export const useEffect = mount => { unmount = mount(); };
export const useRef = current => ({ current });
export const useCallback = fn => fn;
export const useMemo = fn => fn();
export const useState = initial => [typeof initial === 'function' ? initial() : initial, value => { releases = value; }];

async function setup(t, platform, state = 'active') {
  Platform.OS = platform;
  AppState.currentState = state;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (['react', 'react-native', './subscribeReconnect'].includes(name)) return { url: import.meta.url, shortCircuit: true };
      return next(name.startsWith('./') ? name + '.ts' : name, context);
    },
  });
  const { useReleaseUpdates } = await import('../useReleaseUpdates.ts?' + platform);
  hooks.deregister();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  t.after(() => unmount());
  return useReleaseUpdates;
}

test('TestFlight checks on first active and after background without stale results', async t => {
  const useReleaseUpdates = await setup(t, 'ios', null);
  const stale = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ios: 146 }));
  useReleaseUpdates(null, undefined, '146');
  assert.equal(fetch.mock.callCount(), 0);
  change('active');
  await setImmediate();
  assert.equal(releases.ios, 146);
  change('inactive');
  t.mock.timers.tick(60 * 60_000);
  assert.equal(fetch.mock.callCount(), 1);

  fetch.mock.mockImplementationOnce(() => stale.promise);
  change('background');
  change('active');
  assert.equal(fetch.mock.callCount(), 2);
  change('background');
  fetch.mock.mockImplementation(async () => Response.json({ ios: 149 }));
  change('inactive');
  change('active');
  await setImmediate();
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal(fetch.mock.calls[2].arguments[1].headers['Cache-Control'], 'no-cache');
  assert.equal(releases.ios, 149);
  stale.resolve(Response.json({ ios: 146 }));
  await setImmediate();
  assert.equal(releases.ios, 149);
});

test('overnight TestFlight return separates internal installs from later public installs of the same build', async t => {
  const useReleaseUpdates = await setup(t, 'ios');
  const now = Date.now();
  const review = '4:' + (now - 60_000) + ':' + now;
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  useReleaseUpdates(null, undefined, '4', async (index, window) => internalInstallation(index, '4', now - 1, window));
  await setImmediate();
  change('background');
  t.mock.timers.tick(8 * 60 * 60_000);
  fetch.mock.mockImplementation(async () => Response.json({ iosInternal: [7] }, { headers: { [testFlightHeader]: review } }));
  change('active');
  await setImmediate();
  assert.equal(releases.internal, true);
  assert.equal(binaryUpdate(releases, 'ios', '4', releases.internal, releases.review).latest, 7);
  assert.equal(internalInstallation(releases, '4', now + 1, review), false);
  assert.equal(internalInstallation(releases, '4', now - 1, 'invalid'), false);
  assert.equal(binaryUpdate(releases, 'ios', '4'), undefined);
  const approved = { ios: 4, iosInternal: [7] };
  assert.equal(binaryUpdate(approved, 'ios', '4'), undefined);
  assert.equal(binaryUpdate(approved, 'ios', '4', true).latest, 7);
  assert.equal(binaryUpdate(approved, 'ios', '3').latest, 4);
  assert.equal(binaryUpdate(approved, 'ios', '7'), undefined);
});

test('a prior TestFlight window proves an install even after a newer review replaces it', async t => {
  const useReleaseUpdates = await setup(t, 'ios');
  const now = Date.now();
  const old = '4:' + (now - 120_000) + ':' + (now - 60_000);
  const review = '9:' + (now - 30_000) + ':' + now;
  const history = old + ', ' + review;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ios: 4, iosInternal: [7, 8] },
    { headers: { [testFlightHeader]: review, [testFlightHistoryHeader]: history } }));
  useReleaseUpdates(null, undefined, '4', async (index, window, past) =>
    internalInstallation(index, '4', now - 90_000, window, past));
  await setImmediate();
  assert.equal(releases.internal, true);
  assert.equal(binaryUpdate(releases, 'ios', '4', releases.internal, releases.review).latest, 9);
  assert.equal(binaryUpdate(releases, 'ios', '4', releases.internal).latest, 8);
  assert.equal(internalInstallation(releases, '4', now - 20_000, review, history), false);
  assert.equal(internalInstallation(releases, '4', now - 90_000, review, '4:invalid'), false);
  assert.equal(internalInstallation(releases, '4', now - 90_000, review, Array(17).fill(old).join(',')), false);
});

test('TestFlight proof follows a local upgrade across restarts but never another installation', async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      return next(name === './releases' ? './releases.ts' : name, context);
    },
  });
  const { testFlightTester } = await import('../testFlight.ts');
  hooks.deregister();
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const data = new Map();
  const local = {
    getItem: async key => data.get(key) ?? null,
    setItem: async (key, value) => { data.set(key, value); },
  };
  const first = now - 10_000;
  const launch = (version, installed = first) => testFlightTester(version, async () => new Date(installed), local);
  const shared = { ios: 9, iosInternal: [7, 8, 10] };
  const history = '9:' + (now - 60_000) + ':' + (now + 1000);
  // An old installation observes a new, shared beta while offline.
  launch('9', now - 120_000);
  await setImmediate();
  t.mock.timers.tick(30_000);
  assert.equal(await launch('9', now - 120_000)(shared, null, history), true);
  assert.equal(await launch('11', now - 120_000)({ ios: 11 }), true);
  assert.equal(await launch('11', now + 5000)({ ios: 11 }), false);
  // A public upgrade after the window can't inherit an older build's install date.
  assert.equal(await launch('3')({ ios: 3 }), false);
  assert.equal(await launch('9')(shared, null, history), false);
  assert.equal(await launch('9')(shared, null, history), false);
  assert.equal(await launch('8')(shared), true);
  assert.equal(data.get('pepper-testflight-install'), String(first));
  assert.equal(await launch('9')(shared), true);
});

test('Play checks on launch and return, retries after offline failures and coalesces reconnects', async t => {
  const useReleaseUpdates = await setup(t, 'android');
  const response = Promise.withResolvers();
  const load = t.mock.fn(async () => { throw new Error('offline'); });
  useReleaseUpdates(null, load, '89');
  await setImmediate();
  load.mock.mockImplementation(async () => undefined); // Non-OK HTTP response
  change('background');
  change('active');
  await setImmediate();
  assert.equal(load.mock.callCount(), 2);
  load.mock.mockImplementation(() => response.promise);
  reconnect();
  reconnect();
  t.mock.timers.tick(1000);
  change('inactive');
  change('active');
  assert.equal(load.mock.callCount(), 3);
  response.resolve({ android: 90 });
  await setImmediate();
  assert.equal(releases.android, 90);
  reconnect();
  t.mock.timers.tick(60000);
  assert.equal(load.mock.callCount(), 3);
  load.mock.mockImplementation(async () => ({ android: 91 }));
  change('background');
  change('active');
  await setImmediate();
  assert.equal(releases.android, 91);
});

for (const os of ['macos', 'windows', 'ios', 'android']) {
  test(os + ' discovers new releases during use, never while hidden', async t => {
    const useReleaseUpdates = await setup(t, os);
    const load = t.mock.fn(async () => ({ node: '0.62.0' }));
    useReleaseUpdates('0.62.0', load);
    await setImmediate();
    load.mock.mockImplementation(async () => ({ node: '0.63.0', android: 90, ios: 149 }));
    t.mock.timers.tick(60_000);
    change(os === 'macos' || os === 'windows' ? 'background' : 'inactive');
    change('active');
    if (os === 'ios' || os === 'android') {
      assert.equal(load.mock.callCount(), 1);
      t.mock.timers.tick(60_000);
    }
    await setImmediate();
    assert.equal(load.mock.callCount(), 2);
    assert.equal(releases.node, '0.63.0');
    t.mock.timers.tick(120_000);
    await setImmediate();
    assert.equal(load.mock.callCount(), 3);
    change('background');
    t.mock.timers.tick(30 * 60_000);
    assert.equal(load.mock.callCount(), 3);
    change('active');
    await setImmediate();
    assert.equal(load.mock.callCount(), 4);
  });
}
