const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { appURL, isTrusted, textMenu, externalURL, invitation, decodePhoto, install } = require('../electron/shell.cjs');

const transparentStrip = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAALQAAAADCAYAAAA6AiX/AAAAGElEQVR4XmMYBaNgFIyCUTAKRsEooD0AAAhzAAF6tJkjAAAAAElFTkSuQmCC', 'base64');

test('privileged IPC requires the bundled document in this window’s top frame', () => {
  const frame = { url: appURL };
  const page = { mainFrame: frame };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: frame };
  assert.ok(isTrusted(event, win));
  assert.ok(!isTrusted({ ...event, sender: { ...page } }, win));
  assert.ok(!isTrusted({ ...event, senderFrame: { ...frame } }, win));
  assert.ok(!isTrusted({ ...event, senderFrame: null }, win));
  frame.url = appURL + '.example.test';
  assert.ok(!isTrusted(event, win));
});

test('native suggestions replace the clicked spelling range only in the original editor', () => {
  const frame = { url: appURL };
  const replacements = [];
  const page = { mainFrame: frame, replaceMisspelling: word => replacements.push(word) };
  const win = { webContents: page, isDestroyed: () => false };
  const params = {
    frame, isEditable: true, formControlType: 'text-area', misspelledWord: 'mispelled',
    dictionarySuggestions: ['misspelled', 'misspell'], editFlags: { canUndo: true, canCut: false },
  };
  const items = textMenu(win, params);
  assert.deepEqual(items.slice(0, 2).map(item => item.label), params.dictionarySuggestions);
  assert.equal(items.find(item => item.role === 'undo').enabled, true);
  assert.equal(items.find(item => item.role === 'cut').enabled, false);
  items[1].click();
  page.mainFrame = { url: appURL };
  items[0].click();
  assert.deepEqual(replacements, ['misspell']);
  assert.deepEqual(textMenu(win, params), []);
});

test('right click keeps transcript actions separate from editable text', () => {
  const frame = { url: appURL };
  const win = { webContents: { mainFrame: frame }, isDestroyed: () => false };
  const params = { frame, editFlags: { canCopy: true, canPaste: true } };
  assert.deepEqual(textMenu(win, params), []);
  assert.deepEqual(textMenu(win, { ...params, selectionText: 'selected' }), [{ role: 'copy' }]);
  const editor = textMenu(win, { ...params, isEditable: true });
  assert.ok(editor.some(item => item.role === 'paste' && item.enabled));
  const password = textMenu(win, { ...params, isEditable: true, formControlType: 'input-password',
    misspelledWord: 'secret', dictionarySuggestions: ['secrets'] });
  assert.ok(!password.some(item => item.click || (item.role === 'copy' && item.enabled)));
});

test('only a local regular source file can be attached from disk', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper-source-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'README');
  await fs.writeFile(file, Buffer.from([0, 255]));
  const page = { mainFrame: { url: appURL } };
  const event = { sender: page, senderFrame: page.mainFrame };
  let check;
  install({ webContents: page, isDestroyed: () => false }, {
    ipcMain: { handle(channel, action) { if (channel === 'shell:regular-file') check = action; } },
  });
  assert.throws(() => check({ ...event, senderFrame: null }, file), /Untrusted/);
  assert.equal(await check(event, file), true);
  for (const source of [undefined, 'README', folder, file + '\0', 'https://example.com/document']) {
    assert.equal(await check(event, source), false);
  }
  if (process.platform !== 'win32') {
    const link = path.join(folder, 'link');
    await fs.symlink(file, link);
    assert.equal(await check(event, link), false);
  }
});

test('paste prefers raw GIF bytes to a flattened PNG and restricts native clipboard access', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  const gif = 'electron application/osclipboard;format="GIF"';
  let blob = new Blob(['GIF89a', 'frames']);
  const item = {
    types: ['text/plain', 'image/png', 'electron application/osclipboard;format="FileNameW"', gif],
    getType(type) { assert.equal(type, gif); return blob; },
  };
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    clipboard: { async read() { return [item]; } },
  });
  const paste = handlers['shell:paste-clip'];
  assert.throws(() => paste({ ...event, senderFrame: null }), /Untrusted/);
  assert.deepEqual(await paste(event), { type: 'image/gif', bytes: new Uint8Array(await blob.arrayBuffer()) });
  blob = new Blob(['not a GIF']);
  assert.equal(await paste(event), null);
  blob = { size: 21 * 1024 * 1024 };
  assert.deepEqual(await paste(event), { tooLarge: true });
  const png = 'electron application/osclipboard;format="PNG"';
  item.types = ['image/png', png];
  item.getType = type => { assert.equal(type, png); return blob; };
  blob = new Blob([transparentStrip]);
  assert.deepEqual(await paste(event), { type: 'image/png', bytes: new Uint8Array(await blob.arrayBuffer()) });
  blob = new Blob(['not PNG']);
  assert.equal(await paste(event), null);
});

