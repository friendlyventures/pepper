'use strict';

const path = require('node:path');
const { appIcon, isTrusted, appURL } = require('./shell.cjs');
const { protect, detachedURL } = require('./content.cjs');

function point(value) {
  return Number.isFinite(value?.latitude) && Math.abs(value.latitude) <= 90 &&
    Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;
}

function fromMap(event, entry) {
  if (!entry || entry.win.isDestroyed()) return false;
  const page = entry.win.webContents;
  return event.sender === page && event.senderFrame === page.mainFrame && event.senderFrame?.url === detachedURL;
}

// Keep the old map until its replacement is ready. The new window is hidden
// and receives no location until the owner has committed the current message.
function install(owner, { app, BrowserWindow, ipcMain, powerMonitor, shell } = require('electron'),
  watchLock = process.platform === 'linux' ? require('./linux-lock.cjs').watch : undefined) {
  let locked = false;
  let suspended = false;
  let current;
  let opening;
  const page = owner.webContents;
  function closeAll() {
    opening?.win.destroy();
    current?.win.destroy();
  }
  ipcMain.handle('map:open', (event, id, size, camera) => {
    if (locked || suspended || !isTrusted(event, owner) || !Number.isSafeInteger(id) || id < 1 ||
        ![size?.width, size?.height, size?.minWidth, size?.minHeight]
          .every(n => Number.isInteger(n) && n >= 300 && n <= 1200)) return false;
    if (camera && (!point(camera) || !Number.isFinite(camera.distance) || camera.distance <= 0 || camera.distance > 1e9))
      return false;
    opening?.win.destroy();
    const win = new BrowserWindow({
      title: 'Map · Pepper', show: false, icon: appIcon(app),
      width: size.width, height: size.height, minWidth: size.minWidth, minHeight: size.minHeight,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        webSecurity: true, devTools: !app.isPackaged, preload: path.join(__dirname, 'map-preload.cjs'),
      },
    });
    return new Promise(resolve => {
      const child = win.webContents;
      const timeout = setTimeout(() => win.destroy(), 10_000);
      const entry = opening = { id, win, camera, resolve, timeout };
      const unwatch = watchLock?.(app.isPackaged, () => win.destroy());
      win.once('closed', () => {
        clearTimeout(timeout);
        unwatch?.();
        if (opening === entry) opening = undefined;
        if (current === entry) current = undefined;
        resolve(false);
        if (!page.isDestroyed() && page.getURL() === appURL) page.send('map:closed', id);
      });
      protect(child, detachedURL);
      child.once('render-process-gone', () => win.destroy());
      child.on('before-input-event', (e, key) => {
        if (key.type !== 'keyDown' || key.isComposing || key.alt || key.shift || key.isAutoRepeat) return;
        if (key.key === 'Escape' || (key.control || key.meta) && key.key.toLowerCase() === 'w') {
          e.preventDefault();
          win.close();
        }
      });
      void win.loadURL(detachedURL).catch(() => { if (!win.isDestroyed()) win.destroy(); });
    });
  });
  function ready(event) {
    if (fromMap(event, opening)) {
      opening.ready = true;
      opening.resolve(true);
    }
  }
  function update(event, id, scene) {
    if (!isTrusted(event, owner) || !point(scene?.point)) return;
    const first = opening?.id === id && opening?.ready;
    if (first) {
      current?.win.destroy();
      current = opening;
      opening = undefined;
      clearTimeout(current.timeout);
    }
    // The OS may have closed the hidden window between its ready event
    // and React subscribing to close notifications.
    if (!current || current.id !== id) {
      page.send('map:closed', id);
      return;
    }
    current.pin = { latitude: scene.point.latitude, longitude: scene.point.longitude };
    current.win.webContents.send('map:scene', scene, current.camera);
    if (first) current.win.show();
  }
  function close(event, id) {
    if (!isTrusted(event, owner)) return;
    if (current?.id === id) current?.win.destroy();
    if (opening?.id === id) opening?.win.destroy();
  }
  function focus(event, id) {
    if (!isTrusted(event, owner) || !current || current.id !== id) return;
    if (current.win.isMinimized()) current.win.restore();
    current.win.show();
  }
  // Do not expose the account preload or accept a URL from this renderer.
  ipcMain.handle('map:external', async event => {
    if (!fromMap(event, current)) return false;
    const { latitude, longitude } = current.pin;
    const pin = encodeURIComponent(latitude.toFixed(6) + ',' + longitude.toFixed(6));
    try {
      await shell.openExternal('https://maps.apple.com/?ll=' + pin + '&q=Location');
      return true;
    } catch {
      // The OS error can include the location URL.
      return false;
    }
  });
  const handlers = { 'map:ready': ready, 'map:update': update, 'map:close': close, 'map:focus': focus };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.on(name, handler);
  const power = {
    'lock-screen': () => { locked = true; closeAll(); },
    'unlock-screen': () => { locked = false; },
    suspend: () => { suspended = true; closeAll(); },
    resume: () => { suspended = false; },
  };
  for (const [name, handler] of Object.entries(power)) powerMonitor.on(name, handler);
  owner.on('close', closeAll);
  page.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) closeAll();
  });
  page.on('render-process-gone', closeAll);
  owner.once('closed', () => {
    closeAll();
    for (const [name, handler] of Object.entries(power)) powerMonitor.off(name, handler);
    for (const [name, handler] of Object.entries(handlers)) ipcMain.off(name, handler);
    ipcMain.removeHandler('map:open');
    ipcMain.removeHandler('map:external');
  });
}

module.exports = { install };
