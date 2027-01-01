import { useSyncExternalStore } from 'react';

import { readInAppBrowser, writeInAppBrowser } from './mailbox';

// Browser choice follows this device’s installed apps and sign-in sessions.
let enabled = readInAppBrowser();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function inAppBrowserEnabled() {
  return enabled;
}

function setInAppBrowser(value: boolean) {
  if (value === enabled) return;
  writeInAppBrowser(value);
  enabled = value;
  for (const listener of listeners) listener();
}

export function useBrowserPreference() {
  const value = useSyncExternalStore(subscribe, inAppBrowserEnabled);
  return {
    title: 'In-app browser',
    detail: 'Open web links in Pepper. Turn off to use this device’s default browser.',
    value,
    onValueChange: setInAppBrowser,
  };
}
