import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const hooks = registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('./') && !name.endsWith('.ts') ? name + '.ts' : name, context);
} });
const { createBotUI } = await import('../botUiSession.ts');
const { parseCollectionPack } = await import('../collectionPack.ts');
const { createAppPackCache, packPin } = await import('../appPackCache.ts');
hooks.deregister();

const bot = { id: 'bot', bot: { assigned: true, status: 'connected', accessRevision: 'one' } };
const row = { id: 'v', label: 'Résumé' };
const source = JSON.stringify({ version: 1, rows: [row] });
const sha = s => createHash('sha256').update(s).digest('hex');
const digest = sha(source);
function view(pack = digest, revision = 1) {
  return { id: 'tab', viewId: 'reports', botId: bot.id, botName: 'Report', title: 'Reports', fallback: 'Open reports',
    surface: 'tab', blocks: [{ type: 'quickAdd', id: 'find', actionId: 'open', field: 'report', placeholder: 'Find a report',
      allowCustom: true, recent: [], options: [], collection: { pack } }],
    revision, created: 1, notify: false, unread: false, open: false, private: false, approved: true, canApprove: true, alerts: false };
}
function chunk(input, offset) {
  const bytes = Buffer.from(input);
  return { pack: sha(bytes), offset, size: bytes.length, data: bytes.subarray(offset, offset + 262144).toString('base64') };
}
function disk() {
  const views = new Map(), data = new Map();
  return { data, read: () => views, save: (id, value) => value ? views.set(id, value) : views.delete(id),
    packs: { digest: async text => sha(text), read: (peer, key) => data.get(key),
      write: (peer, key, text) => data.set(key, text),
      retain(peer, keys) { for (const k of data.keys()) if (JSON.parse(k)[0] === peer && !keys.has(k)) data.delete(k); } } };
}
function session(store, currentView, send) {
  let ui, version = 0;
  const calls = [];
  const client = createBotUI({ account: 'me', directory: [bot], store, current: () => true, active: () => true,
    publish: value => { ui = value; }, uuid: () => 'test',
    request: async command => {
      if (command.action === 'sync') return { ok: true, revision: version, ack: 0, views: [currentView], selected: currentView.id };
      calls.push(command);
      return send(command);
    } });
  return { calls, focus: () => ui.focus(bot.id), app: () => ui.forPeer(bot.id),
    pack: key => ui.forPeer(bot.id)?.selected?.packs?.get(key),
    async sync(next = currentView, directory = [bot]) { currentView = next; client.sync(++version, directory); await setImmediate(); } };
}

test('pack schema bounds, forward references and inert data', () => {
  const mask = Buffer.alloc(225, 255).toString('base64');
  const good = { version: 1, rows: [{ ...row, art: 'a', related: ['other'] }, { id: 'other', label: '計画' }],
    policy: { initials: { A: 'a' }, artAliases: { alternate: 'a' }, units: ['hours'] }, art: { a: mask } };
  assert.equal(parseCollectionPack(good), good);
  assert.equal(parseCollectionPack(null), undefined);
  assert.equal(parseCollectionPack({}), undefined);
  for (const bad of [{ version: 2 }, { extra: true }, { rows: [] }, { rows: [row, row] },
    { rows: Array(8193).fill(row) }, { art: { a: mask.slice(4) } }, { art: { a: 'https://invalid' } },
    { policy: { initials: { a: 'a' } } }, { policy: { artAliases: { constructor: 'a' } } },
    { policy: { artAliases: { alias: 'gone' } } }, { policy: { run: 'code' } }, { policy: { units: Array(257).fill('day') } },
    { policy: null }, ...[{ rank: -1 }, { rank: 1.25 }, { rank: 1000001 }, { label: '😀'.repeat(25) },
      { label: ' x' }, { label: 'x\u0000y' }, { label: '\ud800' }, { aliases: Array(33).fill('x') }, { id: 'constructor' },
      { extra: 0 }, { group: 'not an id' }, { art: 'toString' }, { related: ['unknown'] }].map(r => ({ rows: [{ ...row, ...r }] }))]) {
    assert.equal(parseCollectionPack({ ...good, ...bad }), undefined);
  }
});

test('only a focused approved tab can hydrate and only the digest survives in the view snapshot', async () => {
  const store = disk();
  const v = { ...view(), packs: { [digest]: 'wire data' } };
  const a = session(store, v, q => chunk(source, q.offset));
  await a.sync();
  assert.equal(a.calls.length, 0);
  assert.equal(a.app().selected.packs, undefined);
  a.focus();
  a.app().loadPack(v);
  await setImmediate();
  assert.deepEqual(a.calls, [{ action: 'pack', id: 'tab', peer: bot.id, revision: 1, pack: digest, offset: 0 }]);
  assert.deepEqual(a.pack(digest)?.rows, [row]);
  assert.equal(store.data.size, 1);
  assert(!store.read().get(bot.id).includes('"packs"'));
  await a.sync(view(digest, 2));
  assert.equal(a.calls.length, 1);
  const offline = session(store, v, assert.fail);
  offline.focus();
  await setImmediate();
  assert.deepEqual(offline.pack(digest)?.rows, [row]);
  assert.equal(offline.calls.length, 0);
  await a.sync({ ...view(), approved: false });
  assert.equal(a.app().selected, undefined);
  assert.equal(store.data.size, 0);
  a.app().loadPack(v);
  await setImmediate();
  assert.equal(a.calls.length, 1);
});

