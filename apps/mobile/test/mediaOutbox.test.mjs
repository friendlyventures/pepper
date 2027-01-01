import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';
import { motionPhotoFixture, still } from './motionPhotoFixture.mjs';

// Mount the shared writer against real SQLite with controllable native replies.
const db = new DatabaseSync(':memory:');
export const openDatabaseSync = () => ({
  execSync: sql => db.exec(sql),
  runSync: (sql, ...args) => db.prepare(sql).run(...args),
  getFirstSync: (sql, ...args) => db.prepare(sql).get(...args) ?? null,
  getAllSync: (sql, ...args) => db.prepare(sql).all(...args),
  withTransactionSync(fn) {
    db.exec('BEGIN');
    try { fn(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  },
});
let unmount, respond;
const noop = () => {};
export const setItemAsync = noop, getItemAsync = noop, deleteItemAsync = noop;
export const useLayoutEffect = noop, useContext = noop, useSyncExternalStore = noop;
export const createContext = noop, useCallback = fn => fn, useRef = current => ({ current });
export const useMemo = fn => fn(), useEffect = fn => { unmount = fn(); };
export const useState = initial => [typeof initial === 'function' ? initial() : initial, noop];
export const Platform = { OS: 'ios' }, Alert = { alert: assert.fail };
export const AppState = { currentState: 'active', addEventListener: () => ({ remove: noop }) };
export const subscribeReconnect = () => noop, requireOptionalNativeModule = () => null;
export const requireNativeModule = () => ({
  request: async (_, frame) => JSON.stringify(await respond(JSON.parse(frame))),
});

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === 'expo-crypto') return next('node:crypto', context);
    if (['expo', 'expo-sqlite', 'expo-secure-store', 'react', 'react-native', './subscribeReconnect'].includes(name)) {
      return { url: import.meta.url, shortCircuit: true };
    }
    return next(name.startsWith('.') && !extname(name) ? name + '.ts' : name, context);
  },
  load(url, context, next) {
    if (!url.endsWith('/nodeApi.ts') && !url.endsWith('/passkeys.ts')) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
    });
    return { shortCircuit: true, format: 'module', source: outputText };
  },
});
let mail, useMailbox, forwardMessage, api, files, createFilePreviewLoader, createTransfers;
before(async () => {
  try {
    mail = await import('../mailbox.ts');
    ({ useMailbox } = await import('../useMailbox.ts'));
    ({ createFilePreviewLoader } = await import('../useFilePreview.ts'));
    api = await import('../nodeApi.ts');
    files = await import('../largeFiles.ts');
    ({ createTransfers } = await import('../transfers.ts'));
    ({ forwardMessage } = api);
  } finally { hooks.deregister(); }
});

const account = { id: 'me', name: 'Me' };
const device = { account, token: 'test', url: 'iroh://' + 'a'.repeat(64) };
const contacts = ['A', 'B', 'C'].map(id => ({ id, name: id }));
const page = { account, contacts, cursor: 1, messages: [], canSendImages: true, canSendAttachments: true };
const photo = { width: 12, height: 8, jpeg: '/9j/2Q==' };
const sent = draft => ({ ...draft, id: 'saved-' + draft.id, status: 'sent' });

test('file cards request only authenticated hints and isolate repeated IDs by destination and session', async () => {
  const file = { sender: 'A', id: '1', recipient: 'me', status: 'received',
    attachment: { kind: 'file', name: 'notes.md', size: 100 } };
  const room = { ...file, recipient: 'group:A:club' };
  const calls = [];
  respond = ({ token, path, body }) => {
    assert.equal(token, device.token);
    assert.equal(path, '/v1/file-preview');
    calls.push(body);
    return { status: 200, body: { excerpt: body.group ? 'Club' : 'Private', thumbnail: 'https://invalid', pages: 7 } };
  };
  const session = () => createFilePreviewLoader(message => api.getFilePreview(device, message));
  const load = session();
  let visible = true;
  const stale = load(file, () => visible);
  const other = load(file);
  visible = false;
  assert.deepEqual(await stale, {});
  assert.deepEqual(await other, { excerpt: 'Private' });
  assert.deepEqual(await load(file), { excerpt: 'Private' });
  assert.deepEqual(await load(room), { excerpt: 'Club' });
  assert.deepEqual(calls, [{ sender: 'A', id: '1' }, { sender: 'A', id: '1', group: room.recipient }]);
  respond = () => ({ status: 404 });
  await assert.rejects(session()(file), error => error.status === 404);
  respond = assert.fail;
  for (const override of [{ status: 'queued' }, { recipient: 'other' }, { notificationPreview: true },
    { attachment: { ...file.attachment, name: 'data.zip' } }, { attachment: { ...file.attachment, size: 2 ** 26 } }]) {
    assert.deepEqual(await api.getFilePreview(device, { ...file, ...override }), {});
  }
});

