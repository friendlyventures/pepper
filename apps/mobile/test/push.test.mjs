import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { registerHooks } from 'node:module';
import { before, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { readInbox, sameAvatars, selectAvatars } from '../pushInbox.ts';

// Exercise the push hooks with in-memory credentials and no real
// device, node or push provider. Each test mounts once with a completed sync.
const hash = value => createHash('sha256').update(value).digest('hex');
const device = { token: 'session', account: { id: 'me' } };
const key = 'pepper.push.android';
const route = hash('android:fid');
const stored = new Map();
const calls = [];
const gateway = [];
const native = [];
const badgeWrites = [];
const prompts = [];
const scope = 'a'.repeat(32);
const inbox = { scope, revision: 8, active: ['b'.repeat(32)] };
const book = { account: device.account, contacts: [{ id: hash('peer'), name: 'Alex', photo: 'jpeg' }], messages: [] };
let probe, receive, tap, reply, usePush, useMacPush, useIosPush, revokePush, revokeIos, revokeMac, expired, granted, offline, launchTag, installedKey;
export const useRef = current => ({ current }), useEffectEvent = callback => callback, useCallback = callback => callback;
let onState, readMessages, arrived, chooseNotifications;
export const useState = initial => [typeof initial === 'function' ? initial() : initial, value => onState?.(value)];
export const useEffect = mount => mount();
export const Platform = { OS: 'android' }, Alert = { alert() {} }, Linking = {};
export const ActionSheetIOS = { showActionSheetWithOptions() {} };
export const router = { canDismiss: () => false, navigate: () => {} };
export const AppState = { currentState: 'active', addEventListener() {} };
export const getItem = name => stored.get(name);
export const setItem = (name, value) => stored.set(name, value);
export const deleteItemAsync = async name => stored.delete(name);
export const CryptoDigestAlgorithm = { SHA256: 'sha256' };
export const digestStringAsync = async (_, text) => hash(text);
export const getRandomBytesAsync = async size => randomBytes(size);
export const configured = true;
export const supportsInbox = true;
export const reconcileInbox = async json => native.push({ inbox: JSON.parse(json) });
export const setAvatars = async json => native.push({ avatars: JSON.parse(json) });
export const permissions = async request => {
  if (request) prompts.push(true);
  return { granted, badge: granted };
};
export const register = async () => 'fid';
export const onChallenge = listener => { receive = listener; return { remove() {} }; };
export const onRotation = () => {}, onOpen = listener => {
  tap = listener;
  if (launchTag) listener(launchTag);
};
export const onReply = listener => { reply = listener; return { remove() {} }; };
export const onMessages = listener => { arrived = listener; return { remove() {} }; };
export const pendingMessages = async scope => readMessages?.(scope) ?? [];
export const restoreForReply = assert.fail, snapshot = assert.fail, sendNotificationReply = assert.fail;
export const setKey = async key => { installedKey = key; }, setBadge = async count => badgeWrites.push(count), unregister = async () => {};
export class NodeError extends Error {
  constructor(status) { super(); this.status = status; }
}
export const setPushBadge = async (_, badge, upgrade) => { calls.push('badge'); return probe(badge, upgrade); };
export const disablePush = async () => calls.push('disable');
let botAlert;
export const resolveBotAlert = async () => ({ target: botAlert });
export const pushTicket = async () => ({ signature: hash('signed'), expires: Date.now() + 60_000 });
export const subscribePush = async (_, id, trigger, previewKey, badge, upgrade) => {
  calls.push({ id, trigger, previewKey, badge });
  if (offline) throw new Error('offline');
  return { ok: true, inbox: upgrade ? inbox : undefined };
};

let system, ringHarness, phone;
let microphone = false, failEnrollment = false;
export const requireOptionalNativeModule = name => name === 'ExpoCamera'
  ? { async getMicrophonePermissionsAsync() { return { granted: microphone }; } } : system;
export const registerRing = async (_, command) => {
  calls.push('ring-' + command.action);
  return { version: 1, expiresAt: command.expires ?? 0 };
};
const mocks = ['expo', 'expo-crypto', 'expo-router', 'expo-secure-store', 'react', 'react-native', './pushProvider', './nodeApi',
  './mailbox', './notificationReply'];
before(async () => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (mocks.includes(name)) return { url: import.meta.url, shortCircuit: true };
      if (name === './ringEnrollment' || name === './settingsDetails' || name === './showAlert' || name === './pushInbox' || name === './updateLifecycle') return next(name + '.ts', context);
      return next(name, context);
    },
  });
  try {
    ({ chooseNotifications } = await import('../notificationChoice.ts'));
    ({ usePush, revokePush } = await import('../push.native.ts'));
    phone = system = {
      incomingCallsSupported: true, addListener() {}, ringPresent: assert.fail, ringAction: assert.fail,
      async ringPermission() { calls.push('permission'); return true; },
      async ringConfigure(raw) { this.config = JSON.parse(raw); return true; },
      async ringStatus() { return JSON.stringify(this.config); },
      async ringClear() { this.config = undefined; },
    };
    ({ usePush: ringHarness } = await import('../push.native.ts?ring'));
    system = undefined;
    Platform.OS = 'ios';
    ({ usePush: useIosPush, revokePush: revokeIos } = await import('../push.native.ts?ios'));
    Platform.OS = 'macos';
    ({ usePush: useMacPush, revokePush: revokeMac } = await import('../push.native.ts?macos'));
  } finally {
    Platform.OS = 'android';
    hooks.deregister();
  }
});
const launch = (mount = usePush, snapshot) => mount(device, () => {}, true, 2, snapshot);
function save(previews, scope) {
  setItem(key, JSON.stringify({ route, pairing: hash(device.token), management: hash('owner'),
    trigger: hash('trigger'), previews, scope, badge: true, renewed: Date.now() }));
}

