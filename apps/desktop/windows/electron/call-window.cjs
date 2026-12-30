'use strict';

const path = require('node:path');
const { appIcon, appURL } = require('./shell.cjs');
const { protect, callURL, serve } = require('./content.cjs');

// Give the toolbar no access to the account renderer's web storage.
let partition;
function controls(session) {
  if (partition) return partition;
  partition = session.fromPartition('pepper-viewer', { cache: false });
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_page, _permission, done) => done(false));
  partition.on('will-download', event => event.preventDefault());
  partition.protocol.handle('pepper-app', request =>
    request.url === callURL || request.url.startsWith('pepper-app://local/assets/')
      ? serve(request, path.join(__dirname, '../dist'))
      : new Response(null, { status: 404 }));
  return partition;
}

// A separate native frame, never a child of the account renderer. Only the
// authenticated media session can attach or renew the received picture.
function open(owner, id, options, initial, place, clear, electron = require('electron')) {
  const { app, BrowserWindow } = electron;
  const { width, height, fullscreen, grace } = options;
  if (!Number.isInteger(width) || width < 360 || width > 960 ||
      !Number.isInteger(height) || height < 240 || height > 688 ||
      !Number.isInteger(grace) || grace < 0 || grace > 2000 || typeof fullscreen !== 'boolean') return;
  const win = new BrowserWindow({
    width, height, minWidth: 360, minHeight: 240, useContentSize: true, show: false,
    backgroundColor: '#101013', title: 'Pepper', icon: appIcon(app), autoHideMenuBar: true,
    webPreferences: {
      session: controls(electron.session), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      webSecurity: true, devTools: !app.isPackaged, preload: path.join(__dirname, 'call-preload.cjs'),
    },
  });
  const page = win.webContents;
  const source = owner.webContents;
  let current = initial;
  let ready = false;
  let closed = false;
  let returning = true;
  let gap;
  let finish;
  const opened = new Promise(resolve => { finish = resolve; });
  const timeout = setTimeout(() => close(), 8000);
  const trusted = event => !closed && event.sender === page && event.senderFrame === page.mainFrame &&
    event.senderFrame?.url === callURL;
  function close(restore = true) {
    if (closed) return;
    returning = restore;
    win.destroy();
  }
  function lost() { close(false); }
  function publish() {
    if (!ready || closed || page.isDestroyed()) return;
    const { remote, remoteWidth, remoteHeight } = current;
    win.setTitle(remote === 'screen' ? 'Shared screen - Pepper' : 'Video call - Pepper');
    page.send('viewer:state', { source: remote, width: remoteWidth ?? 0, height: remoteHeight ?? 0,
      fullscreen: win.isFullScreen(), pinned: win.isAlwaysOnTop() });
  }
  function action(key) {
    if (!ready || closed) return;
    if (key === 'close') close();
    if (key === 'fullscreen') win.setFullScreen(!win.isFullScreen());
    if (key === 'pin') {
      win.setAlwaysOnTop(!win.isAlwaysOnTop());
      publish();
    }
  }
  win.setMenu(null);
  if (!fullscreen) win.setAlwaysOnTop(true);
  protect(page, callURL);
  win.once('closed', () => {
    closed = true;
    clearTimeout(gap);
    clearTimeout(timeout);
    owner.off('closed', lost);
    source.off('render-process-gone', lost);
    source.off('did-start-navigation', navigate);
    clear();
    finish(false);
    if (ready && returning && !owner.isDestroyed() && !source.isDestroyed() && source.getURL() === appURL)
      source.send('viewer:closed', id);
  });
  function navigate(details) {
    if (details.isMainFrame && !details.isSameDocument) lost();
  }
  owner.once('closed', lost);
  source.once('render-process-gone', lost);
  source.on('did-start-navigation', navigate);
  page.once('render-process-gone', () => close());
  page.on('before-input-event', (event, key) => {
    if (key.type !== 'keyDown' || key.isComposing || key.isAutoRepeat) return;
    if (key.key === 'Escape' || key.key === 'F11' || ((key.control || key.meta) && key.key.toLowerCase() === 'w')) {
      event.preventDefault();
      action(key.key === 'F11' || (key.key === 'Escape' && win.isFullScreen()) ? 'fullscreen' : 'close');
    }
  });
  win.on('enter-full-screen', publish);
  win.on('leave-full-screen', publish);
  win.on('minimize', () => place(null));
  win.on('restore', publish);
  page.ipc.on('viewer:ready', event => {
    if (!trusted(event) || ready) return;
    clearTimeout(timeout);
    ready = true;
    publish();
    win.show();
    if (fullscreen) win.setFullScreen(true);
    finish(true);
  });
  page.ipc.on('viewer:action', (event, key) => {
    if (trusted(event)) action(key);
  });
  page.ipc.on('viewer:scene', (event, rect) => {
    if (!trusted(event) || !ready) return;
    if (current.remote === 'off' || !win.isVisible() || win.isMinimized()) return place(null);
    place(win, rect);
  });
  void win.loadURL(callURL).catch(() => close());
  return {
    opened, close,
    update(next) {
      const changed = next.remote !== current.remote;
      if (!changed && next.remoteWidth === current.remoteWidth && next.remoteHeight === current.remoteHeight) return;
      current = next;
      if (changed) {
        clearTimeout(gap);
        place(null);
        if (next.remote === 'off') gap = setTimeout(() => close(false), grace);
      }
      publish();
    },
  };
}
module.exports = { open };
