'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Dedicated window only. Its embedded, cross-origin map has no bridge.
contextBridge.exposeInMainWorld('pepperMap', {
  start(receive) {
    ipcRenderer.on('map:scene', (_event, scene, camera) => receive(scene, camera));
    ipcRenderer.send('map:ready');
  },
  openExternal: () => navigator.userActivation.isActive
    ? ipcRenderer.invoke('map:external') : Promise.resolve(false),
});
