import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';

// Mount Pepper's actual shared hook once per session. As in mailbox.test.mjs,
// supply the platform boundary and a synchronous SQLite database.
const db = new DatabaseSync(':memory:');
export function openDatabaseSync() {
  return {
    execSync: sql => db.exec(sql),
    runSync: (sql, ...args) => db.prepare(sql).run(...args),
    getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
    withTransactionSync(fn) {
      db.exec('BEGIN');
      try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}
const noop = () => {};
const secrets = new Map();
export const setItemAsync = async (key, value) => secrets.set(key, value);
export const getItemAsync = async key => secrets.get(key) ?? null;
export const deleteItemAsync = async key => secrets.delete(key);
export const createContext = noop, useContext = noop, useRef = current => ({ current });
export const useSyncExternalStore = (_, snapshot) => snapshot();
export const useCallback = fn => fn, useMemo = fn => fn(), useLayoutEffect = fn => fn();
const effects = [];
export function useEffect(mount) {
  const cleanup = mount();
  if (cleanup) effects.push(cleanup);
}
let request, networkChanged, connection, transfer;
export function useState(initial) {
  let value = typeof initial === 'function' ? initial() : initial;
  if (initial === 'connecting') connection = value;
  return [value, next => {
    value = typeof next === 'function' ? next(value) : next;
    if (initial === 'connecting') connection = value;
  }];
}
export const Platform = { OS: 'ios' }, Alert = { alert: assert.fail };
let changeState;
export const AppState = {
  currentState: 'active',
  addEventListener(_, fn) {
    changeState = fn;
    return { remove() { changeState = undefined; } };
  },
};
export function subscribeReconnect(fn) {
  networkChanged = fn;
  return () => { networkChanged = undefined; };
}
export const requireOptionalNativeModule = () => null;
export const requireNativeModule = () => ({
  ...transfer,
  transferWatchdogMs: Platform.OS === 'windows' ? 95_000 : undefined,
  request: async (_, json) => JSON.stringify(await request(JSON.parse(json))),
});

let mail, useMailbox, pendingReceipt;
before(async () => {
  const ts = createRequire(new URL('../../../package.json', import.meta.url))('typescript');
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'expo-crypto') return next('node:crypto', context);
      if (['expo', 'expo-sqlite', 'expo-secure-store', 'react', 'react-native', './subscribeReconnect'].includes(name))
        return { url: import.meta.url, shortCircuit: true };
      if (name.startsWith('.') && !extname(name)) return next(name + '.ts', context);
      return next(name, context);
    },
    load(url, context, next) {
      if (!url.endsWith('/nodeApi.ts') && !url.endsWith('/passkeys.ts')) return next(url, context);
      return { shortCircuit: true, format: 'module',
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
        }).outputText };
    },
  });
  try {
    mail = await import('../../../mailbox.ts');
    ({ pendingReceipt } = await import('../../../receipt.ts'));
    ({ useMailbox } = await import('../../../useMailbox.ts'));
  } finally { hooks.deregister(); }
});

const account = { id: 'me', name: 'Me' };
const device = { account, url: 'iroh://' + 'a'.repeat(64), token: 'test' };
const peer = { id: 'peer', name: 'Peer' };
const page = { account, contacts: [peer], cursor: 1, messages: [] };
function stop() {
  for (const cleanup of effects.splice(0)) cleanup();
}
const now = 1_800_000_000_000;
async function setup(t, os, respond, disconnect = assert.fail) {
  Platform.OS = os;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  t.mock.method(Math, 'random', () => 0.5);
  request = respond;
  await mail.remember(device);
  mail.applyPage(device, page);
  t.after(async () => { stop(); transfer = undefined; await mail.forget(); });
  const desktop = os === 'windows' || os === 'macos';
  const wait = desktop ? () => new Promise(noop) : undefined;
  const mount = (owner = device) => useMailbox(owner, disconnect, noop, {}, false, wait, true);
  async function advance(ms, done) {
    await flush();
    while (ms > 0 && !done?.()) {
      const interval = Math.min(10, ms);
      t.mock.timers.tick(interval);
      ms -= interval;
      await flush();
    }
  }
  return { mount, advance };
}

