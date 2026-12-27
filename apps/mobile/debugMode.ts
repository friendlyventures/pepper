import { useSyncExternalStore } from 'react';

import { readDebugMode, writeDebugMode } from './mailbox';

let enabled = readDebugMode();
const listeners = new Set<() => void>();

export function debugModeEnabled() {
  return enabled;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setDebugMode(value: boolean) {
  if (value === enabled) return;
  writeDebugMode(value);
  enabled = value;
  for (const listener of listeners) listener();
}

export function useDebugMode() {
  return useSyncExternalStore(subscribe, debugModeEnabled);
}
