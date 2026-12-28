'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { install, appURL } = require('../electron/shell.cjs');
const { command, storage } = require('../electron/runtime.cjs');

const MiB = 1024 ** 2;
const limit = 4 * 1024 ** 3;

test('the Windows cache accepts a reassembled high-quality still without widening other SQLite bindings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-media-cache-'));
  const db = new DatabaseSync(path.join(root, 'passkey-mailbox.db'));
  db.exec('CREATE TABLE message_images(sender TEXT, id TEXT, jpeg TEXT)');
  db.close();
  const store = storage(root);
  t.after(async () => { store.close(); await fs.rm(root, { recursive: true, force: true }); });
  const index = require('../electron/statements.json').run.indexOf('INSERT OR REPLACE INTO message_images VALUES (?,?,?)');
  const photo = Buffer.alloc(8 * MiB).toString('base64');
  assert.equal(store.execute('run', index, ['sender', 'id', photo]).changes, 1);
  assert.throws(() => store.execute('run', index, ['sender', photo, 'id']));
  assert.throws(() => store.execute('run', index, ['sender', 'id', photo + 'AAAA']));
});

function bridge(root, target) {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  install(win, {
    app: { getPath: () => root },
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    dialog: { showSaveDialog: () => ({ canceled: !target, filePath: target }) },
  });
  return (op, payload) => handlers['files:' + op](event, payload);
}

test('private snapshot survives restart and saves in order without exposing partial downloads', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-original-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const size = 4 * MiB + 13;
  const parts = Array.from({ length: 5 }, (_, i) => Buffer.alloc(i === 4 ? 13 : MiB, i));
  const source = bridge(root);
  const id = await source('begin', { stage: true, size });
  const first = parts[0].toString('base64');
  await assert.rejects(source('write', { id, offset: MiB, data: first }));
  await assert.rejects(source('write', { id, offset: 0, data: 'AQ==' }));
  for (const [i, part] of parts.entries()) {
    await source('write', { id, offset: i * MiB, data: part.toString('base64') });
  }
  await source('finish', id);
  const db = new DatabaseSync(path.join(root, 'passkey-mailbox.db'));
  db.exec('CREATE TABLE queue(localFileId TEXT, failed INTEGER)');
  db.prepare('INSERT INTO queue VALUES (?,1)').run(id);
  db.close();
  const orphan = path.join(root, 'Uploads', randomUUID() + '.upload');
  const partial = path.join(root, 'Uploads', '.pepper-' + randomUUID() + '.tmp');
  await fs.writeFile(orphan, 'abandoned');
  await fs.writeFile(partial, 'partial');
  const target = path.join(root, 'movie.mp4');
  await fs.writeFile(target, 'old');
  const restored = bridge(root, target);
  const attempt = await restored('begin', { stage: true, size: limit });
  await restored('abort', attempt);
  await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
  await assert.rejects(fs.stat(partial), { code: 'ENOENT' });
  await assert.rejects(restored('begin', { stage: true, size: limit + 1 }));
  await assert.rejects(restored('read', { id: '../movie.mp4', offset: 0, length: MiB }));
  await assert.rejects(restored('read', { id, offset: MiB * 4, length: MiB }));
  await assert.rejects(restored('begin', { name: '../outside', size }));
  assert.equal(await source('begin', { name: 'movie.mp4', size }), null);
  const abandoned = await restored('begin', { name: 'movie.mp4', size });
  await restored('write', { id: abandoned, offset: 0, data: first });
  await assert.rejects(restored('finish', abandoned));
  await restored('abort', abandoned);
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  const download = await restored('begin', { name: 'movie.mp4', size });
  for (const [i, part] of parts.entries()) {
    const offset = i * MiB;
    const data = await restored('read', { id, offset, length: part.length });
    await restored('write', { id: download, offset, data });
  }
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  await restored('finish', download);
  assert.deepEqual(await fs.readFile(target), Buffer.concat(parts));
  if (process.platform === 'win32') assert.match(await fs.readFile(target + ':Zone.Identifier', 'utf8'), /ZoneId=3/);
  await restored('release', id);
  await assert.rejects(restored('read', { id, offset: 0, length: MiB }));
  assert.deepEqual(await fs.readdir(path.join(root, 'Uploads')), []);
  assert.ok(!(await fs.readdir(root)).some(name => name.endsWith('.tmp')));
});