beforeEach(t => {
  calls.length = 0;
  gateway.length = 0;
  native.length = 0;
  badgeWrites.length = prompts.length = 0;
  stored.clear();
  installedKey = undefined;
  launchTag = undefined;
  microphone = failEnrollment = false;
  expired = false;
  offline = false;
  granted = true;
  save(true);
  probe = () => { throw new NodeError(400); };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    gateway.push(JSON.parse(options.body));
    const action = new URL(url).pathname.split('/').at(-1);
    calls.push(action);
    if (action === 'call-enroll' && failEnrollment) throw new Error('offline');
    if (action === 'call-enroll') return Response.json({
      callRoute: hash('call'), trigger: hash('call-trigger'), expires: Date.now() + 20 * 86400_000,
    });
    if (action === 'challenge-android') { receive(hash('challenge')); return Response.json({ route }); }
    if (action === 'challenge') { receive(hash('challenge')); return Response.json({ route: hash('ios:fid') }); }
    if (action === 'confirm') return Response.json({ management: hash('new owner'), trigger: hash('new trigger') });
    return new Response(null, { status: expired ? 410 : 204 });
  });
});

const mountCalls = (who = device) => ringHarness({ ...who, url: 'iroh://' + hash('home') }, () => {}, true,
  undefined, undefined, undefined, undefined, undefined, undefined, true);
const ringKey = 'pepper.ring.v1.android';

test('no background enrollment with permission alone, a different pairing, or an explicit opt-out', async () => {
  stored.clear();
  microphone = true;
  const first = mountCalls();
  await setImmediate();
  assert.equal(first.incomingCalls.wanted, true);
  assert.ok(!calls.includes('permission'));
  save(true);
  mountCalls({ token: 'other', account: { id: 'other' } });
  await setImmediate();
  assert.ok(!calls.includes('permission'));
  save(true);
  first.incomingCalls.change(false);
  mountCalls();
  await setImmediate();
  assert.ok(!calls.includes('permission'));
});

test('default ringing enrolls an existing pairing with OS grants once, even before a first call', async () => {
  assert.equal(mountCalls().incomingCalls.wanted, true);
  await setImmediate();
  assert.ok(!calls.includes('permission'));
  microphone = true;
  mountCalls();
  await setImmediate();
  assert.equal(mountCalls().incomingCalls.enabled, true);
  await setImmediate();
  assert.equal(calls.filter(x => x === 'call-enroll').length, 1);
  assert.deepEqual(prompts, []);
});

test('offline logout tombstones cannot transfer a call preference to the next account', async () => {
  const old = { token: 'offline-session', account: { id: 'prior' } };
  const next = { token: 'new-session', account: { id: 'other' } };
  const pairing = hash(old.token);
  setItem(key, JSON.stringify({ ...JSON.parse(getItem(key)), pairing, disabling: true }));
  setItem(ringKey, JSON.stringify({ pairing, route }));
  assert.equal(mountCalls(next).incomingCalls.wanted, true);
  await setImmediate();
  assert.equal(getItem('pepper.ring.choice.other'), undefined);
  assert.ok(!calls.includes('permission'));

  // The same pending legacy removal still belongs to its original pairing.
  mountCalls(old);
  await setImmediate();
  assert.equal(getItem('pepper.ring.choice.prior'), 'off');
});

test('legacy removal, an explicit off and a failed automatic install survive remounts', async () => {
  microphone = true;
  setItem(ringKey, '');
  assert.equal(mountCalls().incomingCalls.wanted, false);
  await setImmediate();
  assert.equal(mountCalls().incomingCalls.wanted, false);
  assert.ok(!calls.includes('permission'));
  stored.clear();
  save(true);
  mountCalls().incomingCalls.change(false);
  await setImmediate();
  assert.equal(mountCalls().incomingCalls.wanted, false);
  assert.equal(mountCalls({ token: 'other', account: { id: 'other' } }).incomingCalls.wanted, true);
  await setImmediate();
  assert.ok(!calls.includes('permission'));
  stored.clear();
  save(true);
  failEnrollment = true;
  mountCalls();
  await setImmediate();
  failEnrollment = false;
  const next = mountCalls().incomingCalls;
  assert.equal(next.enabled, false);
  await setImmediate();
  assert.equal(calls.filter(x => x === 'call-enroll').length, 1);
  next.change(true);
  await setImmediate();
  assert.ok(mountCalls().incomingCalls.enabled);
});