const ok = body => ({ status: 200, body });
const receipt = ({ body, submissionId, peer }) => ok({ message: {
  id: 'committed-' + submissionId, body, submissionId, sender: account.id,
  recipient: peer, createdAt: Date.now(), status: 'sent',
} });
const thread = () => mail.messageWindow(peer.id, { before: 50, after: 0 }).messages;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// Both Electron renderers use the Windows adapter. Exercise its 95s limit once.
for (const os of ['ios', 'android', 'macos', 'windows']) {
  const phone = os === 'ios' || os === 'android';
  const triggers = ['active', 'manual'];
  if (phone) triggers.push('background', 'suspended');
  for (const state of triggers) {
    test(os + ' ' + state + ' reconnect during missing read callback', async t => {
      let reads = 0, sent;
      const { mount, advance } = await setup(t, os, ({ path, body }) => {
        if (path.startsWith('/v1/sync?')) {
          reads++;
          if (state === 'manual' && reads === 1) throw Error('offline');
          if (reads === (state === 'manual' ? 2 : 1)) return new Promise(noop);
        }
        if (path === '/v1/messages') {
          sent = Date.now();
          return receipt(body);
        }
        return ok(page);
      });
      const chat = mount();
      await advance(500);
      if (state === 'background' || state === 'suspended') {
        changeState('background');
        if (state === 'background') networkChanged();
        await advance(500);
        changeState('active');
      }
      chat.send(peer.id, 'On a new network');
      if (state === 'active') networkChanged();
      if (state === 'manual') {
        await advance(3000);
        assert.equal(connection, 'offline');
        assert.equal(reads, 2);
        pendingReceipt({ connection, reconnect: chat.reconnect }).wake();
      }
      const start = Date.now();
      await advance(100_000, () => sent && connection === 'online');
      assert.ok(sent);
      assert.equal(mail.nextDraft(), undefined);
      t.diagnostic('reconnect to first write ' + (sent - start) + 'ms, connection ' + connection);
      assert.equal(connection, 'online');
      assert.ok(sent - start <= 2000, 'an obsolete read should not block traffic on the new route');
    });
  }

  test(os + ' handoff during an ambiguous write never overlaps or replays a confirmed send', async t => {
    const pending = Promise.withResolvers(), writes = [];
    let stored;
    const { mount, advance } = await setup(t, os, ({ path, body }) => {
      if (path === '/v1/messages') {
        writes.push(body.submissionId);
        if (!stored) {
          stored = receipt(body).body.message;
          return pending.promise;
        }
        return receipt(body);
      }
      if (path.startsWith('/v1/sync?') && stored) return ok({ ...page, cursor: 2,
        messages: path === '/v1/sync?after=1' ? [stored] : [] });
      return ok(page);
    });
    const chat = mount();
    await advance(200);
    const first = chat.send(peer.id, 'On Wi-Fi');
    await advance(100);
    networkChanged();
    const second = chat.send(peer.id, 'On cellular');
    await advance(3000);
    assert.deepEqual(writes, [first.id]);
    pending.resolve(ok({ message: stored }));
    await advance(2000);
    assert.deepEqual(writes, [first.id, second.id]);
    assert.deepEqual(thread().map(m => m.body), [first.body, second.body]);
    assert.equal(mail.hasPendingDraft(), false);
  });

  test(os + ' offline burst, restore, intermittent response loss and throttling', async t => {
    let offline = true, attempts = 0, pending = 0, peak = 0;
    const committed = new Map(), firstAttempts = new Set(), writes = [];
    const { mount, advance } = await setup(t, os, async ({ path, body }) => {
      if (offline) throw Error('radio offline');
      if (path.startsWith('/v1/sync?')) {
        const cursor = Number(new URLSearchParams(path.split('?')[1]).get('after'));
        const messages = [...committed.values()].slice(cursor - 1);
        await delay(200);
        return ok({ ...page, cursor: cursor + messages.length, messages });
      }
      if (path !== '/v1/messages') return ok({});
      peak = Math.max(peak, ++pending);
      const id = body.submissionId;
      writes.push(id);
      await delay([80, 230, 490][attempts++ % 3]);
      pending--;
      const fresh = !firstAttempts.has(id);
      firstAttempts.add(id);
      const fault = firstAttempts.size % 4;
      if (fresh && fault === 1) throw Error('handoff before commit');
      if (fresh && fault === 2) return { status: 429 };
      if (!committed.has(id)) committed.set(id, receipt(body).body.message);
      if (fresh && fault === 3) throw Error('reply lost after commit');
      return ok({ message: committed.get(id) });
    });
    const chat = mount();
    await advance(1500);
    const drafts = Array.from({ length: 12 }, (_, i) => chat.send(peer.id, 'Queued ' + i));
    await advance(1500);
    assert.deepEqual(thread().map(m => m.id), drafts.map(m => m.id));
    stop();
    const session = await mail.restore();
    assert.equal(session.token, device.token);
    mount(session);
    await advance(3000);
    offline = false;
    const start = Date.now();
    networkChanged();
    await advance(60_000, () => !mail.hasPendingDraft());
    const elapsed = Date.now() - start;
    await advance(3000);
    assert.equal(mail.hasPendingDraft(), false);
    assert.equal(peak, 1);
    assert.deepEqual([...committed.keys()], drafts.map(m => m.id));
    assert.deepEqual(thread().map(m => m.body), drafts.map(m => m.body));
    // Exactly the pre-commit losses and throttled attempts need a second write.
    assert.deepEqual(writes, drafts.flatMap(({ id }, index) => index % 4 < 2 ? [id, id] : [id]));
    assert.equal(connection, 'online');
    t.diagnostic('12 messages confirmed in ' + elapsed + 'ms via ' + attempts + ' writes');
  });

  test(os + ' incoming message during a slow outbox drain', async t => {
    const incoming = { id: 'incoming', sender: peer.id, recipient: account.id,
      body: 'I am here', status: 'received', createdAt: now };
    const { mount, advance } = await setup(t, os, async ({ path, body }) => {
      if (path === '/v1/messages') {
        await delay(600);
        return receipt(body);
      }
      if (path.startsWith('/v1/sync?')) {
        await delay(600);
        return ok({ ...page, cursor: 2, messages: path === '/v1/sync?after=1' ? [incoming] : [] });
      }
      return ok({});
    });
    const outbox = Array.from({ length: 12 }, (_, i) => mail.enqueue(device, peer.id, 'Draft ' + i));
    mount();
    let visible, drained;
    await advance(25_000, () => {
      if (!visible && mail.locate(peer.id, incoming)) visible = Date.now() - now;
      if (!drained && !mail.hasPendingDraft()) drained = Date.now() - now;
      return visible && drained;
    });
    t.diagnostic('inbox stored at ' + visible + 'ms, outbox drained at ' + drained + 'ms');
    assert.deepEqual(thread().filter(m => m.sender === account.id).map(m => m.submissionId), outbox.map(m => m.id));
    assert.equal(mail.hasPendingDraft(), false);
    assert.ok(visible <= 2500, 'do not starve incoming reads behind a batch of slow writes');
  });
}