test('oversized or unrelated preview content cannot be passed to the file renderer', async () => {
  const file = { sender: 'A', id: '1', recipient: 'me', status: 'received' };
  const fetch = name => api.getFilePreview(device, { ...file, attachment: { kind: 'file', name, size: 1200 } });
  const valid = still.toString('base64');
  respond = () => ({ status: 200, body: { thumbnail: valid, pages: 4 } });
  assert.deepEqual(await fetch('map.pdf'), { thumbnail: valid, pages: 4 });
  const huge = Buffer.from(still);
  huge.writeUInt16BE(64000, huge.indexOf(Buffer.from([0xff, 0xc0])) + 5);
  for (const thumbnail of ['file:///secret', '/9j/+++@', '/9j/' + 'A'.repeat(87380), huge.toString('base64')]) {
    respond = () => ({ status: 200, body: { thumbnail, pages: -2, excerpt: 'a'.repeat(201) } });
    assert.deepEqual(await fetch('map.pdf'), {});
    assert.deepEqual(await fetch('notes.txt'), {});
  }
});

test('a pending photo or file cannot inherit new direct or group bot permissions at enqueue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await mail.remember(device);
  t.after(() => { unmount?.(); return mail.forget(); });
  const room = 'group:me:club';
  function refresh(revision) {
    const bot = { id: 'scout', name: 'Scout', bot: { assigned: true, ownerPhotos: true,
      status: 'connected', operator: 'Trails', accessRevision: revision } };
    mail.applyPage(device, { ...page, contacts: [bot] });
    mail.applyGroupPage(device, {
      groups: [{ id: room, name: 'Club', group: { creator: account.id, members: [account, bot], botAccessRevision: revision } }],
      invitations: [], messages: [], cursor: 1, more: false, unreadByPeer: {},
    });
  }
  refresh('old');
  respond = () => new Promise(() => {});
  const chat = useMailbox(device, assert.fail, noop, {});
  refresh('new');
  assert.throws(() => chat.sendPhotos('scout', 'Photo', undefined, [photo]), /chat changed/);
  assert.throws(() => chat.sendPhotos(room, 'Photo', undefined, [photo]), /chat changed/);
  assert.throws(() => chat.sendAttachment(room, 'File', undefined,
    { kind: 'file', name: 'doc.txt', size: 1, jpeg: 'YQ==' }), /chat changed/);
  assert.equal(mail.nextDraft(), undefined);
});

test('an extended photo enters the outbox with only the last synced home capabilities', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  mail.applyPage(device, page);
  const wide = { ...photo, width: 2560, source: { id: 'private' } };
  assert.throws(() => mail.enqueuePhotos(device, 'A', 'Album', undefined, [photo, wide]), /lower quality/);
  assert.equal(mail.nextDraft(), undefined);
  mail.applyPage(device, { ...page, canSendExtendedMedia: true });
  const message = mail.enqueue(device, 'A', 'Wide', undefined, wide);
  assert.deepEqual(message.image, { width: 2560, height: 8, size: 4 });
  respond = ({ body }) => {
    assert.deepEqual(body.image, { ...message.image, jpeg: wide.jpeg });
    return { status: 200, body: { message: sent(message) } };
  };
  const result = await api.submit(device, mail.nextDraft());
  mail.accepted(device, result.message);
  assert.equal(await mail.loadImage(result.message, assert.fail), 'data:image/jpeg;base64,' + wide.jpeg);
});