test('Android restores a missing native grant only for its authenticated pairing without prompting', async () => {
  microphone = true;
  mountCalls();
  await setImmediate();
  const saved = phone.config;
  assert.ok(saved?.credential);
  phone.config = { active: false, available: true };
  mountCalls();
  await setImmediate();
  assert.deepEqual(phone.config, saved);
  assert.equal(calls.filter(x => x === 'call-enroll').length, 1);
  assert.equal(calls.filter(x => x === 'permission').length, 1);
  assert.deepEqual(prompts, []);
});

test('a prior On choice can recover after a lost route, but never loops on a failed repair', async () => {
  microphone = true;
  setItem('pepper.ring.choice.me', 'on');
  setItem(ringKey, 'null');
  failEnrollment = true;
  mountCalls();
  await setImmediate();
  assert.equal(calls.filter(x => x === 'call-enroll').length, 1);
  mountCalls();
  await setImmediate();
  assert.equal(calls.filter(x => x === 'call-enroll').length, 1);
  failEnrollment = false;
  mountCalls().incomingCalls.change(true);
  await setImmediate();
  assert.ok(mountCalls().incomingCalls.enabled);
});

test('caller directory is bound to the current preview-enabled account, excludes groups, and clears on downgrade', async t => {
  microphone = true;
  save(true, scope);
  setItem('pepper.preview.me', 'preview');
  const paired = { ...device, url: 'iroh://' + hash('home') };
  const contacts = [...book.contacts, { id: hash('old'), name: 'Old', deleted: true },
    { id: hash('group'), name: 'Group', group: { members: [] } }, { id: hash('bot'), bot: {}, name: 'Bot' }];
  const sent = [];
  phone.ringDirectory = async (pairing, json) => { sent.push([pairing, JSON.parse(json)]); return true; };
  t.after(() => { delete phone.ringDirectory; });
  const open = account => ringHarness(paired, () => {}, true, undefined, {device: paired, inbox},
    { ...book, contacts, account }, undefined, undefined, undefined, true);
  open(device.account);
  await setImmediate();
  open({ id: 'other' });
  await setImmediate();
  const before = sent.length;
  const valid = open(device.account);
  await setImmediate();
  assert.ok(sent.length > before);
  assert.deepEqual(sent.at(-1), [hash(device.token), [{ peer: hash('peer'), name: 'Alex', scope }]]);
  valid.change('generic');
  await setImmediate();
  assert.deepEqual(sent.at(-1), [hash(device.token), []]);
});

test('initial message setup includes selected ringing only after the explicit choice', async t => {
  stored.clear();
  let choose;
  t.after(() => { Platform.OS = 'android'; });
  t.mock.method(ActionSheetIOS, 'showActionSheetWithOptions', ({ message }, select) => {
    assert.doesNotMatch(message, /IP address/);
    assert.match(message, /Receive voice calls/);
    choose = select;
  });
  const first = mountCalls();
  assert.equal(first.incomingCalls.wanted, true);
  assert.equal(first.incomingCalls.ready, false);
  assert.ok(!calls.includes('permission'));
  Platform.OS = 'ios';
  chooseNotifications(first);
  Platform.OS = 'android';
  assert.ok(!calls.includes('permission'));
  choose(1);
  await setImmediate();
  assert.equal(mountCalls().incomingCalls.enabled, true);
  assert.equal(calls.filter(x => x === 'permission').length, 1);
  assert.ok(calls.indexOf('confirm') < calls.indexOf('permission'));
});

test('only a fresh missing registration retires the native call grant, leaving messages intact', async () => {
  const paired = { ...device, url: 'iroh://' + hash('home') };
  const mount = () => ringHarness(paired, () => {}, true, undefined, undefined, undefined, undefined, undefined, undefined, true);
  const first = mount();
  await setImmediate();
  assert.equal(first.incomingCalls.enabled, false);
  assert.ok(!calls.includes('permission'));
  first.incomingCalls.change(true);
  await setImmediate();
  const saved = JSON.parse(getItem('pepper.ring.v1.android'));
  assert.equal(saved.pairing, hash(device.token));
  const next = mount();
  await setImmediate();
  assert.equal(next.incomingCalls.enabled, true);
  next.missingRing(saved.installedAt - 1);
  await setImmediate();
  assert.equal(calls.includes('ring-disable'), false);
  next.missingRing(saved.installedAt + 1);
  await setImmediate();
  assert.equal(JSON.parse(getItem('pepper.ring.v1.android')), null);
  assert.equal(calls.filter(action => action === 'call-unbind').length, 1);
  assert.equal(calls.includes('revoke'), false);
  assert.equal(JSON.parse(getItem(key)).route, route);
});

test('first-run notification choices require consent and keep generic alerts free of preview keys', async t => {
  let select;
  t.after(() => { Platform.OS = 'android'; });
  t.mock.method(ActionSheetIOS, 'showActionSheetWithOptions', ({ options }, choose) => {
    select = text => choose(options.indexOf(text));
  });
  t.mock.method(Alert, 'alert', (_, __, buttons) => {
    select = text => buttons.find(button => button.text === text).onPress?.();
  });
  for (const [os, mount] of [['ios', useIosPush], ['android', usePush]]) {
    Platform.OS = os;
    stored.clear();
    calls.length = prompts.length = 0;
    const control = mount(device, () => {}, true, 2);
    assert.equal(control.offer, true);
    chooseNotifications(control);
    select('Cancel');
    await setImmediate();
    assert.deepEqual(prompts, []);
    assert.deepEqual(calls, []);
    chooseNotifications(control);
    select('No previews');
    await setImmediate();
    assert.equal(prompts.length, 1);
    assert.ok(calls.at(-1).id);
    assert.equal(calls.at(-1).previewKey, undefined);
    assert.equal(stored.get('pepper.preview.me'), 'generic');
  }
});