test('two 60s dead zones without leaving chat, with and without a network event', async t => {
  let cut = false;
  const commits = [], delays = [];
  const { mount, advance } = await setup(t, 'android', async ({ path, body }) => {
    if (cut) throw Error('dead zone');
    await delay(600);
    if (path !== '/v1/messages') return ok(page);
    commits.push(body.submissionId);
    return receipt(body);
  });
  const chat = mount();
  await advance(700);
  const expected = [];
  for (const notified of [true, false]) {
    cut = true;
    expected.push(chat.send(peer.id, notified ? 'First outage' : 'Second outage').id);
    await advance(60_000);
    assert.equal(connection, 'offline');
    assert.deepEqual(thread().map(m => m.submissionId), expected);
    cut = false;
    const start = Date.now();
    if (notified) networkChanged();
    await advance(20_000, () => !mail.hasPendingDraft());
    delays.push(Date.now() - start);
    await advance(1000);
    assert.equal(connection, 'online');
    assert.deepEqual(commits, expected);
  }
  t.diagnostic('queue recovery with / without network event ' + delays.join(' / ') + 'ms');
  assert.ok(delays[0] <= 2000 && delays[1] <= 10_000);
});

test('revocation from an old mobile route still ends the current session', async t => {
  const stale = Promise.withResolvers();
  let reads = 0;
  const closed = [];
  const { mount, advance } = await setup(t, 'ios', () =>
    ++reads === 1 ? stale.promise : ok(page), action => closed.push(action));
  mount();
  await advance(100);
  networkChanged();
  await advance(500);
  const recovered = connection === 'online';
  stale.resolve({ status: 401 });
  await advance(500);
  assert.deepEqual(closed, ['forget']);
  assert.equal(await mail.restore(), null);
  assert.ok(recovered, 'recover the current route before the retired reply arrives');
});