test('motion requires an explicit home capability, survives retry and cannot reach a bot', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  const bot = { id: 'scout', name: 'Scout', bot: { assigned: true, ownerPhotos: true,
    status: 'connected', operator: 'Trails', accessRevision: 'permission' } };
  const legacy = { ...page, contacts: [...contacts, bot], canSendExtendedMedia: true };
  const motion = motionPhotoFixture();
  mail.applyPage(device, legacy);
  assert.equal(mail.snapshot().canSendMotionPhotos, false);
  assert.throws(() => mail.enqueuePhotos(device, 'A', '', undefined, [photo, motion]), /motion/);
  assert.equal(mail.nextDraft(), undefined);
  assert.equal(mail.applyPage(device, { ...legacy, canSendMotionPhotos: true }), true);
  const capabilities = mail.snapshot();
  assert.equal(capabilities.canSendMotionPhotos, true);
  assert.equal(mail.mediaAllowed('scout', { motion: true }), false);
  assert.throws(() => mail.enqueue(device, 'scout', '', undefined, motion), /still photo/);
  assert.throws(() => mail.enqueue(device, 'scout', '', undefined, { ...motion, motionSize: undefined }), /still photo/);
  assert.equal(mail.nextDraft(), undefined);
  const message = mail.enqueue(device, 'A', 'Moving', undefined, motion);
  assert.deepEqual(mail.nextDraft().image, motion);
  let ack = { ...message.image, motionSize: undefined };
  respond = ({ body }) => {
    assert.deepEqual(body.image, motion);
    return { status: 200, body: { message: { ...sent(message), image: ack } } };
  };
  await assert.rejects(api.submit(device, mail.nextDraft()), /did not confirm/);
  mail.applyPage(device, legacy);
  assert.equal(mail.mediaAllowed('A', { motion: true }), false);
  mail.applyPage(device, { ...legacy, canSendMotionPhotos: true });
  assert.equal(mail.mediaAllowed('A', { motion: true }), true);
  ack = { ...message.image, size: still.length, pairedSize: motion.size };
  const result = await api.submit(device, mail.nextDraft());
  assert.deepEqual(result.message.image, message.image);
  mail.accepted(device, result.message);
  assert.equal(await mail.loadImage(result.message, assert.fail), 'data:image/jpeg;base64,' + motion.jpeg);
  assert.equal(db.prepare('SELECT jpeg FROM message_images WHERE sender=? AND id=?').get(account.id, result.message.id), undefined);
  mail.applyDeletion(device, result.message);
  assert.equal(db.prepare('SELECT count(*) AS n FROM message_images').get().n, 0);
  assert.equal(mail.nextDraft(), undefined);
});

test('HDR and mixed albums queue offline only after the paired node advertises each requested feature', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await mail.remember(device);
  t.after(() => { unmount?.(); return mail.forget(); });
  const legacy = { ...page, canSendVideos: true, canSendExtendedMedia: true, canSendMotionPhotos: true };
  mail.applyPage(device, legacy);
  const bytes = readFileSync(new URL('../../node/tests/fixtures/hdr.mp4', import.meta.url));
  const video = { width: 160, height: 96, kind: 'video', jpeg: bytes.toString('base64'), size: bytes.length, hdrSize: 1764 };
  const motion = motionPhotoFixture();
  assert.throws(() => mail.enqueuePhotos(device, 'A', '', undefined, [motion, video]), /video/);
  assert.equal(mail.nextDraft(), undefined);
  mail.applyPage(device, { ...legacy, canSendHdrVideo: true });
  const requests = [];
  respond = ({ path, body }) => {
    if (path === '/v1/messages/image') requests.push(body);
    return new Promise(() => {});
  };
  const chat = useMailbox(device, assert.fail, noop, {});
  const [message, second] = chat.sendPhotos('A', '', undefined, [video, motion]);
  assert.equal(requests.length, 0);
  assert.deepEqual(second.image.motionSize, motion.motionSize);
  assert.deepEqual(mail.nextDraft().image, video);
  respond = ({ body }) => {
    assert.deepEqual(body.image, video);
    const image = { ...message.image, size: video.size - 24 - video.hdrSize, pairedSize: video.size };
    return { status: 200, body: { message: { ...sent(message), image } } };
  };
  const result = await api.submit(device, mail.nextDraft());
  assert.deepEqual(result.message.image, message.image);
  mail.accepted(device, result.message);
  assert.equal(await mail.loadImage(result.message, assert.fail), 'data:video/mp4;base64,' + video.jpeg);
});