test('a new sign-in restores the same account’s notification mode without prompting or copying credentials', async () => {
  for (const [mount, logout] of [[usePush, revokePush], [useIosPush, revokeIos], [useMacPush, revokeMac]]) {
    for (const mode of ['generic', 'preview']) {
      stored.clear();
      mount(device, () => {}, true, 2).change(mode);
      await setImmediate();
      const original = calls.at(-1);
      assert.ok(original.id);
      await logout();
      await setImmediate();
      calls.length = prompts.length = 0;
      const other = { token: 'different', account: { id: 'other' } };
      mount(other, () => {}, true, 2);
      await setImmediate();
      assert.deepEqual(calls, []);
      const next = { ...device, token: 'fresh pairing' };
      mount(next, () => {}, true, 2, { device: next });
      await setImmediate();
      assert.deepEqual(prompts, []);
      const saved = calls.at(-1);
      assert.equal(saved?.id, original.id);
      assert.equal(!!saved.previewKey, mode === 'preview');
      if (mode === 'preview') assert.notEqual(saved.previewKey, original.previewKey);
      mount(next, () => {}, true, 2).change('off');
      await setImmediate();
      calls.length = 0;
      mount(device, () => {}, true, 2);
      await setImmediate();
      assert.deepEqual(calls, []);
    }
  }
});

test('an old decision alone never authorizes a route, but a matching old subscription preserves consent', async () => {
  setItem('pepper.preview.me', '1');
  launch();
  await setImmediate();
  await revokePush();
  await setImmediate();
  calls.length = 0;
  const other = { token: 'new', account: { id: 'other' } };
  setItem('pepper.preview.other', '1');
  assert.equal(usePush(other, () => {}, true).offer, true);
  await setImmediate();
  assert.deepEqual(calls, []);
  usePush({ ...device, token: 'signed in again' }, () => {}, true);
  await setImmediate();
  assert.ok(calls.at(-1)?.previewKey);
});

test('a stale pairing cannot give another account permission and a blocked OS never receives an automatic prompt', async () => {
  const other = { account: { id: 'someone else' }, token: 'other pairing' };
  usePush(other, () => {}, true);
  await setImmediate();
  assert.deepEqual(calls, ['revoke']);
  assert.equal(getItem(key), undefined);
  assert.equal(usePush(other, () => {}, true).offer, true);
  await setImmediate();
  stored.clear();
  setItem('pepper.preview.me', 'generic');
  granted = false;
  launch();
  await setImmediate();
  assert.deepEqual(prompts, []);
  assert.deepEqual(calls, ['revoke']);
  granted = true;
  launch();
  await setImmediate();
  assert.equal(calls.at(-1).id, route);
  assert.equal(calls.at(-1).previewKey, undefined);
});

test('a failed restore backs off, retries while active and stops retrying when the account opts out', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  stored.clear();
  setItem('pepper.preview.me', 'preview');
  const reconnect = { ...device, token: 'another pairing' };
  offline = true;
  launch();
  await setImmediate();
  assert.equal(getItem(key), undefined);
  const challenges = () => calls.filter(c => c === 'challenge-android').length;
  t.mock.timers.tick(119_999);
  assert.equal(challenges(), 1);
  offline = false;
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(challenges(), 2);
  assert.equal(JSON.parse(getItem(key)).previews, true);
  offline = true;
  const next = usePush(reconnect, () => {}, true);
  await setImmediate();
  assert.equal(challenges(), 3);
  next.change('off');
  await setImmediate();
  offline = false;
  t.mock.timers.tick(120_000);
  await setImmediate();
  assert.equal(challenges(), 3);
  assert.equal(getItem(key), undefined);
});

test('Apple previews appear before sync and stale reads cannot cross a newer push or pairing', async t => {
  AppState.currentState = 'inactive';
  t.after(() => { AppState.currentState = 'active'; onState = readMessages = undefined; });
  save(true, scope);
  const hint = { tag: inbox.active[0], scope, senderId: hash('peer'), id: '40646e25-112a-42dc-b862-6d08c259701c',
    body: 'Hi', entry: 4, createdAt: Date.now(), expiresAt: Date.now() + 10_000 };
  for (const [platform, mount] of [['ios', useIosPush], ['macos', useMacPush]]) {
    const apple = 'pepper.push.' + platform;
    setItem(apple, getItem(key));
    const published = [];
    onState = state => { if (state?.rows) published.push(state.rows.map(item => item.body)); };
    const read = () => [hint, hint, { ...hint, reaction: true, id: hint.id.replace('4', '5') },
      { ...hint, scope: 'c'.repeat(32), id: hint.id.replace('4', '6') },
      { ...hint, expiresAt: Date.now(), id: hint.id.replace('4', '7') }];
    readMessages = read;
    const wake = t.mock.fn();
    mount(device, () => {}, false, undefined, undefined, book, undefined, undefined, wake);
    await setImmediate();
    assert.deepEqual(published, [['Hi']]);
    let finish;
    readMessages = () => new Promise(resolve => { finish = resolve; });
    arrived();
    await setImmediate();
    readMessages = () => [{ ...hint, body: 'New' }];
    arrived();
    await setImmediate();
    finish(read());
    await setImmediate();
    assert.deepEqual(published, [['Hi'], ['New']]);
    assert.equal(wake.mock.callCount(), 2);
    readMessages = () => new Promise(resolve => { finish = resolve; });
    arrived();
    await setImmediate();
    setItem(apple, JSON.stringify({ ...JSON.parse(getItem(key)), pairing: hash('someone else') }));
    finish(read());
    await setImmediate();
    assert.equal(published.length, 2);
  }
});