test('incoming invitation arguments and outbound browser URLs use separate allowlists', () => {
  const node = 'pepper://connect?node=' + 'a'.repeat(64);
  const web = 'https://peppermessenger.com/download';
  assert.equal(invitation(['Pepper.exe', '--', node]), node);
  for (const host of ['connect', 'contact', 'invite', 'pair']) {
    const url = 'pepper://' + host + '?example=123';
    assert.equal(invitation([url.replace('?', '/?')]), url);
  }
  assert.equal(invitation([web, 'pepper://settings', 'pepper://node', 'pepper://bot',
    'pepper://connect.attacker.com?node=abc', 'other://connect?node=abc', node + '" --flag']), undefined);
  assert.equal(externalURL(web), web);
  for (const input of [node, 'javascript:alert()', 'file:///C:/app.exe', 'https://user@example.org',
    'https://example.org\n--flag', 'https:\\\\example.org', 'https://[', ['https://example.org']]) {
    assert.equal(externalURL(input), null);
  }
});

test('a labeled link opens only the validated destination after native confirmation', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  let open, response = 0;
  const opened = [];
  install(win, {
    ipcMain: { handle(channel, action) { if (channel === 'shell:open') open = action; } },
    dialog: { async showMessageBox(parent, options) {
      assert.equal(parent, win);
      assert.equal(options.message, 'Open example.org?');
      assert.equal(options.detail, 'https://example.org/path');
      assert.equal(options.buttons[options.defaultId], 'Open');
      assert.equal(options.cancelId, 0);
      return { response };
    } },
    shell: { async openExternal(url) {
      if (url.startsWith('https://maps.apple.com/')) throw new Error('Cannot open ' + url);
      opened.push(url);
    } },
  });
  const link = { confirm: 'https://example.org/path' };
  await assert.rejects(open(event, { confirm: 'file:///secret' }), /Invalid web address/);
  await open(event, link);
  assert.deepEqual(opened, []);
  response = 1;
  await open(event, link);
  await open(event, 'https://example.org/plain');
  assert.deepEqual(opened, [link.confirm, 'https://example.org/plain']);
  // An OS failure must not include the pin in the Electron IPC error.
  await assert.rejects(open(event, 'https://maps.apple.com/?ll=51.5,0'), { message: 'Could not open the link' });
});

test('only the viewer window can request the fixed photo menu, with no renderer-supplied actions', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false, getContentSize: () => [320, 500] };
  const point = { x: 230, y: 64 };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  let choice;
  const labels = ['Copy', 'Save As…'];
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    Menu: { buildFromTemplate(items) {
      assert.deepEqual(items.map(item => item.label), labels);
      return { popup(options) {
        assert.equal(options.window, win);
        assert.deepEqual({ x: options.x, y: options.y }, point);
        items[choice]?.click();
        options.callback();
      } };
    } },
  });
  const open = handlers['shell:photo-menu'];
  assert.throws(() => open({ ...event, senderFrame: { url: appURL } }), /Untrusted/);
  assert.throws(() => open(event, { label: 'Open', role: 'paste' }), /Unexpected/);
  assert.throws(() => open(event, { x: 321, y: 0 }), /Unexpected/);
  assert.equal(await open(event, point), null);
  choice = 0;
  assert.equal(await open(event, point), 'copy');
  choice = 1;
  assert.equal(await open(event, point), 'save');
  choice = 0;
  labels.unshift('Reply');
  assert.equal(await open(event, { ...point, reply: true }), 'reply');
  labels.splice(1, 0, 'Show in Chat');
  choice = 1;
  assert.equal(await open(event, { ...point, reply: true, showInChat: true }), 'showInChat');
  labels.shift();
  choice = 0;
  assert.equal(await open(event, { ...point, showInChat: true }), 'showInChat');
});

