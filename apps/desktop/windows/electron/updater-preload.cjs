'use strict';

const { ipcRenderer } = require('electron');

module.exports = {
  getVersion: () => ipcRenderer.invoke('updates:version'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  setUpdateBusy: busy => ipcRenderer.invoke('updates:busy', busy),
  setNodeUpdateGate: gate => ipcRenderer.invoke('updates:node', gate),
  releases: () => ipcRenderer.invoke('updates:releases'),
  install: version => ipcRenderer.invoke('updates:install', version),
  onUpdate(listener) {
    let live = true;
    let received = false;
    const changed = (_event, state) => {
      received = true;
      listener(state);
    };
    ipcRenderer.on('updates:changed', changed);
    ipcRenderer.invoke('updates:state').then(state => {
      if (live && !received) listener(state);
    }).catch(() => {});
    return () => {
      live = false;
      ipcRenderer.removeListener('updates:changed', changed);
    };
  },
};