test('a Mac sync clears the Dock badge after losing focus, without requesting permissions', async t => {
  t.after(() => { AppState.currentState = 'active'; });
  const macKey = 'pepper.push.macos';
  setItem(macKey, JSON.stringify({ ...JSON.parse(getItem(key)), route: hash('ios:fid') }));
  useMacPush(device, () => {}, true, 1);
  await setImmediate();
  const legacy = JSON.parse(getItem(macKey));
  delete legacy.badge;
  setItem(macKey, JSON.stringify(legacy));
  AppState.currentState = 'background';
  useMacPush(device, () => {}, true, 0);
  await setImmediate();
  assert.deepEqual(badgeWrites, [1, 0]);
  assert.deepEqual(prompts, []);
  assert.deepEqual(calls, []);
});

test('an inactive Mac restores a missing node route only with live credentials and existing consent', async t => {
  t.after(() => { AppState.currentState = 'active'; });
  const macKey = 'pepper.push.macos';
  const appleRoute = hash('ios:fid');
  const subscription = { ...JSON.parse(getItem(key)), route: appleRoute, scope };
  setItem(macKey, JSON.stringify(subscription));
  setItem('pepper.preview.me', 'preview');
  AppState.currentState = 'inactive';
  const background = async snapshot => {
    calls.length = 0;
    launch(useMacPush, { device, inbox: snapshot });
    await setImmediate();
    assert.deepEqual(prompts, []);
    return calls;
  };
  assert.deepEqual(await background(inbox), []);
  await background();
  assert.deepEqual(calls.slice(0, 2), ['badge', 'renew']);
  assert.equal(calls[2].id, appleRoute);
  assert.equal(calls[2].trigger, subscription.trigger);
  assert.match(calls[2].previewKey, /^[a-f0-9]{64}$/);
  expired = true;
  assert.deepEqual(await background(), ['badge', 'renew']);
  setItem(macKey, JSON.stringify({ ...subscription, route: hash('ios:old') }));
  assert.deepEqual(await background(), ['badge']);
  setItem(macKey, JSON.stringify(subscription));
  granted = false;
  assert.deepEqual(await background(), []);
  granted = true;
  setItem('pepper.preview.me', 'off');
  assert.deepEqual(await background(), []);
});

test('a missing device route is restored with the original trigger and fresh preview key', async () => {
  launch();
  await setImmediate();
  assert.match(calls[2].previewKey, /^[a-f0-9]{64}$/);
  assert.deepEqual(calls, ['badge', 'renew', { id: route, trigger: hash('trigger'), previewKey: calls[2].previewKey, badge: true }]);
});

test('an expired route requires a device challenge and preserves generic mode', async () => {
  expired = true;
  save(false);
  launch();
  await setImmediate();
  assert.deepEqual(calls, ['badge', 'renew', 'challenge-android', 'confirm',
    { id: route, trigger: hash('new trigger'), previewKey: undefined, badge: true }]);
});

test('failed re-enrollment after a missing route retries after cooldown even with no credentials left', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  save(false, scope);
  expired = offline = true;
  launch(usePush, { device });
  await setImmediate();
  assert.equal(getItem(key), undefined);
  assert.equal(getItem('pepper.preview.me'), 'generic');
  expired = offline = false;
  t.mock.timers.tick(119_999);
  await setImmediate();
  assert.equal(calls.filter(c => c === 'challenge-android').length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(calls.filter(c => c === 'challenge-android').length, 2);
  assert.equal(JSON.parse(getItem(key)).previews, false);
  assert.deepEqual(prompts, []);
});

test('a lost subscription reply during repair leaves the device able to open previews when the node confirms the route', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  save(true, scope);
  installedKey = hash('previous key');
  offline = true;
  launch(usePush, { device });
  await setImmediate();
  const sent = calls[2].previewKey;
  // The authenticated node accepted the key, but the reply never arrived.
  offline = false;
  probe = () => ({ ok: true, inbox });
  t.mock.timers.tick(120_000);
  await setImmediate();
  assert.deepEqual(calls.filter(c => typeof c === 'string'), ['badge', 'renew', 'badge']);
  assert.equal(calls.filter(c => c.previewKey).length, 1);
  assert.ok(installedKey && installedKey === sent);
  assert.deepEqual(native.find(item => item.inbox), { inbox });
});