test('pin, timestamp and news menus require an explicit choice in a trusted, in-window menu', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false, getContentSize: () => [320, 500] };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  const labels = [];
  let choose = false;
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    Menu: { buildFromTemplate(items) {
      labels.push(...items.map(item => item.label));
      return { popup({ callback }) {
        if (choose) items[0].click();
        callback();
      } };
    } },
  });
  for (const [channel, flag] of [['shell:pin-menu', 'pinned'], ['shell:times-menu', 'visible']]) {
    const open = handlers[channel];
    const point = { x: 20, y: 80, [flag]: false };
    assert.throws(() => open({ ...event, senderFrame: null }, point), /Untrusted/);
    assert.equal(await open(event, { ...point, [flag]: 'invalid' }), false);
    assert.equal(await open(event, { ...point, y: 700 }), false);
    choose = false;
    assert.equal(await open(event, point), false);
    choose = true;
    assert.equal(await open(event, { ...point, [flag]: true }), true);
  }
  const news = handlers['shell:news-menu'];
  const point = { x: 280, y: 72 };
  assert.throws(() => news({ ...event, senderFrame: null }, point), /Untrusted/);
  assert.equal(await news(event, { ...point, x: 321 }), false);
  choose = false;
  assert.equal(await news(event, point), false);
  choose = true;
  assert.equal(await news(event, point), true);
  const shared = handlers['shell:shared-media-menu'];
  assert.equal(await shared(event, point), true);
  choose = false;
  assert.equal(await shared(event, point), false);
  assert.deepEqual(labels, ['Pin chat', 'Unpin chat', 'Show Times', 'Hide Times', 'Unsubscribe', 'Unsubscribe', 'Show in Chat', 'Show in Chat']);
});

test('a mute choice, pin and dismissal are distinct even for the first duration', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false, getContentSize: () => [320, 500] };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  let pick;
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    Menu: { buildFromTemplate(items) {
      return { popup({ callback }) { pick?.(items); callback(); } };
    } },
  });
  const menu = mutes => handlers['shell:pin-menu'](event, { pinned: true, x: 10, y: 10, mutes });
  const durations = ['Mute for 1 hour', 'Mute forever'];
  assert.equal(await menu(durations), false);
  pick = items => items[0].click();
  assert.equal(await menu([{ role: 'quit' }]), false);
  assert.equal(await menu(durations), true);
  pick = items => items[1].submenu[0].click();
  assert.equal(await menu(durations), 0);
  pick = items => items[1].submenu[1].click();
  assert.equal(await menu(durations), 1);
  pick = items => items[1].click();
  assert.equal(await menu(['Unmute']), 0);
});

test('bot and search menus expose only validated choices and never act on dismissal', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false, getContentSize: () => [320, 500] };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  let rows, selected;
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    Menu: { buildFromTemplate(items) {
      rows = items.map(item => item.label);
      return { popup({ callback }) {
        items.find(item => item.label === selected)?.click();
        callback();
      } };
    } },
  });
  const menu = handlers['shell:choice-menu'];
  const point = { x: 60, y: 42, labels: ['Read & save', 'Subscriptions'] };
  assert.throws(() => menu({ ...event, senderFrame: null }, point), /Untrusted/);
  for (const labels of [[], ['One\nTwo'], [{ role: 'quit' }], ['é'.repeat(129)], Array(9).fill('x')]) {
    assert.equal(await menu(event, { ...point, labels }), null);
  }
  assert.equal(await menu(event, { ...point, x: 333 }), null);
  assert.equal(rows, undefined);
  assert.equal(await menu(event, point), null);
  assert.deepEqual(rows, ['Read && save', 'Subscriptions']);
  selected = 'Subscriptions';
  assert.equal(await menu(event, point), 1);
  const open = handlers['shell:search-menu'];
  const request = { x: 12, y: 24, options: { copy: true, copyLink: true, reply: true,
    edit: 'yes', delete: true, select: true } };
  assert.equal(await open(event, { ...request, x: -1 }), null);
  assert.equal(await open(event, request), null);
  assert.deepEqual(rows, ['Reply', 'Copy link', 'Copy text', 'Select']);
  selected = 'Copy link';
  assert.equal(await open(event, request), 'copyLink');
  selected = 'Edit caption';
  assert.equal(await open(event, { ...request, options: { edit: true, caption: true } }), 'edit');
});