test('projected sizes select full direct, group and chunk reads only for paired media', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  const { jpeg, size, ...fields } = motionPhotoFixture();
  const incoming = { sender: 'A', recipient: account.id, id: 'pin', createdAt: 2, body: '', status: 'received',
    image: { ...fields, size: still.length, pairedSize: size } };
  respond = () => ({ status: 200, body: { ...page, messages: [incoming] } });
  const direct = await api.sync(device, 0);
  mail.applyPage(device, direct);
  const item = mail.snapshot().messages[0];
  assert.deepEqual(item.image, { ...fields, size });
  const base = still.toString('base64');
  db.prepare('INSERT INTO message_images VALUES (?,?,?)').run(item.sender, item.id, base);
  const requests = [];
  respond = ({ path, body }) => {
    requests.push([path, body]);
    return { status: 200, body: { jpeg: requests.length === 1 ? base : jpeg } };
  };
  const fetch = () => api.getMessageImage(device, item);
  await assert.rejects(mail.loadImage(item, fetch), /photo/);
  assert.equal(await mail.loadImage(item, fetch), 'data:image/jpeg;base64,' + jpeg);
  assert.equal(await mail.loadImage(item, assert.fail), 'data:image/jpeg;base64,' + jpeg);
  assert.equal(db.prepare('SELECT jpeg FROM message_images WHERE sender=? AND id=?').get(item.sender, item.id).jpeg, base);
  mail.applyDeletion(device, item);
  assert.equal(db.prepare('SELECT count(*) AS n FROM message_images').get().n, 0);
  const plain = { ...item, image: { width: 32, height: 24 } };
  await api.getMessageImage(device, plain);
  const group = 'group:g';
  await api.getMessageImage(device, { ...item, recipient: group });
  const paired = { sender: item.sender, id: item.id, paired: true };
  assert.deepEqual(requests, [
    ['/v1/image', paired], ['/v1/image', paired], ['/v1/image', { sender: item.sender, id: item.id }],
    ['/v1/groups', { action: 'image', group, ...paired }],
  ]);
  const total = 5 * 1024 ** 2;
  const image = { kind: 'video', width: 160, height: 96, size: 1024 ** 2, pairedSize: total, hdrSize: total - 1024 ** 2 - 24 };
  respond = () => ({ status: 200, body: { messages: [{ ...incoming, recipient: group, image }] } });
  const [video] = (await api.syncGroups(device, 0)).messages;
  assert.equal(video.image.size, total);
  const chunks = [];
  respond = ({ body }) => {
    chunks.push(body.largeFile);
    return { status: 200, body: { data: Buffer.alloc(1024 ** 2).toString('base64') } };
  };
  await api.saveLargeFile(device, video, noop, noop, { active: () => true, write: noop });
  assert.deepEqual(chunks, [0, 1, 2, 3, 4].map(i => ({ action: 'get', ...paired, group, offset: i * 1024 ** 2 })));
});

test('a staged large video checks home and current recipient support before reading bytes', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  const size = 4 * 1024 ** 3;
  const image = { kind: 'video', size, width: 1920, height: 1080, jpeg: '',
    localFileId: '23456789-0123-4567-8abc-0123456789ab' };
  files.registerLargeFiles({ read: assert.fail, release: noop });
  const legacy = { ...page, canSendVideos: true, canSendExtendedMedia: true, canSendLargeFiles: true };
  mail.applyPage(device, legacy);
  assert.throws(() => mail.enqueue(device, 'A', '', undefined, image), /Update your node/);
  mail.applyPage(device, { ...legacy, canSendLargeVideo: true });
  assert.throws(() => mail.enqueue(device, 'A', '', undefined, { ...image, hdrSize: 400 }));
  const draft = mail.enqueue(device, 'A', '', undefined, image);
  assert.equal(draft.image.size, size);
  assert.ok(mail.mediaAllowed('A', { largeVideo: true }));
  respond = ({ body }) => {
    assert.deepEqual(body.largeFile, { action: 'probe', peer: 'A', largeVideo: true });
    return { status: 200, body: { supported: true } };
  };
  await assert.rejects(api.submit(device, mail.nextDraft()), error => error.status === 422);
  mail.applyPage(device, legacy);
  assert.equal(mail.mediaAllowed('A', { largeVideo: true }), false);
});