test('authentication errors never authorize repair or background retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  probe = () => { throw new NodeError(401); };
  launch();
  await setImmediate();
  t.mock.timers.tick(900_000);
  await setImmediate();
  assert.deepEqual(calls, ['badge']);
});

test('a missing node route skipped during a cold launch is checked on activation without a remount', async t => {
  const foreground = t.mock.method(AppState, 'addEventListener');
  t.after(() => { AppState.currentState = 'active'; });
  for (const [platform, mount] of [['ios', useIosPush], ['android', usePush]]) {
    calls.length = 0;
    foreground.mock.resetCalls();
    save(false, scope);
    const id = platform === 'android' ? route : hash('ios:fid');
    setItem('pepper.push.' + platform, JSON.stringify({ ...JSON.parse(getItem(key)), route: id }));
    setItem('pepper.preview.me', 'generic');
    AppState.currentState = 'inactive';
    launch(mount, { device });
    await setImmediate();
    assert.deepEqual(calls, []);
    AppState.currentState = 'active';
    for (const { arguments: [, resume] } of foreground.mock.calls) resume('active');
    await setImmediate();
    assert.deepEqual(calls, ['badge', 'renew', { id, trigger: hash('trigger'), previewKey: undefined, badge: true }]);
    assert.deepEqual(prompts, []);
  }
});

test('an interrupted route check retries the authenticated probe before repairing and stops on opt-out', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  save(true, scope);
  probe = () => { throw new NodeError(503); };
  launch(usePush, { device });
  await setImmediate();
  t.mock.timers.tick(119_999);
  await setImmediate();
  assert.deepEqual(calls, ['badge']);
  probe = () => { throw new NodeError(400); };
  t.mock.timers.tick(1);
  await setImmediate();
  assert.deepEqual(calls.slice(0, 3), ['badge', 'badge', 'renew']);
  assert.equal(calls[3].id, route);
  assert.ok(calls[3].previewKey);
  assert.deepEqual(prompts, []);
  calls.length = 0;
  probe = () => { throw new Error('offline'); };
  const control = launch(usePush, { device });
  await setImmediate();
  control.change('off');
  await setImmediate();
  t.mock.timers.tick(900_000);
  await setImmediate();
  assert.deepEqual(calls, ['badge', 'disable', 'revoke']);
  assert.equal(getItem(key), undefined);
});

test('a lost badge callback cannot block opt-out or later recover a retired route', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  probe = () => pending.promise;
  const control = launch();
  await setImmediate();
  control.change('off');
  t.mock.timers.tick(17_000);
  await setImmediate();
  const retired = !getItem(key);
  pending.reject(new NodeError(400));
  await setImmediate();
  assert.equal(retired, true);
  assert.deepEqual(calls, ['badge', 'disable', 'revoke']);
});

test('transport timeout statuses retry verification with backoff without re-registering a live route', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  probe = () => { throw new NodeError(0); };
  launch();
  await setImmediate();
  probe = () => { throw new NodeError(408); };
  t.mock.timers.tick(120_000);
  await setImmediate();
  probe = () => ({ ok: true });
  t.mock.timers.tick(240_000);
  await setImmediate();
  t.mock.timers.tick(900_000);
  await setImmediate();
  assert.deepEqual(calls, ['badge', 'badge', 'badge']);
});

test('opting out cancels a probe before it can recreate the subscription', async () => {
  const pending = Promise.withResolvers();
  probe = () => pending.promise;
  const controller = launch();
  await setImmediate();
  controller.change('off');
  pending.reject(new NodeError(400));
  await setImmediate();
  assert.deepEqual(calls, ['badge', 'disable', 'revoke']);
  assert.equal(getItem(key), undefined);
});

test('denied Android permission does not dismiss the first-run offer or register with the node', async () => {
  stored.clear();
  granted = false;
  launch().change('preview');
  await setImmediate();
  assert.equal(launch().offer, true);
  assert.deepEqual(calls, []);
});

test('existing devices upgrade once through the badge action and pin the authenticated scope', async () => {
  let upgrade;
  probe = (_, flag) => { upgrade = flag; return { ok: true, inbox }; };
  usePush(device, () => {}, true, undefined, { device }, book);
  await setImmediate();
  assert.equal(upgrade, true);
  assert.deepEqual(calls, ['badge']);
  assert.equal(JSON.parse(getItem(key)).scope, scope);
  assert.deepEqual(native, [{ inbox }]);
});

test('a fresh enrollment sends only the challenge and confirmation to the gateway and immediately pins the node snapshot', async () => {
  stored.clear();
  usePush(device, () => {}, true, undefined, { device }, book).change('preview');
  await setImmediate();
  assert.deepEqual(gateway.map(payload => Object.keys(payload).sort()), [['expires', 'fid', 'signature'], ['challenge', 'route']]);
  assert.equal(JSON.parse(getItem(key)).scope, scope);
  assert.deepEqual(native.at(-1), { inbox });
});

test('sync repairs alerts without a badge count, ignores wrong scope, and never passes names to native', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  save(true, scope);
  usePush(device, () => {}, true, undefined, { device, inbox }, book);
  await setImmediate();
  assert.deepEqual(native, [{ inbox }, { avatars: { [hash('peer')]: 'jpeg' } }]);
  native.length = 0;
  probe = () => { throw new NodeError(503); };
  usePush(device, () => {}, true, undefined, { device, inbox: { ...inbox, scope: 'c'.repeat(32) } }, book);
  await setImmediate();
  assert.deepEqual(native, []);
  save(false, scope);
  usePush(device, () => {}, true, undefined, { device, inbox }, book);
  await setImmediate();
  assert.deepEqual(native, [{ inbox }]);
  assert.deepEqual(calls, ['badge']);
});