test('media cancellation frees a waiting text across relaunch, no automatic resend', async t => {
  const { mount, advance } = await setup(t, 'android', ({ path, body }) =>
    path === '/v1/messages' ? receipt(body) : ok({ ...page, canSendImages: true }));
  const pending = Promise.withResolvers();
  let uploads = 0, stops = 0;
  transfer = {
    transfer() { uploads++; return pending.promise; },
    async transferProgress() { return -1; },
    async cancelTransfer() { stops++; return false; },
  };
  const chat = mount();
  await advance(100);
  const image = chat.send(peer.id, 'Cancel me', undefined, { width: 12, height: 8, jpeg: '/9j/2Q==' });
  chat.send(peer.id, 'Next text');
  await advance(500);
  assert.equal(uploads, 1);
  chat.cancelUpload(image);
  networkChanged();
  pending.resolve(JSON.stringify({ status: 499, body: { cancelled: true } }));
  await advance(1000);
  stop();
  mount(await mail.restore());
  await advance(5000);
  assert.equal(stops, 1);
  assert.equal(uploads, 1);
  assert.equal(mail.hasPendingDraft(), false);
  assert.deepEqual(thread().map(m => m.body), ['Next text']);
});

test('stale draft ACK cannot overwrite an offline edit and late send cannot cross logout', async t => {
  const stale = Promise.withResolvers(), sending = Promise.withResolvers();
  const changes = [];
  let disconnected, submitted, offline = false;
  const { mount, advance } = await setup(t, 'ios', ({ path, body }) => {
    if (offline) throw Error('offline');
    if (path === '/v1/messages') {
      submitted = body;
      return sending.promise;
    }
    if (path === '/v1/drafts') {
      const [edit] = body.changes;
      if (edit) changes.push(edit);
      if (changes.length === 1) return stale.promise;
      return ok({ revision: changes.length, ack: changes.at(-1).seq, changes: [changes.at(-1)], more: false });
    }
    return ok({ ...page, draftRevision: changes.length });
  }, action => { disconnected = action; });
  const chat = mount();
  await advance(100);
  chat.saveComposerDraft(peer.id, { body: 'Before' });
  await advance(200);
  assert.equal(changes.length, 1);
  offline = true;
  chat.saveComposerDraft(peer.id, { body: 'After' });
  stale.resolve(ok({ revision: 1, ack: changes[0].seq, changes: [changes[0]], more: false }));
  await advance(1500);
  assert.equal(mail.composerDrafts()[peer.id].body, 'After');
  offline = false;
  networkChanged();
  await advance(1200);
  assert.deepEqual(changes.map(m => m.body), ['Before', 'After']);
  chat.send(peer.id, 'Leaving');
  await advance(100);
  assert.ok(submitted);
  await chat.endSession('forget');
  assert.equal(disconnected, 'forget');
  stop();
  await mail.remember({ ...device, token: 'other', account: { id: 'other', name: 'Other' } });
  sending.resolve(receipt(submitted));
  await advance(3000);
  assert.deepEqual(mail.composerDrafts(), {});
  assert.deepEqual(thread(), []);
});
