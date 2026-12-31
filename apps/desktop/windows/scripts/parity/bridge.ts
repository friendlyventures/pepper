// Installed before any product import. No preload, real accounts or networking.
import { version } from '../../package.json';
const noop = () => {};
const subscribe = () => noop;
const unavailable = async () => { throw new Error('Offline screenshot fixture'); };
localStorage.clear();
Object.assign(window, {
  pepper: {
    runtime: {
      uses24HourClock: () => true, exec: noop, rows: () => [], run: () => ({ changes: 0 }),
      readSecret: () => null, writeSecret: noop, deleteSecret: noop,
      request: unavailable, transfer: unavailable, preview: unavailable, passkey: unavailable,
      passkeyProviders: async () => undefined,
    },
    shell: {
      isRegularFile: async (file: File) => file instanceof File,
      shareBridge: null, largeFiles: null, onActivity: subscribe, onOpenURL: subscribe,
      pastedClip: () => null, setDark: async () => {}, openExternal: unavailable,
    },
    notifications: { onOpen: subscribe, onReply: subscribe, updates: async () => {}, requests: async () => {} },
    updater: {
      getVersion: async () => version, setUpdateBusy: async () => {},
      checkForUpdates: async () => {}, onUpdate: subscribe, releases: async () => [],
    },
  },
});