test('a missing or malformed mailbox cannot authorize removing a private upload', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-recover-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'Uploads');
  await fs.mkdir(dir);
  const upload = path.join(dir, randomUUID() + '.upload');
  await fs.writeFile(upload, 'keep');
  async function checkStartup() {
    const files = bridge(root);
    const id = await files('begin', { stage: true, size: 5 * MiB });
    await files('abort', id);
    assert.equal(await fs.readFile(upload, 'utf8'), 'keep');
  }
  await checkStartup();
  const db = new DatabaseSync(path.join(root, 'passkey-mailbox.db'));
  db.exec("CREATE TABLE queue(localFileId TEXT); INSERT INTO queue VALUES ('invalid')");
  db.close();
  await checkStartup();
});

test('file traffic only crosses the authenticated media route in bounded chunks', () => {
  const id = randomUUID();
  const post = (body, path = '/v1/messages/image', token = 'a'.repeat(43)) =>
    command('transfer', 'b'.repeat(64), JSON.stringify({ body, path, token }), 1);
  const part = { action: 'put', id, offset: limit - MiB, size: limit, data: Buffer.alloc(MiB).toString('base64') };
  assert.equal(post({ largeFile: part }).op, 'upload');
  assert.equal(post({ largeFile: { action: 'get', id, sender: 'c'.repeat(64), offset: 0 } }).op, 'request');
  assert.equal(post({ largeFile: { action: 'status', id, size: limit } }).op, 'request');
  const message = { submissionId: id, image: { kind: 'file', uploadId: id, name: 'test.bin', size: limit } };
  assert.equal(post(message).op, 'upload');
  assert.equal(post({ ...message, action: 'send' }, '/v1/groups').op, 'upload');
  const video = { kind: 'video', width: 1920, height: 1080, size: limit, uploadId: id };
  assert.equal(post({ submissionId: id, image: video }).op, 'upload');
  assert.equal(post({ action: 'send', submissionId: id, image: video }, '/v1/groups').op, 'upload');
  for (const image of [{ ...video, size: limit + 1 }, { ...video, hdrSize: MiB }, { ...video, kind: 'gif' }]) {
    assert.throws(() => post({ submissionId: id, image }));
  }
  const probe = { largeFile: { action: 'probe', peer: 'b'.repeat(64) } };
  assert.throws(() => command('request', 'b'.repeat(64), JSON.stringify({
    body: probe, path: '/v1/messages/image', token: 'a'.repeat(43),
  })));
  assert.throws(() => post(probe));
  const request = largeFile => command('request', 'b'.repeat(64), JSON.stringify({
    body: { largeFile }, path: '/v1/messages/image', token: 'a'.repeat(43),
  }));
  const largeVideo = { action: 'probe', largeVideo: true, peer: 'c'.repeat(64) };
  const group = 'group:' + 'b'.repeat(64) + ':' + id;
  assert.equal(request(largeVideo).op, 'request');
  assert.equal(request({ action: 'probe', largeVideo: true, group }).op, 'request');
  assert.throws(() => post({ largeFile: largeVideo }));
  assert.throws(() => request({ ...largeVideo, group }));
  assert.throws(() => request({ ...largeVideo, data: 'AAAA' }));
  const jpeg = Buffer.alloc(MiB).toString('base64');
  assert.equal(post({ image: { jpeg, width: 2500, height: 1700, size: MiB } }).op, 'upload');
  assert.throws(() => post({ image: { jpeg, width: 2500, height: 1700, size: MiB + 1 } }));
  assert.throws(() => post({ image: { jpeg, width: 2500, height: 1700 } }));
  for (const kind of [undefined, 'video']) {
    const image = { kind, width: 1920, height: 1080, size: 5 * MiB, uploadId: id };
    assert.equal(post({ submissionId: id, image }).op, 'upload');
    assert.throws(() => post({ submissionId: randomUUID(), image }));
  }
  assert.throws(() => post({ largeFile: part }, '/v1/messages'));
  assert.throws(() => post({ largeFile: part }, undefined, ''));
  assert.throws(() => post({ largeFile: { ...part, size: limit + 1 } }));
  assert.throws(() => post({ largeFile: { ...part, data: part.data + 'AAAA' } }));
  assert.throws(() => post({ largeFile: { ...part, offset: 1 } }));
});