test('preview opt-out clears local photos while offline, logout also resets the inbox', async () => {
  save(true, scope);
  const controller = usePush(device, () => {}, true, undefined, { device, inbox }, book);
  await setImmediate();
  native.length = 0;
  offline = true;
  controller.change('generic');
  await setImmediate();
  assert.deepEqual(native, [{ avatars: {} }]);
  assert.equal(JSON.parse(getItem(key)).previews, false);
  assert.equal(JSON.parse(getItem(key)).clearPending, true);
  native.length = 0;
  await revokePush();
  assert.deepEqual(native, [{ avatars: {} }, { inbox: {} }]);
  assert.equal(JSON.parse(getItem(key)).disabling, true);
  await setImmediate();
  assert.equal(getItem(key), undefined);
});

test('Android taps open only current chats and keep a group distinct from its author', async t => {
  const id = 'group:' + '2'.repeat(64) + ':40646e25-112a-42dc-b862-6d08c259701c';
  const member = { id: hash('Jo'), name: 'Jo', photo: 'portrait' };
  const contacts = [...book.contacts, { id, group: { members: [member] } }];
  assert.equal(selectAvatars({ ...book, contacts }).get(member.id), 'portrait');
  const navigate = t.mock.method(router, 'navigate');
  save(true, scope);
  usePush(device, () => {}, true, undefined, { device, inbox }, { ...book, contacts });
  await tap(hash(scope + id));
  assert.deepEqual(navigate.mock.calls[0].arguments, [{ pathname: '/conversation', params: { peer: id, notificationVisit: '1' } }]);
  await tap(hash(scope + book.contacts[0].id));
  assert.deepEqual(navigate.mock.calls[1].arguments, [{ pathname: '/conversation', params: { peer: book.contacts[0].id, notificationVisit: '2' } }]);
  await tap(hash(scope + book.contacts[0].id));
  assert.equal(navigate.mock.calls[2].arguments[0].params.notificationVisit, '3');
  await tap(hash(scope + member.id)); // A group member alone is not a contact.
  await tap(hash('previous-subscription' + id));
  contacts.pop();
  await tap(hash(scope + id));
  assert.equal(navigate.mock.callCount(), 3);
});

test('bot taps open only the authorized card in the current pairing', async t => {
  const navigate = t.mock.method(router, 'navigate');
  const peer = 'group:' + '2'.repeat(64) + ':40646e25-112a-42dc-b862-6d08c259701c';
  const contacts = [{ id: peer, group: { members: [] } }];
  for (const [platform, mount] of [['ios', useIosPush], ['android', usePush], ['macos', useMacPush]]) {
    save(true, scope);
    const subscription = { ...JSON.parse(getItem(key)), route: platform === 'android' ? route : hash('ios:fid') };
    const update = change => setItem('pepper.push.' + platform, JSON.stringify({ ...subscription, ...change }));
    update({});
    mount(device, () => {}, true, undefined, { device, inbox }, { ...book, contacts });
    const tag = scope + inbox.active[0];
    botAlert = { peer, id: 'receipt' };
    await tap(tag);
    await tap('0'.repeat(64));
    const stale = tap(tag);
    update({ pairing: hash('replacement') });
    await stale;
    update({});
    botAlert = null;
    await tap(tag);
    assert.deepEqual(navigate.mock.calls.map(c => c.arguments[0]), [
      { pathname: '/conversation', params: { peer, notificationVisit: '1', botView: 'receipt' } },
    ]);
    navigate.mock.resetCalls();
  }
});

test('request alerts open the live review list without a chat target, even with previews off', async t => {
  const navigate = t.mock.method(router, 'navigate');
  const foreground = t.mock.method(AppState, 'addEventListener');
  t.after(() => { AppState.currentState = 'active'; });
  for (const [platform, mount] of [['ios', useIosPush], ['android', usePush], ['macos', useMacPush]]) {
    save(false, scope);
    const subscription = { ...JSON.parse(getItem(key)), route: platform === 'android' ? route : hash('ios:fid') };
    const update = change => setItem('pepper.push.' + platform, JSON.stringify({ ...subscription, ...change }));
    update({});
    launchTag = { kind: 'request', scope };
    AppState.currentState = 'inactive';
    mount(device, () => {}, true);
    await setImmediate();
    if (platform !== 'macos') assert.equal(navigate.mock.callCount(), 0);
    AppState.currentState = 'active';
    const resume = foreground.mock.calls.at(-1).arguments[1];
    resume('active');
    await setImmediate();
    await tap({ kind: 'request', scope: 'b'.repeat(32) });
    await tap({ kind: 'request' });
    const stale = tap(launchTag);
    update({ pairing: hash('different device') });
    await stale;
    update({ disabling: true });
    await tap(launchTag);
    update({});
    setItem('pepper.preview.me', 'off');
    await tap(launchTag);
    stored.delete('pepper.preview.me');
    assert.deepEqual(navigate.mock.calls.map(call => call.arguments[0]), [
      { pathname: '/requests', params: { requestVisit: '1' } },
    ]);
    navigate.mock.resetCalls();
  }
});

