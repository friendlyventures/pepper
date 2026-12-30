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

const capabilities = ['win32', 'linux'].includes(process.platform) && ipcRenderer.sendSync('runtime:voice-ready');
const voice = capabilities.mode ?? capabilities;
const group = (id, op, value, detail) => ipcRenderer.invoke('runtime:voice', 'group', id, { op, value, detail });
let visualReady = false;
let cameraReady = false;
let screenReady = false;
let cameraQuality = process.platform === 'win32' ? 'auto' : undefined;
if (voice === 'visual') ipcRenderer.on('runtime:visual-ready', (_, ready, camera, screen = process.platform === 'win32') => {
  visualReady = ready === true;
  cameraReady = visualReady && camera === true;
  screenReady = visualReady && screen === true;
});
module.exports = {
  ...(voice && {
    voice: {
      voicePermission: async () => navigator.userActivation.isActive && ipcRenderer.invoke('runtime:voice', 'permission'),
      ...(capabilities.group === true && {
        groupVoiceSupported: true,
        groupOpen: id => ipcRenderer.invoke('runtime:voice', 'groupOpen', id),
        groupLease: (id, ms) => group(id, 'lease', ms),
        groupOffer: (id, slot, edge, caller) => group(id, 'offer', slot, {edge, caller}),
        groupConnect: (id, slot, edge, offer) => group(id, 'connect', slot, {edge, offer}),
        groupAdmit: (id, first, second, muted) => group(id, 'admit', {first, second, muted}),
        groupRevoke: (id, slot, edge) => group(id, 'revoke', slot, {edge}),
        groupAlive: (id, slot, edge) => group(id, 'alive', slot, {edge}),
        groupMute: (id, muted) => group(id, 'mute', muted),
        groupClose: id => ipcRenderer.invoke('runtime:voice', 'groupClose', id),
      }),
      voiceOpen: (id, caller) => ipcRenderer.invoke('runtime:voice', 'open', id, caller),
      ...(voice === 'visual' && {
        voiceVisualReady: () => visualReady,
        voiceCameraReady: () => cameraReady,
        voiceScreenReady: () => screenReady,
        voiceMediaPermission: async () => navigator.userActivation.isActive &&
          ipcRenderer.invoke('runtime:voice', 'mediaPermission'),
        voiceOpenMedia: (id, caller) => ipcRenderer.invoke('runtime:voice', 'openMedia', id, caller),
        voiceAdoptVisual: async (id, event) => visualReady && event === '' &&
          ipcRenderer.invoke('runtime:voice', 'adoptVisual', id, event),
        // Revocation remains available after capability loss.
        voiceDetachVisual: async (id, event) => event === '' &&
          ipcRenderer.invoke('runtime:voice', 'detachVisual', id, event),
        // The device preference cannot grant capture or start a call. Carry
        // the current choice on the next normal visual status request.
        ...(process.platform === 'win32' && {
          voiceCameraQuality: async mode => {
            if (!['auto', 'save', 'hd'].includes(mode)) return false;
            cameraQuality = mode;
            return true;
          },
        }),
        voiceVisualStatus: id => cameraQuality
          ? ipcRenderer.invoke('runtime:voice', 'visualStatus', id, cameraQuality)
          : ipcRenderer.invoke('runtime:voice', 'visualStatus', id),
        voiceCamera: (id, enabled) => ipcRenderer.invoke('runtime:voice', 'camera', id, enabled, navigator.userActivation.isActive),
        // Only a fresh in-call click can authorize the next source. The
        // main process verifies the current track before preserving intent.
        voiceCameraIntent(id) {
          if (!cameraReady || !navigator.userActivation.isActive) return false;
          void ipcRenderer.invoke('runtime:voice', 'cameraIntent', id).catch(() => {});
          return true;
        },
        voiceScreenIntent(id) {
          if (!screenReady || !navigator.userActivation.isActive) return false;
          void ipcRenderer.invoke('runtime:voice', 'screenIntent', id).catch(() => {});
          return true;
        },
        voiceScreen: (id, enabled) => ipcRenderer.invoke('runtime:voice', 'screen', id, enabled),
      }),
      ...((voice === 'audio' || voice === 'visual') && {
        voiceTone: (id, cue) => ipcRenderer.invoke('runtime:voice', 'tone', id, cue),
        voiceAudioRoute: id => ipcRenderer.invoke('runtime:voice', 'route', id),
        voiceChooseAudioRoute: async id => navigator.userActivation.isActive && ipcRenderer.invoke('runtime:voice', 'choose', id),
      }),
      ...(['home', 'audio', 'visual'].includes(voice) && {
        voiceHome: (id, json) => typeof json === 'string' && json.length <= 4096 && !json.includes('\0')
          ? ipcRenderer.invoke('runtime:voice', 'home', id, json) : Promise.resolve(''),
      }),
      ...(['observation', 'home', 'audio', 'visual'].includes(voice) && {
        voiceProbe: (id, paired, home) => ipcRenderer.invoke('runtime:voice', 'probe', id, paired, home),
        voiceConfirm: (id, paired, report) => ipcRenderer.invoke('runtime:voice', 'confirm', id, paired, report),
        voiceConnectObserved: (id, offer, muted) => ipcRenderer.invoke('runtime:voice', 'connectObserved', id, offer, muted),
      }),
      voiceConnect: (id, offer, muted) => ipcRenderer.invoke('runtime:voice', 'connect', id, offer, muted),
      voiceMute: (id, muted) => ipcRenderer.invoke('runtime:voice', 'mute', id, muted),
      voiceAlive: id => ipcRenderer.invoke('runtime:voice', 'alive', id),
      voiceClose: id => ipcRenderer.invoke('runtime:voice', 'close', id),
    },
  }),
  uses24HourClock: () => ipcRenderer.sendSync('runtime:clock') ?? undefined,
  exec: sql => statement('exec', sql),
  run: (sql, args) => statement('run', sql, args),
  rows: (sql, args) => statement('rows', sql, args),
  credentialsAvailable: () => sync('credentialsAvailable'),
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