test('a staged album cover preserves bytes, caption and resume position across a lost chunk acknowledgement', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  const chunk = 1024 ** 2;
  const bytes = Buffer.alloc(4 * chunk + 17, 0x73);
  Buffer.from('iVBORw0KGgoAAAANSUhEUg==', 'base64').copy(bytes);
  const localFileId = '23456789-0123-4567-8abc-0123456789ab';
  const staged = { width: 2400, height: 2300, size: bytes.length, localFileId, jpeg: '' };
  const released = [];
  const read = (offset, length) => bytes.subarray(offset, offset + length).toString('base64');
  files.registerLargeFiles({
    async read(id, offset, length) {
      assert.equal(id, localFileId);
      return read(offset, length);
    },
    async release(id) { released.push(id); },
  });
  mail.applyPage(device, { ...page, canSendExtendedMedia: true, canSendPngPhotos: true, canSendLargeFiles: true });
  const [cover, next] = mail.enqueuePhotos(device, 'A', 'Cover', undefined, [staged, photo]);
  assert.match(cover.id, /-8a20-/);
  assert.equal(next.body, '');
  assert.deepEqual(cover.image, { width: 2400, height: 2300, size: bytes.length });
  const uri = 'data:image/png;base64,' + bytes.toString('base64');
  assert.equal(await mail.loadImage(cover, assert.fail), uri);
  const actions = [];
  let offset = 3 * chunk;
  respond = ({ body }) => {
    assert.ok(!JSON.stringify(body).includes(localFileId));
    const part = body.largeFile;
    actions.push(part?.action ?? 'send');
    if (!part) {
      assert.equal(body.body, 'Cover');
      assert.deepEqual(body.image, { ...cover.image, uploadId: cover.id });
      return { status: 200, body: { message: sent(cover) } };
    }
    assert.equal(part.id, cover.id);
    if (part.action === 'put') {
      assert.equal(part.offset, offset);
      assert.equal(part.data, read(offset, chunk));
      offset += Buffer.from(part.data, 'base64').length;
      if (offset < bytes.length) throw new Error('lost acknowledgement');
    }
    return { status: 200, body: { offset } };
  };
  await assert.rejects(api.submit(device, mail.nextDraft()), /lost acknowledgement/);
  assert.deepEqual(released, []);
  mail.markFailed(cover.id, true);
  assert.deepEqual(released, []);
  mail.markFailed(cover.id, false);
  assert.deepEqual(mail.nextDraft().image, staged);
  const result = await api.submit(device, mail.nextDraft());
  mail.accepted(device, result.message);
  await setImmediate();
  assert.deepEqual(actions, ['status', 'put', 'status', 'put', 'send']);
  assert.deepEqual(released, [localFileId]);
  assert.equal(mail.nextDraft().id, next.id);
  respond = ({ body: { largeFile } }) => {
    assert.equal(largeFile.id, result.message.id);
    return { status: 200, body: { data: read(largeFile.offset, chunk) } };
  };
  assert.equal(await mail.loadImage(result.message, () => api.getMessageImage(device, result.message)), uri);
});

for (const outage of [5000, 10_500]) {
  test(`a ${outage}ms handoff during a large download retries only the interrupted chunk`, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const chunk = 1024 ** 2;
    const bytes = Buffer.concat([0, 1, 2, 3, 4, 5].map(i => Buffer.alloc(i === 5 ? 17 : chunk, i)));
    const file = { sender: 'A', recipient: 'me', id: 'f', attachment: { kind: 'file', name: 'notes.pdf', size: bytes.length } };
    const transfers = createTransfers(() => false);
    const reads = [], writes = [], outcome = [];
    const interrupted = [];
    transfers.subscribe('f', () => {
      if (Date.now() < 1000 + outage) interrupted.push(transfers.get('f')?.progress);
    });
    files.registerLargeFiles({
      async begin() { return '23456789-0123-4567-8abc-0123456789ab'; },
      async write(_, offset, data) { writes.push([offset, Buffer.from(data, 'base64')]); },
      async finish() { outcome.push('finish'); }, async abort() { outcome.push('abort'); },
    });
    respond = async ({ body: { largeFile: { offset } } }) => {
      reads.push(offset);
      // Probing a new path must not flash the old percentage between failures.
      if (offset === 4 * chunk && reads.length > 5) await new Promise(resolve => setTimeout(resolve, 200));
      if (offset === 4 * chunk && Date.now() < 1000 + outage) throw new Error('Path unavailable');
      return { status: 200, body: { data: bytes.subarray(offset, offset + chunk).toString('base64') } };
    };
    const result = transfers.track('f', observe => api.saveLargeFile(device, file, noop, observe)).catch(error => error);
    await setImmediate();
    t.mock.timers.tick(200);
    await setImmediate();
    const pending = transfers.get('f');
    for (let i = 0; i < 150 && !outcome.length; i++) {
      t.mock.timers.tick(100);
      await setImmediate();
    }
    assert.deepEqual(outcome, ['finish']);
    assert.equal(await result, undefined);
    assert.equal(pending?.progress, 'retrying');
    assert.deepEqual(interrupted, ['retrying']);
    assert.equal(transfers.pending, false);
    assert.deepEqual(reads.filter(n => n !== 4 * chunk), [0, chunk, 2 * chunk, 3 * chunk, 5 * chunk]);
    assert.deepEqual(writes.map(([offset]) => offset), [0, chunk, 2 * chunk, 3 * chunk, 4 * chunk, 5 * chunk]);
    assert.ok(Buffer.concat(writes.map(([, data]) => data)).equals(bytes));
  });
}