test('an iPhone launch tap opens the direct conversation once after activation and contact sync', async t => {
  const navigate = t.mock.method(router, 'navigate');
  const foreground = t.mock.method(AppState, 'addEventListener');
  const peer = book.contacts[0].id;
  const addressBook = { ...book, contacts: [] };
  save(true, scope);
  setItem('pepper.push.ios', JSON.stringify({ ...JSON.parse(getItem(key)), route: hash('ios:fid') }));
  launchTag = hash(scope + peer);
  AppState.currentState = 'inactive';
  t.after(() => { AppState.currentState = 'active'; });
  useIosPush(device, () => {}, true, undefined, undefined, addressBook);
  const resume = foreground.mock.calls[0].arguments[1];
  await setImmediate();
  assert.equal(navigate.mock.callCount(), 0);
  AppState.currentState = 'active';
  resume('active');
  await setImmediate();
  assert.equal(navigate.mock.callCount(), 0);
  addressBook.contacts = book.contacts;
  resume('active');
  await setImmediate();
  resume('active');
  await setImmediate();
  assert.deepEqual(navigate.mock.calls.map(call => call.arguments[0]), [
    { pathname: '/conversation', params: { peer, notificationVisit: '1' } },
  ]);
});

test('Apple notification taps prefer the latest chat and recheck consent and pairing before navigating', async t => {
  const navigate = t.mock.method(router, 'navigate');
  const author = book.contacts[0];
  const group = { id: 'group:' + hash('node') + ':40646e25-112a-42dc-b862-6d08c259701c', group: { members: [author] } };
  for (const [platform, mount] of [['ios', useIosPush], ['macos', useMacPush]]) {
    save(true, scope);
    const subscription = { ...JSON.parse(getItem(key)), route: hash('ios:fid') };
    const saveApple = change => setItem('pepper.push.' + platform, JSON.stringify({ ...subscription, ...change }));
    saveApple({});
    mount(device, () => {}, true, undefined, { device, inbox }, { ...book, contacts: [author, group] });
    await setImmediate();
    await Promise.all([tap(hash(scope + group.id)), tap(hash(scope + author.id))]);
    await tap(hash(scope + group.id));
    const stale = tap(hash(scope + author.id));
    saveApple({ previews: false });
    await stale;
    saveApple({ pairing: hash('another account') });
    await tap(hash(scope + author.id));
    assert.deepEqual(navigate.mock.calls.map(call => call.arguments[0].params.peer), [author.id, group.id]);
    navigate.mock.resetCalls();
  }
});

test('a notification reply resolves only its original conversation under the current preview pairing', async t => {
  AppState.currentState = 'background';
  t.after(() => { AppState.currentState = 'active'; });
  const group = 'group:' + '2'.repeat(64) + ':40646e25-112a-42dc-b862-6d08c259701c';
  const author = book.contacts[0];
  const contacts = [author, { id: group, group: { members: [author, device.account] } }];
  const actions = [];
  const action = { id: inbox.active[0], target: hash(scope + group), text: 'Here!' };
  save(true, scope);
  usePush(device, () => {}, false, undefined, undefined, { ...book, contacts }, {}, async message => {
    actions.push(message);
    return true;
  });
  assert.equal(await reply(action), true);
  assert.equal(await reply({ ...action, target: hash(scope + author.id) }), true);
  const pending = reply(action);
  save(false, scope);
  assert.equal(await pending, false);
  assert.equal(await reply(action), false);
  save(true, scope);
  setItem(key, JSON.stringify({ ...JSON.parse(getItem(key)), pairing: hash('other') }));
  assert.equal(await reply(action), false);
  save(true, scope);
  contacts.pop();
  assert.equal(await reply(action), false);
  assert.deepEqual(actions.map(m => m.peer), [group, author.id]);
});

test('a malformed snapshot cannot clear the tray and only recent active contacts fit the avatar cache', () => {
  for (const bad of [{ revision: -1 }, { revision: 2 ** 53 }, { scope: '' }, { active: ['bad'] },
    { active: Array(17).fill(scope) }, { active: [scope, scope] }]) assert.equal(readInbox({ ...inbox, ...bad }), undefined);
  const contacts = Array.from({ length: 68 }, (_, i) => ({ id: hash(String(i)), photo: 'jpeg', deleted: !i }));
  const avatars = selectAvatars({ ...book, contacts, messages: [{ sender: contacts[67].id, recipient: 'me' }] });
  assert.equal(avatars.has(contacts[0].id), false);
  assert.equal(avatars.get(contacts[67].id), 'jpeg');
  assert.equal(avatars.size, 64);
  const updated = selectAvatars({ ...book, contacts: structuredClone(contacts), messages: [
    { sender: contacts[67].id, recipient: 'me' }, { sender: 'me', recipient: contacts[1].id },
  ] });
  assert.equal(sameAvatars(avatars, updated), true);
  updated.set(contacts[1].id, 'new');
  assert.equal(sameAvatars(avatars, updated), false);
});
