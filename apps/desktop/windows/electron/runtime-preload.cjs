const { ipcRenderer } = require('electron');
const catalog = require('./statements.json');

function sync(operation, ...args) {
  const result = ipcRenderer.sendSync('runtime:storage', operation, ...args);
  if (!result || result.error) throw new Error('Unable to access local storage.');
  return result.value;
}

function statement(kind, sql, args = []) {
  const index = catalog[kind].indexOf(sql);
  if (index < 0) throw new Error('Unknown mailbox statement.');
  return sync(kind, index, args);
}

module.exports = {
  uses24HourClock: () => ipcRenderer.sendSync('runtime:clock') ?? undefined,
  exec: sql => statement('exec', sql),
  run: (sql, args) => statement('run', sql, args),
  rows: (sql, args) => statement('rows', sql, args),
  readSecret: key => sync('readSecret', key),
  writeSecret: (key, value) => sync('writeSecret', key, value),
  deleteSecret: key => sync('deleteSecret', key),
  request: (endpoint, payload) => ipcRenderer.invoke('runtime:transport', 'request', endpoint, payload),
  transfer: (endpoint, payload, id) => ipcRenderer.invoke('runtime:transport', 'transfer', endpoint, payload, id),
  transferProgress: id => ipcRenderer.invoke('runtime:transport', 'progress', '', '', id),
  transferRoute: id => ipcRenderer.invoke('runtime:transport', 'route', '', '', id),
  cancelTransfer: id => ipcRenderer.invoke('runtime:transport', 'cancel', '', '', id),
  wake: (endpoint, token, revision) => ipcRenderer.invoke('runtime:transport', 'wake', endpoint, token, revision),
  preview: url => ipcRenderer.invoke('runtime:transport', 'preview', '', url),
  passkeyProviders: async () => (await ipcRenderer.invoke('runtime:passkey', 'providers')).value,
  passkey: (action, nodeId, options, providerId) => ipcRenderer.invoke('runtime:passkey', action, nodeId, options, providerId),
};