test('a retrying download releases its slot promptly on dismissal and never retries invalid responses', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const video = { sender: 'A', recipient: 'me', id: 'v', image: { kind: 'video', size: 6 * 1024 ** 2 } };
  for (const status of [401, 410, 503, undefined]) {
    let active = true, calls = 0, settled = false;
    const sink = { active: () => active, write: assert.fail };
    respond = () => { calls++; return { status }; };
    const done = api.saveLargeFile(device, video, noop, noop, sink).catch(() => { settled = true; });
    await setImmediate();
    assert.equal(settled, status !== 503);
    active = false;
    t.mock.timers.tick(200);
    await setImmediate();
    assert.equal(settled, true);
    await done;
    assert.equal(calls, 1);
  }
});

test('an unavailable file has a finite retry budget and cannot resume after session revocation', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const video = { sender: 'A', recipient: 'me', id: 'v', image: { kind: 'video', size: 6 * 1024 ** 2 } };
  const sink = { active: () => true, write: assert.fail };
  for (const revoke of [false, true]) {
    let session = true, calls = 0, settled = false;
    const check = () => { if (!session) throw new Error('Session expired'); };
    respond = () => { calls++; return { status: 503 }; };
    const done = api.saveLargeFile(device, video, check, noop, sink).catch(e => { settled = true; return e; });
    await setImmediate();
    if (revoke) session = false;
    for (let i = 0; i < 75 && !settled; i++) {
      t.mock.timers.tick(200);
      await setImmediate();
    }
    assert.equal(settled, true);
    assert.equal((await done).message, revoke ? 'Session expired' : 'Node request failed');
    assert.equal(calls, revoke ? 1 : 6);
  }
});

test('large group videos require an active playback sink and reject truncated chunks before writing', async () => {
  const message = { sender: 'A', recipient: 'group:g', id: 'v',
    image: { kind: 'video', width: 1920, height: 1080, size: 6 * 1024 ** 2 } };
  await assert.rejects(mail.loadImage(message, assert.fail), /play/);
  await assert.rejects(api.saveLargeFile(device, message, noop, noop), /unavailable/);
  let active = true;
  const writes = [];
  const sink = { active: () => active, write: async offset => { writes.push(offset); active = false; } };
  respond = ({ body }) => {
    assert.deepEqual(body.largeFile, { action: 'get', group: 'group:g', sender: 'A', id: 'v', offset: 0 });
    return { status: 200, body: { data: Buffer.alloc(1024 ** 2).toString('base64') } };
  };
  await assert.rejects(api.saveLargeFile(device, message, noop, noop, sink), /cancelled/);
  assert.deepEqual(writes, [0]);
  active = true;
  respond = () => ({ status: 200, body: { data: 'YQ==' } });
  await assert.rejects(api.saveLargeFile(device, message, noop, noop, sink));
  assert.deepEqual(writes, [0]);
});

test('transparent photos wait for a compatible node, then retain PNG bytes while queued and downloaded', async t => {
  await mail.remember(device);
  t.after(() => mail.forget());
  mail.applyPage(device, page);
  const png = { width: 1, height: 1,
    jpeg: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
  assert.throws(() => mail.enqueue(device, 'A', '', undefined, png), /Update your node/);
  assert.equal(mail.nextDraft(), undefined);
  mail.applyPage(device, { ...page, canSendPngPhotos: true });
  const draft = mail.enqueue(device, 'A', '', undefined, png);
  const uri = 'data:image/png;base64,' + png.jpeg;
  assert.equal(await mail.loadImage(draft, assert.fail), uri);
  assert.equal(await mail.loadImage(sent(draft), async () => ({ jpeg: png.jpeg })), uri);
  assert.equal(await mail.loadImage(sent(draft), assert.fail), uri);
});

test('a stalled photo and a waiting file preserve order in both chats while other text and incoming sync proceed', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  await mail.remember(device);
  t.after(() => { unmount?.(); return mail.forget(); });
  mail.applyPage(device, page);
  const cover = mail.enqueue(device, 'A', 'Photo', undefined, photo);
  const file = mail.enqueue(device, 'B', '', undefined, { kind: 'file', name: 'x.txt', size: 1, jpeg: 'eA==' });
  const followA = mail.enqueue(device, 'A', 'After photo');
  const followB = mail.enqueue(device, 'B', 'After file');
  const other = mail.enqueue(device, 'C', 'No attachment');
  const incoming = { id: 'in', sender: 'C', recipient: 'me', body: 'Hello', createdAt: 1010, status: 'received' };
  const stalled = Promise.withResolvers();
  const submissions = [];
  respond = ({ path, body }) => {
    if (body?.submissionId) {
      submissions.push(body.submissionId);
      if (body.submissionId === cover.id) return stalled.promise;
      const draft = [file, followA, followB, other].find(d => d.id === body.submissionId);
      return { status: 200, body: { message: sent(draft) } };
    }
    if (path === '/v1/activity') return { status: 200 };
    const messages = path === '/v1/sync?after=1' ? [incoming, { ...sent(cover), status: 'read' }] : [];
    return { status: 200, body: { ...page, cursor: 2, messages } };
  };
  useMailbox(device, assert.fail, noop, {});
  await setImmediate();
  assert.deepEqual(submissions, [cover.id, other.id]);
  assert.ok(mail.locate('C', incoming));
  assert.ok(!mail.pendingDraft(cover.id));

  // An old native callback fails after the node already confirmed this send.
  stalled.reject(new Error('Radio lost'));
  await setImmediate();
  assert.deepEqual(submissions, [cover.id, other.id, file.id, followA.id, followB.id]);
  assert.equal(mail.nextDraft(), undefined);
  const messages = mail.messageWindow('A', { before: 10, after: 0 }).messages;
  assert.deepEqual(messages.map(m => m.status), ['read', 'sent']);
});

