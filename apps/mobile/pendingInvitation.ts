import { randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import Storage from 'expo-sqlite/kv-store';

import { classifyInvitationLink } from './invitationLink';
import { type LinkState, noInvitation } from './mobileInvitation';
import type { Device } from './model';
import { parseNodeLink } from './nodeLink';

// A local review bookmark, never a sign-in credential or authorization.
// The node checks actual expiry and single use when the user confirms.
const key = 'pepper-pending-invitation-v1';
const lifetime = 24 * 60 * 60 * 1000;
type Bookmark = {
  marker: string;
  account: string | null;
  opened: number;
  contact: string;
  node: string;
};

function scope(device: Device | null) {
  return device ? (device.nodeId ?? device.url) + '/' + device.account.id : null;
}

// Keep only a random marker in the app sandbox. iOS Keychain data can
// survive uninstall. A missing marker or a different account invalidates it.
let saved: Bookmark | null = null;
let writes = Promise.resolve();

async function clear() {
  saved = null;
  await Storage.removeItemAsync(key);
  await SecureStore.deleteItemAsync(key);
}

export async function restorePendingInvitation(device: Device | null): Promise<LinkState> {
  await writes;
  saved = null;
  let marker, raw;
  try {
    marker = await Storage.getItemAsync(key);
    raw = await SecureStore.getItemAsync(key);
  } catch {
    // A locked device can temporarily deny keychain reads.
    return noInvitation;
  }
  if (!marker && !raw) return noInvitation;
  try {
    if (marker && raw) {
      const record: Bookmark = JSON.parse(raw);
      const age = Date.now() - record.opened;
      if (record.marker === marker && record.account === scope(device) &&
          Number.isSafeInteger(record.opened) && age >= 0 && age < lifetime &&
          typeof record.contact === 'string' && typeof record.node === 'string' &&
          (record.contact || record.node) &&
          (!record.contact || classifyInvitationLink(record.contact).type === 'contact') &&
          (!record.node || (!device && parseNodeLink(record.node)))) {
        saved = record;
        return { ...noInvitation, node: record.node,
          invitation: record.contact ? { type: 'contact', value: record.contact } : null };
      }
    }
  } catch {
    // A damaged bookmark must not block normal sign-in.
  }
  await clear().catch(() => {});
  return noInvitation;
}

export function savePendingInvitation(links: LinkState, device: Device | null): Promise<void> {
  // No arbitrary paste buffer, desktop approval or partially entered data.
  const link = links.invitation?.type === 'contact' && classifyInvitationLink(links.invitation.value);
  const contact = link && link.type === 'contact' ? link.url : '';
  const node = !device && parseNodeLink(links.node) ? links.node : '';
  const account = scope(device);

  // Serialize rapid OS opens, pairing and dismissal. Preserve the original
  // deadline when signing in, adding a second intent or returning to setup.
  writes = writes.then(async () => {
    if (!contact && !node) {
      if (saved) await clear();
      return;
    }
    let opened = Date.now();
    if (saved && ((contact && saved.contact === contact) || (node && saved.node === node))) {
      if (saved.account !== null && saved.account !== account) return clear();
      if (opened - saved.opened >= lifetime) return clear();
      if (saved.account === account && saved.node === node && saved.contact === contact) return;
      opened = saved.opened;
    }
    const marker = randomUUID();
    const record = { marker, account, opened, contact, node };
    await Storage.removeItemAsync(key);
    await SecureStore.setItemAsync(key, JSON.stringify(record), {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    await Storage.setItemAsync(key, marker);
    saved = record;
  }).catch(() => {
    // Stay in memory on storage failure. Never fall back to plaintext.
    saved = null;
  });
  return writes;
}