test('photo copy writes only a decoded, in-bounds image from the trusted frame', async () => {
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  const uri = 'data:image/jpeg;base64,/9j/2Q==';
  const writes = [];
  const handlers = {};
  let width = 0;
  const image = { isEmpty: () => !width, getSize: () => ({ width, height: 32 }), toPNG: () => Buffer.from('pixels') };
  install(win, {
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    nativeImage: { createFromBuffer(bytes) {
      assert.deepEqual(bytes, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return image;
    } },
    ClipboardItem: class { constructor(data) { this.data = data; } },
    clipboard: { async write(items) { writes.push(...items); } },
  });
  const copy = handlers['shell:copy-photo'];
  assert.throws(() => copy({ ...event, senderFrame: null }, uri), /Untrusted/);
  assert.throws(() => copy(event, 'file:///photo.jpg'), /unavailable/);
  assert.throws(() => copy(event, uri), /Invalid photo/);
  width = 2561;
  assert.throws(() => copy(event, uri), /Invalid photo/);
  assert.equal(writes.length, 0);
  width = 2560;
  await copy(event, uri);
  assert.equal(writes.length, 1);
  const png = writes[0].data['image/png'];
  assert.equal(png.type, 'image/png');
  assert.equal(await png.text(), 'pixels');
});

test('copy and save keep viewer JPEGs bounded', () => {
  const uri = 'data:image/jpeg;base64,/9j/2Q==';
  assert.deepEqual(decodePhoto(uri), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  assert.equal(decodePhoto('file:///photo.jpg'), null);
  assert.equal(decodePhoto(uri + 'garbage'), null);
  assert.equal(decodePhoto(uri.slice(0, -4)), null);
  assert.equal(decodePhoto(uri.replace('/9j/', '/9j/' + 'A'.repeat(12 * 1024 * 1024))), null);
});

test('the viewer accepts portraits and rectangular chat PNGs within the photo limits', () => {
  const prefix = 'data:image/png;base64,';
  assert.deepEqual(decodePhoto(prefix + transparentStrip.toString('base64')), transparentStrip);
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAH0lEQVR4Ae3BAQEAAACCoP6vdkjAAAAAAAAAAACAGwEkMAABf+uwUQAAAABJRU5ErkJggg==', 'base64');
  assert.deepEqual(decodePhoto(prefix + photo.toString('base64')), photo);
  assert.equal(decodePhoto('data:image/jpeg;base64,' + photo.toString('base64')), null);
  assert.equal(decodePhoto(prefix + photo.subarray(0, -1).toString('base64')), null);
  const extended = Buffer.concat([photo.subarray(0, 33), Buffer.alloc(384 * 1024), photo.subarray(33)]);
  assert.deepEqual(decodePhoto(prefix + extended.toString('base64')), extended);
  const oversized = Buffer.concat([photo.subarray(0, 33), Buffer.alloc(8 * 1024 * 1024), photo.subarray(33)]);
  assert.equal(decodePhoto(prefix + oversized.toString('base64')), null);
  for (const offset of [16, 20]) {
    const invalid = Buffer.from(photo);
    for (const dimension of [0, 2561]) {
      invalid.writeUInt32BE(dimension, offset);
      assert.equal(decodePhoto(prefix + invalid.toString('base64')), null);
    }
  }
});

test('video copy stages only the original MP4 and removes failed clipboard writes', async t => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'pepper clips '));
  t.after(() => fs.rm(profile, { recursive: true, force: true }));
  const page = { mainFrame: { url: appURL } };
  const win = { webContents: page, isDestroyed: () => false };
  const event = { sender: page, senderFrame: page.mainFrame };
  const handlers = {};
  let copied;
  let reject = false;
  install(win, {
    app: { getPath: () => profile },
    ipcMain: { handle(channel, action) { handlers[channel] = action; } },
    ClipboardItem: class { constructor(data) { this.data = data; } },
    clipboard: { async write([item]) {
      if (reject) throw new Error('Busy');
      assert.deepEqual(Object.keys(item.data), ['text/uri-list']);
      copied = new URL(item.data['text/uri-list']);
    } },
  });
  const copy = handlers['shell:copy-clip'];
  const bytes = Buffer.from('\0\0\0\x18ftypisom\0\0\0\x08avcC\0\0\0\x10mdat\0\xff', 'latin1');
  const uri = 'data:video/mp4;base64,' + bytes.toString('base64');
  assert.throws(() => copy({ ...event, senderFrame: null }, { uri, kind: 'gif' }), /Untrusted/);
  await assert.rejects(copy(event, { uri, kind: '../video' }), /Invalid video/);
  for (const invalid of ['file:///local.mp4', uri + '!', 'data:video/mp4;base64,/9j/2Q==']) {
    await assert.rejects(copy(event, { uri: invalid, kind: 'video' }), /Invalid video/);
  }
  for (const kind of ['gif', 'video']) {
    await copy(event, { kind, uri });
    assert.match(copied.pathname, kind === 'gif' ? /\/Pepper-GIF-.*\.mp4$/ : /\/Pepper-Video-.*\.mp4$/);
    assert.deepEqual(await fs.readFile(copied), bytes);
  }
  const large = Buffer.concat([bytes, Buffer.alloc(4 * 1024 * 1024)]);
  await copy(event, { uri: new Uint8Array(large).buffer, kind: 'video' });
  assert.deepEqual(await fs.readFile(copied), large);
  await assert.rejects(copy(event, { uri: new ArrayBuffer(16), kind: 'video' }), /Invalid video/);
  reject = true;
  await assert.rejects(copy(event, { uri, kind: 'video' }), /Could not copy video/);
  assert.equal((await fs.readdir(new URL('.', copied))).length, 3);
});
