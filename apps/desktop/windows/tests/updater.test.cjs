'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap');
const { signUpdate } = require('../scripts/sign-update.cjs');
const { checkUpdate, stageUpdate } = require('../electron/update-download.cjs');
const { installerName, verifyManifest } = require('../electron/update-manifest.cjs');
const { attach, launchUpdate } = require('../electron/updater.cjs');
const activity = require('../electron/activity.cjs');
const { appURL } = require('../electron/shell.cjs');

const { publicKey, privateKey } = generateKeyPairSync('ed25519');

async function fixture(t) {
  const cache = await mkdtemp(path.join(tmpdir(), 'pepper-updater-'));
  t.after(() => rm(cache, { recursive: true, force: true }));
  const current = '0.9.0';
  const next = require('../package.json').version;
  const old = randomBytes(512 * 1024);
  const updated = Buffer.from(old);
  updated[0] ^= 1;
  const files = new Map();
  for (const [version, contents] of [
    [current, old],
    [next, updated],
  ]) {
    const name = installerName(version);
    const file = path.join(cache, name);
    await writeFile(file, contents);
    await buildBlockMap(file, 'gzip', file + '.blockmap');
    await signUpdate(file, version, privateKey, publicKey);
    files.set(`download/v${version}/windows.json`, await readFile(path.join(cache, 'windows.json')));
    files.set(`download/v${version}/${name}.blockmap`, await readFile(file + '.blockmap'));
    files.set(`download/v${version}/${name}`, contents);
  }
  files.set('latest/download/windows.json', files.get(`download/v${next}/windows.json`));
  await writeFile(path.join(cache, 'installer.exe'), old);
  const downloads = [];
  t.mock.method(global, 'fetch', async (url, { headers }) => {
    const base = 'https://github.com/friendlyventures/pepper-windows/releases/';
    assert.ok(url.href.startsWith(base));
    const data = files.get(url.href.slice(base.length));
    assert.ok(data);
    if (url.pathname.endsWith('.exe')) downloads.push(headers.Range ?? 'full');
    if (!headers.Range) return new Response(data);
    const range = headers.Range.slice(6);
    const [start, end] = range.split('-').map(Number);
    return new Response(data.subarray(start, end + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${range}/${data.length}` },
    });
  });
  const source = { current, cache, key: publicKey, signal: new AbortController().signal };
  const check = (installed = current) => checkUpdate({ ...source, current: installed });
  const stage = async (manifest) => stageUpdate({ ...source, manifest: manifest ?? await check() });
  return { stage, check, updated, next, downloads, files };
}

test('reject tampered metadata, key substitutions, and replayed versions before downloading', async t => {
  const { stage, check, next, downloads, files } = await fixture(t);
  const manifest = JSON.parse(files.get('latest/download/windows.json'));
  // A valid signature for a different application is never a Pepper update.
  const other = Buffer.from(JSON.stringify(['com.example.other/windows-x64/nsis/v1',
    manifest.version, manifest.size, manifest.sha512, manifest.blockmapSha512]));
  const signature = sign(null, other, privateKey).toString('base64');
  assert.throws(() => verifyManifest({ ...manifest, signature }, publicKey), /signature/);
  assert.throws(() => verifyManifest(manifest, generateKeyPairSync('ed25519').publicKey));
  for (const override of [
    { version: '../2' },
    { size: 3 },
    { blockmapSha512: manifest.sha512 },
    { url: 'https://other.test' },
  ]) {
    assert.throws(() => verifyManifest({ ...manifest, ...override }, publicKey));
  }
  assert.equal(await check(next), null);
  assert.equal(await check('999.0.0'), null);
  const offered = await check();
  assert.equal(offered.version, next);
  await assert.rejects(stage({ ...offered, version: '999.0.0' }), /signature/);
  files.set('latest/download/windows.json', JSON.stringify({ ...manifest, version: '999.0.0' }));
  await assert.rejects(check(), /signature/);
  assert.deepEqual(downloads, []);
});

test('reconstruct a signed update from ranges, reuse the cache, and recheck before silent install', async t => {
  const { stage, updated, downloads } = await fixture(t);
  const ready = await stage();
  assert.deepEqual(await readFile(ready.file), updated);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^bytes=0-/);
  await stage();
  assert.equal(downloads.length, 1);
  const commands = [];
  function start(file, args) {
    commands.push([file, ...args]);
    const child = new EventEmitter();
    child.unref = () => {};
    process.nextTick(() => child.emit('spawn'));
    return child;
  }
  assert.equal(await launchUpdate(ready, () => false, start), false);
  assert.equal(await launchUpdate(ready, () => true, start), true);
  assert.equal(await launchUpdate(ready, () => true, start, false), true);
  await writeFile(ready.file, randomBytes(updated.length));
  await assert.rejects(launchUpdate(ready, () => true, start), /Invalid Windows installer/);
  assert.deepEqual(commands, [
    [ready.file, '--updated', '/S', '--force-run'],
    [ready.file, '--updated', '/S'],
  ]);
});

test('a corrupt blockmap falls back to a full verified download, never a corrupt installer', async t => {
  const { stage, next, downloads, files, updated } = await fixture(t);
  const asset = `download/v${next}/${installerName(next)}`;
  files.set(asset + '.blockmap', Buffer.from('invalid'));
  files.set(asset, randomBytes(updated.length));
  await assert.rejects(stage(), /Invalid Windows installer/);
  files.set(asset, updated);
  const ready = await stage();
  assert.deepEqual(await readFile(ready.file), updated);
  assert.deepEqual(downloads, ['full', 'full']);
});

async function offeredUpdate(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const app = Object.assign(new EventEmitter(), { getVersion: () => '1.0.0', quit: t.mock.fn() });
  const sender = Object.assign(new EventEmitter(), { mainFrame: { url: appURL }, getURL: () => appURL, send: t.mock.fn() });
  const win = Object.assign(new EventEmitter(), {
    webContents: sender, isDestroyed: () => false, isFocused: () => true, setProgressBar() {},
    isVisible: () => true, isMinimized: () => false,
  });
  const ipc = new Map();
  const ipcMain = Object.assign(new EventEmitter(), { handle: (channel, handler) => ipc.set(channel, handler) });
  const power = Object.assign(new EventEmitter(), {
    getSystemIdleState: () => 'active', getSystemIdleTime: () => 0,
  });
  const dialog = { showMessageBox: t.mock.fn(async () => ({ response: 0 })) };
  const manifest = { version: '1.0.1' };
  const source = { check: t.mock.fn(async () => manifest), stage: t.mock.fn(async () => ({ manifest })) };
  const launch = t.mock.fn(async (_update, safe) => safe());
  const tray = attach(win, { app, ipcMain, dialog }, source, launch);
  activity.install(win, tray.setForeground, { ipcMain, powerMonitor: power });
  const call = (action, arg) => ipc.get('updates:' + action)({ sender, senderFrame: sender.mainFrame }, arg);
  sender.emit('did-finish-load');
  ipcMain.emit('shell:watch-activity', { sender, senderFrame: sender.mainFrame }, true);
  await new Promise(setImmediate);
  assert.deepEqual(call('state'), { version: manifest.version, phase: 'available' });
  assert.equal(dialog.showMessageBox.mock.callCount(), 0);
  assert.equal(source.stage.mock.callCount(), 0);
  assert.equal(launch.mock.callCount(), 0);
  return { app, win, call, ipc, source, launch, tray, dialog, power };
}

test('automatic checks follow active use and catch up once on return without re-downloading', async t => {
  const { app, win, call, source, power } = await offeredUpdate(t);
  async function advance(ms, count) {
    t.mock.timers.tick(ms);
    await new Promise(setImmediate);
    assert.equal(source.check.mock.callCount(), count);
  }
  const latest = { version: '1.0.2', signature: 'new' };
  source.check.mock.mockImplementation(async () => ({ ...latest }));
  await advance(120_000, 2);
  assert.deepEqual(call('state'), { version: latest.version, phase: 'available' });
  const warnings = t.mock.method(console, 'warn', () => {});
  source.stage.mock.mockImplementationOnce(async () => { throw new Error('network'); });
  win.isFocused = () => false;
  win.emit('blur');
  win.emit('hide');
  await advance(600_000, 2);
  assert.equal(warnings.mock.callCount(), 1);
  win.isFocused = () => true;
  win.emit('focus');
  await advance(0, 3);
  win.isFocused = () => false;
  win.emit('blur');
  win.isFocused = () => true;
  win.emit('focus');
  await advance(1_000, 3);
  assert.equal(source.stage.mock.callCount(), 1);
  power.emit('lock-screen');
  power.emit('suspend');
  power.emit('resume');
  await advance(600_000, 3);
  power.emit('unlock-screen');
  await advance(0, 4);
  power.getSystemIdleState = () => 'idle';
  await advance(300_000, 4);
  power.getSystemIdleState = () => 'active';
  await advance(1_000, 5);
  app.emit('will-quit');
  await advance(120_000, 5);
});

test('foreground checks fetch only metadata and quitting never waits for a download', async t => {
  const { app, win, ipc, source, launch, tray, dialog } = await offeredUpdate(t);
  assert.throws(() => ipc.get('updates:install')({ sender: win.webContents, senderFrame: { url: appURL } }), /Untrusted/);
  await tray.checkForUpdates();
  assert.equal(source.check.mock.callCount(), 2);
  assert.deepEqual(dialog.showMessageBox.mock.calls[0].arguments[1].buttons, ['Later', 'Update and restart']);
  app.emit('will-quit');
  assert.equal(source.stage.mock.callCount(), 0);
  assert.equal(launch.mock.callCount(), 0);
});

test('background staging waits for actual quit and never reopens the app', async t => {
  const { app, win, call, source, launch } = await offeredUpdate(t);
  win.emit('blur');
  win.emit('hide');
  await new Promise(setImmediate);
  assert.equal(source.stage.mock.callCount(), 1);
  assert.equal(call('state').phase, 'ready');
  assert.equal(launch.mock.callCount(), 0);
  const event = { preventDefault: t.mock.fn() };
  app.emit('will-quit', event);
  await new Promise(setImmediate);
  assert.equal(event.preventDefault.mock.callCount(), 1);
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(launch.mock.calls[0].arguments[2], false);
  assert.equal(app.quit.mock.callCount(), 1);
});

test('a pending node update gates restart independently of draft state and pins the client offer', async t => {
  const { app, win, call, launch } = await offeredUpdate(t);
  win.emit('blur');
  await new Promise(setImmediate);
  assert.equal(call('state').phase, 'ready');
  call('node', 'waiting');
  call('busy', false);
  await call('install', '1.0.1');
  call('node', null);
  await call('install', '1.0.2');
  assert.equal(launch.mock.callCount(), 0);
  await call('install', '1.0.1');
  assert.equal(app.quit.mock.callCount(), 1);
});

test('quitting during node health checks or after rollback never applies a staged client', async t => {
  for (const gate of ['waiting', 'failed']) {
    await t.test(gate, async t => {
      const { app, win, call, launch } = await offeredUpdate(t);
      win.emit('blur');
      await new Promise(setImmediate);
      assert.equal(call('state').phase, 'ready');
      call('node', gate);
      app.emit('will-quit');
      assert.equal(launch.mock.callCount(), 0);
    });
  }
});

test('withdrawn updates cannot install on quit even if already staged', async t => {
  const { app, win, call, source, launch } = await offeredUpdate(t);
  win.isFocused = () => false;
  win.emit('blur');
  t.mock.timers.tick(120_000);
  await new Promise(setImmediate);
  assert.equal(call('state').phase, 'ready');
  source.check.mock.mockImplementationOnce(async () => null);
  win.isFocused = () => true;
  win.emit('focus');
  await new Promise(setImmediate);
  assert.equal(call('state'), null);
  win.emit('blur');
  app.emit('will-quit');
  assert.equal(source.stage.mock.callCount(), 1);
  assert.equal(launch.mock.callCount(), 0);
});

test('a click shares an in-flight download and a new draft blocks both restart and quit installation', async t => {
  const { app, win, call, source, launch } = await offeredUpdate(t);
  const download = Promise.withResolvers();
  source.stage.mock.mockImplementationOnce(() => download.promise);
  win.emit('blur');
  const click = call('install');
  call('busy', true);
  download.resolve({ manifest: { version: '1.0.1' } });
  await click;
  assert.equal(source.stage.mock.callCount(), 1);
  assert.equal(call('state').phase, 'ready');
  app.emit('will-quit');
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(launch.mock.calls[0].arguments[1](), false);
  assert.equal(app.quit.mock.callCount(), 0);
});

test('a manual restart requires a fresh draft and focus check', async t => {
  const { app, win, call, source } = await offeredUpdate(t);
  call('busy', true);
  await call('install');
  assert.equal(source.stage.mock.callCount(), 0);
  call('busy', false);
  const installing = call('install');
  assert.equal(call('state').phase, 'installing');
  const duplicate = call('install');
  win.emit('blur');
  await Promise.all([installing, duplicate]);
  assert.equal(source.stage.mock.callCount(), 1);
  assert.equal(call('state').phase, 'ready');
  const resuming = call('install');
  call('busy', true);
  await resuming;
  assert.equal(app.quit.mock.callCount(), 0);
  call('busy', false);
  await call('install');
  assert.equal(app.quit.mock.callCount(), 1);
});

test('Cancel and Escape keep the draft, explicit consent permits a single manual restart', async t => {
  const { app, call, tray, dialog, source, launch } = await offeredUpdate(t);
  call('busy', true);
  await tray.checkForUpdates();
  const prompt = dialog.showMessageBox.mock.calls[0].arguments[1];
  assert.equal(prompt.buttons[prompt.defaultId], 'Cancel');
  assert.equal(prompt.buttons[prompt.cancelId], 'Cancel');
  assert.equal(prompt.buttons[1], 'Update anyway');
  assert.equal(source.stage.mock.callCount(), 0);
  assert.equal(call('state').phase, 'available');
  dialog.showMessageBox.mock.mockImplementationOnce(async () => ({ response: 1 }));
  await Promise.all([call('install'), call('install')]);
  assert.equal(dialog.showMessageBox.mock.callCount(), 2);
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 1);
});

test('new edits invalidate consent during download and a quit never inherits consent', async t => {
  const { app, call, dialog, source, launch } = await offeredUpdate(t);
  call('busy', true);
  dialog.showMessageBox.mock.mockImplementationOnce(async () => ({ response: 1 }));
  const download = Promise.withResolvers();
  source.stage.mock.mockImplementationOnce(() => download.promise);
  const click = call('install');
  await new Promise(setImmediate);
  assert.equal(source.stage.mock.callCount(), 1);
  call('busy', true); // More typing in the same draft.
  download.resolve({ manifest: { version: '1.0.1' } });
  await click;
  assert.equal(call('state').phase, 'ready');
  await call('install');
  assert.equal(dialog.showMessageBox.mock.callCount(), 2);
  app.emit('will-quit');
  assert.equal(launch.mock.callCount(), 1);
  assert.equal(app.quit.mock.callCount(), 0);
});

test('consent never bypasses a new node update or a focus loss while confirming', async t => {
  const { win, call, source, dialog } = await offeredUpdate(t);
  call('busy', true);
  dialog.showMessageBox.mock.mockImplementation(async () => ({ response: 1 }));
  const click = call('install');
  call('node', 'waiting');
  await click;
  call('node', null);
  const retry = call('install');
  win.isFocused = () => false;
  await retry;
  assert.equal(source.stage.mock.callCount(), 0);
  assert.equal(call('state').phase, 'available');
});

test('download failure permits retry without starting an installer or quitting', async t => {
  const { app, call, source, launch } = await offeredUpdate(t);
  source.stage.mock.mockImplementationOnce(async () => { throw new Error('network'); });
  await call('install');
  assert.equal(launch.mock.callCount(), 0);
  assert.equal(call('state').phase, 'available');
  assert.equal(app.quit.mock.callCount(), 0);
  await call('install');
  assert.equal(app.quit.mock.callCount(), 1);
});

test('node metadata uses only the fixed public endpoint and cannot supply an installer', async t => {
  const { call, source } = await offeredUpdate(t);
  const node = { node: '0.27.0', version: '4.5.6' };
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://updates.peppermessenger.com/releases');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    return Response.json(node);
  });
  assert.deepEqual(await call('releases', 'https://example.invalid'), node);
  assert.equal(call('state').version, '1.0.1');
  assert.equal(source.stage.mock.callCount(), 0);
});
