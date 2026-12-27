'use strict';
const { appURL, isTrusted } = require('./shell.cjs');

const idleSeconds = 30;

// The renderer stays unthrottled for sync, even when hidden in the tray.
// Publish visibility separately. A visible window may be idle or blurred.
function install(win, onForeground, { ipcMain, powerMonitor } = require('electron')) {
  const page = win.webContents;
  let locked = false;
  let suspended = false;
  let watching = false;
  let last;
  let lastVisible;
  let timer;

  function refresh() {
    clearTimeout(timer);
    if (win.isDestroyed() || page.getURL() !== appURL) return;
    const visible = !locked && !suspended && win.isVisible() && !win.isMinimized();
    if (visible !== lastVisible) {
      lastVisible = visible;
      page.send('shell:visibility', visible);
    }
    if (!watching) {
      // Before sign-in there's no idle observer. Only check on foreground.
      onForeground(visible && win.isFocused(), false);
      return;
    }
    let activity = 'inactive';
    if (visible) {
      if (!win.isFocused()) {
        activity = 'blurred';
      } else {
        const active = powerMonitor.getSystemIdleState(idleSeconds) === 'active';
        if (active) activity = 'focused';
        // Sleep until the earliest possible idle transition. Only poll for
        // resumed input while this window still has focus.
        const delay = active ? Math.max(1, idleSeconds - powerMonitor.getSystemIdleTime()) * 1000 : 900;
        timer = setTimeout(refresh, delay);
      }
    }
    if (activity !== last) {
      last = activity;
      onForeground(activity === 'focused', true);
      page.send('shell:activity', activity);
    }
  }

  function watch(event, enabled) {
    if (!isTrusted(event, win) || typeof enabled !== 'boolean') return;
    watching = enabled;
    last = undefined;
    refresh();
  }
  ipcMain.on('shell:watch-activity', watch);
  page.on('did-finish-load', () => {
    lastVisible = undefined;
    refresh();
  });
  for (const name of ['show', 'hide', 'restore', 'minimize', 'focus', 'blur']) win.on(name, refresh);
  const power = {
    'lock-screen': () => { locked = true; refresh(); },
    'unlock-screen': () => { locked = false; refresh(); },
    suspend: () => { suspended = true; refresh(); },
    resume: () => { suspended = false; refresh(); },
  };
  for (const [name, handler] of Object.entries(power)) powerMonitor.on(name, handler);
  win.once('closed', () => {
    clearTimeout(timer);
    onForeground(false, false);
    ipcMain.off('shell:watch-activity', watch);
    for (const [name, handler] of Object.entries(power)) powerMonitor.off(name, handler);
  });
}

module.exports = { install };
