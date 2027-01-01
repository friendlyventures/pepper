'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const confirmLink = require('./link-activation.cjs').linkActivation(window);
function openLink(channel, value) {
  const open = () => ipcRenderer.invoke(channel, value);
  return typeof value === 'string' ? open() : confirmLink(open);
}

ipcRenderer.on('runtime:resume', () => window.dispatchEvent(new Event('pepper-resume')));
if (process.platform === 'linux') ipcRenderer.on('picture:pan', (_event, type, x, y) => {
  document.dispatchEvent(new CustomEvent('pepper-picture-pan', { detail: { type, x, y } }));
});
if (process.platform === 'linux') ipcRenderer.on('picture:preview', (_event, type, x, y) => {
  document.dispatchEvent(new CustomEvent('pepper-preview-pan', { detail: { type, x, y } }));
});
window.addEventListener('online', event => {
  if (event.isTrusted) ipcRenderer.send('runtime:online');
});

// Chromium reports visible even in the tray when background throttling is
// disabled for sync. Let CSS and looping previews follow the native window.
ipcRenderer.on('shell:visibility', (_event, visible) => {
  document.documentElement?.toggleAttribute('data-window-hidden', !visible);
  document.dispatchEvent(new Event('pepper-window-visibility'));
});

// Only allow the composer to request the original representation while the
// user is actually pasting. A script-dispatched paste cannot grant access.
let paste;
window.addEventListener('paste', event => {
  if (event.isTrusted && event.target.matches?.('textarea[data-media-paste]')) paste = event;
}, true);
window.addEventListener('paste', () => { paste = undefined; });

// Capture a cold-start invitation even if React hasn't mounted yet.
const pending = [];
const listeners = new Set();
ipcRenderer.on('shell:invitation', (_event, url) => {
  if (!listeners.size && pending.length < 8) pending.push(url);
  else for (const listener of listeners) listener(url);
});

const runtime = require('./runtime-preload.cjs');
contextBridge.exposeInMainWorld('pepper', {
  runtime,
  notifications: require('./notifications-preload.cjs'),
  updater: require('./updater-preload.cjs'),
  shell: {
    isLinux: process.platform === 'linux',
    mapWindow: {
      open: (id, size, camera) => navigator.userActivation.isActive
        ? ipcRenderer.invoke('map:open', id, size, camera) : Promise.resolve(false),
      update: (id, scene) => ipcRenderer.send('map:update', id, scene),
      close: id => ipcRenderer.send('map:close', id),
      focus: id => ipcRenderer.send('map:focus', id),
      onClose(listener) {
        const closed = (_event, id) => listener(id);
        ipcRenderer.on('map:closed', closed);
        return () => ipcRenderer.off('map:closed', closed);
      },
    },
    ...(runtime.voice?.voiceVisualReady && {
      callWindow: {
        open: (id, options) => navigator.userActivation.isActive
          ? ipcRenderer.invoke('runtime:voice', 'viewer', id, options).catch(() => false) : Promise.resolve(false),
        close: id => ipcRenderer.invoke('runtime:voice', 'viewer', id, null).catch(() => false),
        onClose(listener) {
          const closed = (_event, id) => listener(id);
          ipcRenderer.on('viewer:closed', closed);
          return () => ipcRenderer.off('viewer:closed', closed);
        },
      },
      setCallScene: (id, rect) => ipcRenderer.invoke('runtime:voice', 'scene', id, rect).catch(() => false),
    }),
    // Only Chromium's granted File can supply the path. Keep it inside the
    // isolated preload and main process. In-memory files have no path.
    async isRegularFile(file) {
      const source = webUtils.getPathForFile(file);
      return !source || ipcRenderer.invoke('shell:regular-file', source);
    },
    shareBridge: {
      stage: (action, id, name, data, offset, size) =>
        ipcRenderer.invoke('shell:share-stage', { action, id, name, data, offset, size }),
      present: (id, text) => ipcRenderer.invoke('shell:share-present', { id, text }),
    },
    largeFiles: {
      stage: size => ipcRenderer.invoke('files:begin', { size, stage: true }),
      read: (id, offset, length) => ipcRenderer.invoke('files:read', { id, offset, length }),
      release: id => ipcRenderer.invoke('files:release', id),
      begin: (name, size) => ipcRenderer.invoke('files:begin', { name, size }),
      write: (id, offset, data) => ipcRenderer.invoke('files:write', { id, offset, data }),
      finish: id => ipcRenderer.invoke('files:finish', id),
      abort: id => ipcRenderer.invoke('files:abort', id),
    },
    onActivity(listener) {
      const change = (_event, state) => listener(state);
      ipcRenderer.on('shell:activity', change);
      ipcRenderer.send('shell:watch-activity', true);
      return () => {
        ipcRenderer.removeListener('shell:activity', change);
        if (!ipcRenderer.listenerCount('shell:activity')) ipcRenderer.send('shell:watch-activity', false);
      };
    },
    pastedClip() {
      const current = paste;
      paste = undefined;
      return current?.eventPhase ? ipcRenderer.invoke('shell:paste-clip') : null;
    },
    setDark: dark => ipcRenderer.invoke('shell:dark', dark),
    copyPhoto: uri => ipcRenderer.invoke('shell:copy-photo', uri),
    copyClip: (uri, kind) => ipcRenderer.invoke('shell:copy-clip', { uri, kind }),
    savePhoto: uri => ipcRenderer.invoke('shell:save-photo', uri),
    saveFile: (name, jpeg) => ipcRenderer.invoke('shell:save-file', { name, jpeg }),
    openDocumentWith: (name, data) => ipcRenderer.invoke('shell:open-document-with', { name, data }),
    photoMenu: (x, y, reply, showInChat, canCopy) => ipcRenderer.invoke('shell:photo-menu', { x, y, reply, showInChat, canCopy }),
    choiceMenu: (x, y, labels) => ipcRenderer.invoke('shell:choice-menu', { x, y, labels }),
    searchMenu: (x, y, options) => ipcRenderer.invoke('shell:search-menu', { x, y, options }),
    sharedMediaMenu: (x, y) => ipcRenderer.invoke('shell:shared-media-menu', { x, y }),
    pinMenu: (pinned, x, y, mutes) => ipcRenderer.invoke('shell:pin-menu', { pinned, x, y, mutes }),
    timesMenu: (visible, x, y) => ipcRenderer.invoke('shell:times-menu', { visible, x, y }),
    newsMenu: (x, y) => ipcRenderer.invoke('shell:news-menu', { x, y }),
    openExternal: url => openLink('shell:open', url),
    openInAppBrowser: url => navigator.userActivation.isActive
      ? openLink('shell:browse', url) : Promise.reject(new Error('User action required')),
    onOpenURL(listener) {
      listeners.add(listener);
      for (const url of pending.splice(0)) listener(url);
      return () => listeners.delete(listener);
    },
  },
});
