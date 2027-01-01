const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { appURL, install } = require('../electron/shell.cjs');
const { command } = require('../electron/runtime.cjs');

test('extended photos require the measured size and staged videos bind to their submission', () => {
  const send = image => command('transfer', 'a'.repeat(64), JSON.stringify({
    path: '/v1/messages/image', token: 'b'.repeat(43), body: { submissionId: 'one', image },
  }), 1);
  const photo = { size: 600_000, jpeg: Buffer.alloc(600_000).toString('base64') };
  assert.equal(send(photo).op, 'upload');
  assert.throws(() => send({ ...photo, size: 500_000 }));
  const video = { kind: 'video', size: 9 * 1024 * 1024, uploadId: 'one' };
  assert.equal(send(video).op, 'upload');
  assert.throws(() => send({ ...video, uploadId: 'another' }));
  assert.throws(() => send({ ...video, kind: undefined }));
});

test('a forward is authenticated metadata, never a second media transfer', () => {
  const endpoint = 'a'.repeat(64);
  const token = 'b'.repeat(43);
  const path = '/v1/forward';
  const body = { source: 'sender', recipient: 'me', message: { sender: 'sender', id: 'photo' } };
  const payload = JSON.stringify({ path, body, token });
  assert.equal(command('request', endpoint, payload).payload, payload);
  assert.throws(() => command('request', endpoint, JSON.stringify({ path, body })));
  assert.throws(() => command('transfer', endpoint, payload, 1));
});

test('file preview hints are authenticated requests, never original transfers', () => {
  const endpoint = 'a'.repeat(64);
  const frame = { path: '/v1/file-preview', body: { sender: 'sender', id: 'doc' } };
  const payload = JSON.stringify({ ...frame, token: 'b'.repeat(43) });
  assert.equal(command('request', endpoint, payload).payload, payload);
  assert.throws(() => command('request', endpoint, JSON.stringify(frame)));
  assert.throws(() => command('transfer', endpoint, payload, 1));
});

test('transfer counters stay local to media requests', () => {
  const endpoint = 'a'.repeat(64);
  const token = 'b'.repeat(43);
  const image = { jpeg: 'QUJD' };
  for (const [path, body] of [
    ['/v1/image', {}], ['/v1/messages/image', { image }],
    ['/v1/groups', { action: 'image' }], ['/v1/groups', { action: 'send', image }],
  ]) {
    const payload = JSON.stringify({ path, token, body });
    assert.deepEqual(command('transfer', endpoint, payload, 3),
      { op: body.image ? 'upload' : 'request', endpoint, payload, transferId: 3 });
  }
  assert.throws(() => command('transfer', endpoint, JSON.stringify({
    path: '/v1/groups', token, body: { action: 'sync' },
  }), 3));
  for (const op of ['progress', 'route', 'cancel']) {
    assert.deepEqual(command(op, '', '', 3), { op, payload: '', transferId: 3 });
    assert.throws(() => command(op, '', '', 2 ** 53));
    assert.throws(() => command(op, endpoint, '', 3));
    assert.throws(() => command(op, '', token, 3));
  }
});

test('large attachments are accepted only on media send routes', () => {
  const jpeg = Buffer.alloc(700_000).toString('base64');
  const send = (path, kind, action = 'send') => command('request', 'a'.repeat(64), JSON.stringify({
    path, token: 'b'.repeat(43), body: { action, image: { kind, jpeg } },
  }));
  assert.doesNotThrow(() => send('/v1/messages/image', 'file'));
  assert.doesNotThrow(() => send('/v1/groups', 'voice'));
  assert.throws(() => send('/v1/groups', 'file', 'sync'));
  assert.throws(() => send('/v1/messages/image', undefined));
  assert.throws(() => send('/v1/messages', 'voice'));
});

test('a drive without security labels requires explicit consent, other write errors fail closed',
  { skip: process.platform !== 'win32' }, async t => {
    const page = { mainFrame: { url: appURL } };
    const win = { webContents: page, isDestroyed: () => false };
    const event = { sender: page, senderFrame: page.mainFrame };
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-label-'));
    t.after(() => fs.rm(folder, { recursive: true, force: true }));
    const filePath = path.join(folder, 'chosen.bin');
    await fs.writeFile(filePath, 'original');
    const handlers = {};
    let prompts = 0;
    install(win, {
      ipcMain: { handle(channel, action) { handlers[channel] = action; } },
      dialog: {
        showSaveDialog() { return { canceled: false, filePath }; },
        showMessageBox(_win, options) {
          assert.equal(options.defaultId, 0);
          return { response: prompts++ };
        },
      },
    });
    let code = 'EACCES';
    t.mock.method(fs, 'writeFile', async target => {
      assert.match(target, /:Zone\.Identifier$/);
      throw Object.assign(new Error(), { code });
    });
    const save = () => handlers['shell:save-file'](event, { name: 'input.bin', jpeg: 'AP8=' });
    await assert.rejects(save(), /Could not save/);
    assert.equal(prompts, 0);
    code = 'ENOTSUP';
    await save();
    assert.equal(await fs.readFile(filePath, 'utf8'), 'original');
    await save();
    assert.equal(prompts, 2);
    assert.deepEqual(await fs.readFile(filePath), Buffer.from([0, 255]));
    assert.deepEqual(await fs.readdir(folder), ['chosen.bin']);
  });

test('Save As only writes bounded bytes to the file chosen in the native dialog', async t => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-save-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const filePath = path.join(folder, 'chosen.bin');
  const request = { name: 'input.bin', jpeg: 'AP8=', filePath: path.join(folder, 'ignored.bin') };
  const handlers = {};
  let count = 0;
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    dialog: { showSaveDialog() { return { canceled: ++count === 1, filePath }; } },
  });
  const save = handlers['shell:save-file'];
  assert.throws(() => save({ ...event, senderFrame: null }, request), /Untrusted/);
  for (const name of ['../escape', 'x.txt:stream', 'CON.bin', 'CONIN$', 'conout$.txt',
    'file\u202Etxt.exe', 'bad\u2028name', 'bad\u2029name', 'bad\ufffdname']) {
    await assert.rejects(save(event, { ...request, name }), /Invalid file/);
  }
  await assert.rejects(save(event, { ...request, jpeg: 'A'.repeat(5_592_408) }), /Invalid file/);
  assert.equal(count, 0);
  await save(event, request);
  assert.deepEqual(await fs.readdir(folder), []);
  await save(event, request);
  assert.deepEqual(await fs.readdir(folder), ['chosen.bin']);
  assert.deepEqual(await fs.readFile(filePath), Buffer.from([0, 255]));
  if (process.platform === 'win32') {
    assert.match(await fs.readFile(filePath + ':Zone.Identifier', 'utf8'), /^ZoneId=3$/m);
  }
});

test('transcript endpoints accept only authenticated metadata', () => {
  const endpoint = 'a'.repeat(64);
  for (const path of ['/v1/messages/transcript', '/v1/messages/transcript-sharing']) {
    const frame = { path, body: { revision: 1 } };
    const payload = JSON.stringify({ ...frame, token: 'b'.repeat(43) });
    assert.equal(command('request', endpoint, payload).payload, payload);
    assert.throws(() => command('request', endpoint, JSON.stringify(frame)));
    assert.throws(() => command('transfer', endpoint, payload, 1));
  }
});
