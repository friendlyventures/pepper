'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createRequire } = require('node:module');
const { readFileSync } = require('node:fs');
const { setImmediate: next } = require('node:timers/promises');
const vm = require('node:vm');
const { appURL } = require('../electron/shell.cjs');

function fixture(platform) {
  const prompts = [], handlers = new Map();
  const app = { getPath: () => '.', getVersion: () => '1.0' };
  const ipcMain = Object.assign(new EventEmitter(), {
    handle: (name, handler) => handlers.set(name, handler),
    removeHandler: name => handlers.delete(name),
  });
  const dialog = {
    showMessageBoxSync: () => 0,
    showMessageBox: () => new Promise(resolve => prompts.push(response => resolve({ response }))),
  };
  const electron = { app, dialog, ipcMain, powerMonitor: new EventEmitter() };
  const voice = {
    active: true, reset() { voice.active = false; }, hide() {},
    tray() { voice.reset(); }, background() {},
  };
  const webContents = Object.assign(new EventEmitter(), { mainFrame: { url: appURL } });
  let destroyed = false;
  const win = Object.assign(new EventEmitter(), {
    webContents, isDestroyed: () => destroyed, hookWindowMessage() {},
    close() {
      const event = { preventDefault() { event.defaultPrevented = true; } };
      win.emit('close', event);
      if (!event.defaultPrevented) {
        destroyed = true;
        win.emit('closed');
      }
    },
  });
  function load(name) {
    const filename = require.resolve('../electron/' + name + '.cjs');
    const real = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(readFileSync(filename, 'utf8'), {
      process: { platform, argv: [], env: {} }, module, __dirname, setTimeout, clearTimeout, AbortController,
      require: id => id === 'electron' ? electron : id === './voice.cjs'
        ? { createVoice: () => voice, audioControls() {} } : real(id),
    });
    return module.exports;
  }
  load('updater').attach(win, electron, null);
  load('runtime').install(win, null, { mode: 'visual' });
  const pending = value => handlers.get('updates:busy')({ sender: webContents, senderFrame: webContents.mainFrame }, value);
  return { win, voice, pending, prompts };
}

test('keeping a staged attachment open preserves the Linux call until quit is confirmed', async () => {
  const { win, voice, pending, prompts } = fixture('linux');
  pending(true);
  win.close();
  win.close();
  assert.ok(voice.active);
  assert.equal(prompts.length, 1);
  prompts.shift()(0);
  await next();
  assert.ok(voice.active);
  assert.ok(!win.isDestroyed());
  win.close();
  pending(false);
  pending(true);
  prompts.shift()(1);
  await next();
  assert.ok(voice.active, 'approval cannot discard newer work');
  win.close();
  prompts.shift()(1);
  await next();
  assert.ok(win.isDestroyed());
  assert.equal(voice.active, false);
  assert.equal(prompts.length, 0);
});

test('Windows close to tray still releases the call while leaving the window alive', () => {
  const { win, voice } = fixture('win32');
  win.on('close', event => event.preventDefault());
  win.close();
  assert.ok(!win.isDestroyed());
  assert.equal(voice.active, false);
});
