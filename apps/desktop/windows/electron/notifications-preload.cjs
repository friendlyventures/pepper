'use strict';
const { ipcRenderer } = require('electron');

module.exports = {
  updates: snapshot => ipcRenderer.invoke('notifications:updates', snapshot),
  requests: snapshot => ipcRenderer.invoke('notifications:requests', snapshot),
  sync: snapshot => ipcRenderer.invoke('notifications:sync', snapshot),
  show: message => ipcRenderer.invoke('notifications:show', message),
  onReply(listener) {
    const respond = async (_event, message) => {
      let queued = false;
      try {
        queued = await listener(message);
      } catch { /* A failed outbox write must be reported to the main process. */ }
      await ipcRenderer.invoke('notifications:reply-result', { id: message.id, queued });
    };
    ipcRenderer.on('notifications:reply', respond);
    return () => ipcRenderer.removeListener('notifications:reply', respond);
  },
  onOpen(listener) {
    const open = (_event, peer) => listener(peer);
    ipcRenderer.on('notifications:open', open);
    return () => ipcRenderer.removeListener('notifications:open', open);
  },
};
