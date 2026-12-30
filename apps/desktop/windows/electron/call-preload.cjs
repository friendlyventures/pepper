'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, fn) {
  const listener = (_event, ...args) => fn(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.off(channel, listener);
}

// This window has no account, call commands, handles or pixel access.
contextBridge.exposeInMainWorld('callViewer', {
  ready: () => ipcRenderer.send('viewer:ready'),
  listen: fn => listen('viewer:state', fn),
  onPan: fn => listen('picture:pan', fn),
  action: action => ipcRenderer.send('viewer:action', action),
  scene: rect => ipcRenderer.send('viewer:scene', rect),
});