test('an unrelated success preserves both submissions until a matching sync echo or retry', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  await mail.remember(device);
  t.after(() => { unmount?.(); return mail.forget(); });
  mail.applyPage(device, page);
  const first = mail.enqueue(device, 'A', 'First', undefined, photo);
  const second = mail.enqueue(device, 'A', 'Second');
  const attempts = [];
  respond = ({ body }) => {
    if (!body?.submissionId) return { status: 200, body: page };
    attempts.push(body.submissionId);
    const accepted = attempts.length === 2 ? first : second;
    return { status: 200, body: { message: sent(accepted) } };
  };
  useMailbox(device, assert.fail, noop, {});
  await setImmediate();
  assert.deepEqual(attempts, [first.id]);
  assert.ok(mail.pendingDraft(first.id) && mail.pendingDraft(second.id));
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.deepEqual(attempts, [first.id, first.id, second.id]);
  assert.equal(mail.nextDraft(), undefined);
});

test('a missing forward callback releases the picker without resubmitting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lost = Promise.withResolvers();
  let calls = 0;
  respond = () => { calls++; return lost.promise; };
  const result = assert.rejects(forwardMessage(device, {}), /timed out/);
  t.mock.timers.tick(17_000);
  await result;
  lost.resolve({ status: 200, body: { ok: true } });
  await setImmediate();
  assert.equal(calls, 1);
});

test('automatic speech never blocks audio delivery and lost replies retry only text with the committed ID', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  await mail.remember(device);
  t.after(() => { unmount(); return mail.forget(); });
  const sync = { ...page, supportsVoiceTranscripts: true, voiceTranscriptSharing: { enabled: null, revision: 0 } };
  mail.applyPage(device, sync);
  const voice = { kind: 'voice', durationMs: 500, size: 16044 };
  const data = Buffer.alloc(voice.size).toString('base64');
  const speech = Promise.withResolvers();
  const calls = [], clips = [];
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: sync };
    calls.push([path, body]);
    if (path === '/v1/messages/transcript-sharing') {
      sync.voiceTranscriptSharing = { enabled: true, revision: 1 };
      return { status: 200, body: sync.voiceTranscriptSharing };
    }
    if (path === '/v1/messages/image') return { status: 200, body: { message: {
      id: 'committed', sender: 'me', recipient: 'A', body: '', createdAt: Date.now(), status: 'sent',
      attachment: voice, needsVoiceTranscript: true, submissionId: body.submissionId,
    } } };
    if (path === '/v1/messages/transcript') {
      if (calls.length === 3) throw new Error('lost reply');
      return { status: 200, body: { voiceTranscript: 'paired result' } };
    }
    throw new Error('unexpected request');
  };
  const mount = () => useMailbox(device, assert.fail, noop, {}, false, undefined, undefined, {
    canTranscribeVoice: async () => true,
    transcribeVoice: wav => { clips.push(wav); return speech.promise; },
  });
  const chat = mount();
  await setImmediate();
  chat.setVoiceTranscriptSharing(true);
  chat.sendAttachment('A', '', undefined, { ...voice, jpeg: data });
  for (let i = 0; i < 4; i++) { await setImmediate(); t.mock.timers.tick(1); }
  assert.equal(mail.nextDraft(), undefined);
  assert.deepEqual(calls[0], ['/v1/messages/transcript-sharing', { enabled: true, revision: 0 }]);
  assert.equal(calls[1][0], '/v1/messages/image');
  assert.equal(calls[1][1].voiceTranscriptRevision, 1);
  assert.equal(calls.length, 2);
  assert.equal(clips.length, 1);
  assert.equal(clips[0] === data, true);
  speech.resolve('  first result  ');
  await setImmediate();
  const post = ['/v1/messages/transcript', { sender: 'me', recipient: 'A', id: 'committed', text: 'first result' }];
  assert.deepEqual(calls[2], post);
  unmount();
  t.mock.timers.tick(6_000);
  mount();
  await setImmediate();
  assert.deepEqual(calls.slice(2), [post, post]);
  assert.equal(clips.length, 1);
  assert.equal(mail.snapshot().messages.find(m => m.id === 'committed').voiceTranscript, 'paired result');
});