test('a corrupted disk copy is never used, a fresh reply replaces it, and revoked grants purge it', async () => {
  const store = disk();
  const key = packPin(bot.id, 'one', view()).key;
  store.data.set(key, source.replace('Résumé', 'Corrupt'));
  const a = session(store, view(), () => chunk(source, 0));
  a.focus();
  await a.sync();
  assert.equal(a.calls.length, 1);
  assert.equal(store.data.get(key), source);
  await a.sync(view(), []);
  assert.equal(a.app(), undefined);
  assert.equal(store.data.size, 0);
});

test('stale completion cannot overwrite a repinned view or resurrect revoked data', async () => {
  for (const revoke of [false, true]) {
    const store = disk(), stale = Promise.withResolvers(), next = source.replace('Résumé', 'Change');
    const a = session(store, view(), q => q.pack === digest ? stale.promise : chunk(next, 0));
    a.focus();
    await a.sync();
    assert.equal(a.calls.length, 1);
    await a.sync(view(sha(next), 2), revoke ? [] : [bot]);
    stale.resolve(chunk(source, 0));
    await setImmediate();
    assert.equal(a.pack(digest), undefined);
    assert.deepEqual([...store.data.values()], revoke ? [] : [next]);
    assert.equal(a.pack(sha(next))?.rows[0].label, revoke ? undefined : 'Change');
  }
});

test('multi-chunk exact byte hashing across split Unicode, and no writes on malformed data', async () => {
  const prefix = '{"version":1,"rows":[{"id":"v","label":"';
  const large = ' '.repeat(262143 - prefix.length) + prefix + '🪴"}]}';
  for (const [raw, modify, valid] of [[large, c => c, true], [large, c => ({ ...c, size: c.size + (c.offset ? 1 : 0) })],
    [source, c => ({ ...c, offset: 3 })], [source, c => ({ ...c, size: 4194305 })],
    [source, c => ({ ...c, data: '!' + c.data.slice(1) })], [source, c => ({ ...c, pack: 'a'.repeat(64) })],
    [source, c => ({ ...c, data: 'YWJj' + c.data.slice(4) })], [source, () => { throw new Error('offline'); }],
    ['{"version":1}', c => c], [Buffer.from([255,254]), c => c]]) {
    const store = disk(), pin = sha(raw);
    const a = session(store, view(pin), q => modify(chunk(raw, q.offset)));
    a.focus();
    await a.sync();
    assert.equal(a.app().selected.blocks[0].placeholder, 'Find a report');
    assert.equal(store.data.size, valid ? 1 : 0);
    assert.equal(a.pack(pin)?.rows[0].label, valid ? '🪴' : undefined);
    assert.deepEqual(a.calls.map(c => c.offset), raw === large ? [0,262144] : [0]);
  }
});

test('a shared content digest is scoped by peer, bot and grant, and only four packs stay resident', async () => {
  const store = disk();
  const pins = Array.from({ length: 5 }, (_, i) => packPin('peer'+i, 'grant', view()));
  const cache = createAppPackCache(store.packs, () => chunk(source, 0));
  for (const pin of pins) {
    cache.ensure({ ...pin, revision: 1, view, online: () => true, ready() {} });
    await setImmediate();
  }
  assert.equal(cache.lookup(pins[0]), undefined);
  assert.equal(cache.lookup(packPin('peer1', 'changed', view())), undefined);
  assert.equal(cache.lookup(packPin('peer1', 'grant', { ...view(), botId: 'other' })), undefined);
  assert.equal(cache.lookup(pins[1]).get(digest).version, 1);
  assert.equal(store.data.size, 5);
});

test('a new mailbox revision retries an unavailable pack without losing the inline view', async () => {
  const store = disk();
  let ready = false;
  const a = session(store, view(), () => {
    if (!ready) throw new Error('pending');
    return chunk(source, 0);
  });
  a.focus();
  await a.sync();
  assert.equal(a.calls.length, 1);
  for (let i = 0; i < 30; i++) a.app().loadPack(a.app().selected);
  assert.equal(a.calls.length, 1);
  assert.equal(a.app().selected.blocks[0].type, 'quickAdd');
  assert.equal(a.pack(digest), undefined);
  ready = true;
  await a.sync();
  assert.equal(a.calls.length, 2);
  assert.deepEqual(a.pack(digest)?.rows, [row]);
});

test('disk failure does not discard a verified result, and unsupported desktop decoders use the same bytes', async t => {
  const store = disk();
  store.packs.read = () => { throw new Error('corrupt'); };
  store.packs.write = () => { throw new Error('full'); };
  const decoder = globalThis.TextDecoder;
  t.after(() => { globalThis.TextDecoder = decoder; });
  globalThis.TextDecoder = undefined;
  const raw = ' '.repeat(4095 - source.indexOf('é')) + source;
  const a = session(store, view(sha(raw)), q => chunk(raw, q.offset));
  a.focus();
  await a.sync();
  assert.deepEqual(a.pack(sha(raw))?.rows, [row]);
  assert.equal(store.data.size, 0);
});
