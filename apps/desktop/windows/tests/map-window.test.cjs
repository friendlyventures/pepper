'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { appURL } = require('../electron/shell.cjs');
const { detachedURL } = require('../electron/content.cjs');
const { install } = require('../electron/map-window.cjs');

test('only the current Pepper window may give a live pin to an isolated, ready map', async t => {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  ipcMain.removeHandler = name => handlers.delete(name);
  const powerMonitor = new EventEmitter();
  const windows = [], links = [];
  class Window extends EventEmitter {
    constructor() {
      super();
      const page = this.webContents = new EventEmitter();
      page.mainFrame = { url: appURL };
      page.getURL = () => page.mainFrame.url;
      page.isDestroyed = () => this.closed;
      page.setWindowOpenHandler = () => {};
      page.send = (...args) => this.latest = args;
      this.sender = { sender: page, senderFrame: page.mainFrame };
      windows.push(this);
    }
    async loadURL(url) { assert.equal(url, detachedURL); this.webContents.mainFrame.url = url; }
    isDestroyed() { return this.closed; }
    destroy() { this.closed = true; this.emit('closed'); }
    show() { this.shown = true; }
  }
  const owner = new Window();
  install(owner, { app: {}, BrowserWindow: Window, ipcMain, powerMonitor,
    shell: { openExternal(url) {
      if (links.length) throw new Error(url);
      links.push(url);
    } } }, null);
  t.after(() => owner.destroy());
  const size = { width: 640, height: 560, minWidth: 320, minHeight: 340 };
  const open = handlers.get('map:open');
  const external = handlers.get('map:external');
  const update = (id, sender = owner.sender) => ipcMain.emit('map:update', sender, id, { point: { latitude: 51, longitude: 0 } });
  const iframe = { ...owner.sender, senderFrame: { url: 'https://maps.peppermessenger.com/' } };
  assert.equal(await open(iframe, 1, size), false);
  const pending = open(owner.sender, 1, size);
  const first = windows.at(-1);
  ipcMain.emit('map:ready', owner.sender);
  update(1);
  assert.equal(first.latest, undefined);
  ipcMain.emit('map:ready', first.sender);
  assert.equal(await pending, true);
  update(1, iframe);
  assert.equal(first.shown, undefined);
  update(1);
  assert.equal(first.shown, true);
  assert.equal(await external(iframe), false);
  assert.equal(await external(first.sender), true);
  assert.equal(await external(first.sender), false); // OS errors can contain the URL.
  assert.deepEqual(links, ['https://maps.apple.com/?ll=51.000000%2C0.000000&q=Location']);

  const replace = open(owner.sender, 2, size);
  const second = windows.at(-1);
  assert.equal(first.closed, undefined);
  ipcMain.emit('map:ready', second.sender);
  assert.equal(await replace, true);
  update(2);
  assert.equal(first.closed, true);
  assert.equal(await external(first.sender), false);
  ipcMain.emit('map:close', owner.sender, 1);
  assert.equal(second.closed, undefined);

  const last = open(owner.sender, 3, size);
  powerMonitor.emit('lock-screen');
  ipcMain.emit('map:ready', windows.at(-1).sender);
  assert.equal(await last, false);
  assert.equal(second.closed, true);
  assert.equal(await open(owner.sender, 4, size), false);
  update(2);
  assert.deepEqual(owner.latest, ['map:closed', 2]);
});