test('slow consent does not hold uploads or grant a group transcript retroactively', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  await mail.remember(device);
  t.after(() => { unmount(); return mail.forget(); });
  const room = 'group:me:club';
  const grant = 'f'.repeat(64);
  const sync = { ...page, supportsVoiceTranscripts: true, voiceTranscriptSharing: { enabled: null, revision: 0 } };
  mail.applyPage(device, sync);
  mail.applyGroupPage(device, {
    groups: [{ id: room, name: 'Club', group: { creator: account.id, members: [account], voiceTranscriptGrant: grant } }],
    invitations: [], messages: [], cursor: 1, more: false, unreadByPeer: {},
  });
  const consent = Promise.withResolvers();
  const sends = [];
  const clip = { kind: 'voice', durationMs: 500, size: 16044 };
  const data = { ...clip, jpeg: Buffer.alloc(clip.size).toString('base64') };
  respond = ({ path, body }) => {
    if (path.startsWith('/v1/sync?')) return { status: 200, body: sync };
    if (path === '/v1/messages/transcript-sharing') return consent.promise;
    if (path === '/v1/groups' && body.action === 'send') {
      sends.push(body);
      return { status: 200, body: { message: {
        id: 'committed-' + sends.length, sender: 'me', recipient: room, body: '', createdAt: Date.now(), status: 'sent',
        attachment: clip, submissionId: body.submissionId,
      } } };
    }
    throw new Error('unexpected request');
  };
  const chat = useMailbox(device, assert.fail, noop, {});
  await setImmediate();
  chat.setVoiceTranscriptSharing(true);
  chat.sendAttachment(room, '', undefined, data);
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  t.mock.timers.tick(1200);
  await setImmediate();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].voiceTranscriptRevision, undefined);
  assert.equal(sends[0].voiceTranscriptGrant, undefined);
  sync.voiceTranscriptSharing = { enabled: true, revision: 1 };
  consent.resolve({ status: 200, body: sync.voiceTranscriptSharing });
  await setImmediate();
  assert.equal(mail.nextVoiceTranscript(device), undefined);
  chat.sendAttachment(room, '', undefined, data);
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.equal(sends.length, 2);
  assert.equal(sends[1].voiceTranscriptRevision, 1);
  assert.equal(sends[1].voiceTranscriptGrant, grant);
});

test('an evicted upload cannot strand a freshly recorded memo offline', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  await mail.remember(device);
  t.after(() => { unmount(); return mail.forget(); });
  mail.applyPage(device, { ...page, supportsVoiceTranscripts: true, voiceTranscriptSharing: { enabled: true, revision: 1 } });
  const voice = { kind: 'voice', durationMs: 500, size: 16044 };
  const old = mail.enqueue(device, 'A', '', undefined, { ...voice, jpeg: Buffer.alloc(voice.size).toString('base64') });
  mail.accepted(device, {
    id: 'old', sender: 'me', recipient: 'A', body: '', createdAt: Date.now(), status: 'sent',
    attachment: voice, needsVoiceTranscript: true, submissionId: old.submissionId,
  });
  db.exec('DELETE FROM message_images');
  const fresh = Buffer.alloc(voice.size, 1).toString('base64');
  mail.enqueue(device, 'B', '', undefined, { ...voice, jpeg: fresh });
  const seen = [];
  respond = () => { throw new Error('offline'); };
  useMailbox(device, assert.fail, noop, {}, false, undefined, undefined, {
    canTranscribeVoice: async () => true,
    transcribeVoice: async wav => { seen.push(wav === fresh); return 'fresh'; },
  });
  await setImmediate();
  t.mock.timers.tick(0);
  await setImmediate();
  assert.deepEqual(seen, [true]);
});
