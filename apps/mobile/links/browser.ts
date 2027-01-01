import { useSyncExternalStore } from 'react';

// Opening a link must not depend on whether a preview could be fetched.
// Validate again at activation, including shared media and bot links.
function webURL(value: string) {
  if (typeof value !== 'string' || value.length > 8192 || !/^https?:\/\/[^/?#@%]+(?:[/?#]|$)/i.test(value) ||
      /[\s\\"\p{Cc}\p{Cf}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url;
  } catch { /* Malformed web address. */ }
}

// Preserve OS handoffs for invitations, setup, locations and app stores.
function systemLink({ hostname, pathname }: URL) {
  if (hostname === 'peppermessenger.com') {
    return /^\/(?:contact|connect|invite|pair|bot|setup|download)(?:\/|$)/i.test(pathname);
  }
  if (hostname === 'www.openstreetmap.org' || hostname === 'openstreetmap.org') return true;
  if (hostname === 'apps.apple.com' || hostname === 'testflight.apple.com' || hostname === 'play.google.com' ||
      hostname === 'maps.apple.com' || hostname === 'maps.google.com' || hostname === 'maps.app.goo.gl') return true;
  return ['www.google.com', 'google.com', 'goo.gl'].includes(hostname) && /^\/maps(?:\/|$)/.test(pathname);
}

const listeners = new Set<() => void>();
let showing = false;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function cover(value: boolean) {
  showing = value;
  for (const listener of listeners) listener();
}

// Safari can cover a still-active Pepper window. A Custom Tab or desktop
// window can take focus. Track the actual presentation in both cases.
export function useBrowserOpen() {
  return useSyncExternalStore(subscribe, () => showing);
}

export async function launchWebLink(value: string, enabled: boolean,
  present: () => Promise<boolean>, external: () => Promise<unknown>) {
  const url = webURL(value);
  if (!url) throw new Error('Invalid web address');
  if (showing) return;
  cover(true);
  try {
    // A missing browser can fall back. A canceled or failed presentation
    // must never open a second browser, especially after a declined prompt.
    if (!enabled || systemLink(url) || (await present()) === false) await external();
  } finally {
    cover(false);
  }
}
