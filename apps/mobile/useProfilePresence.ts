import { useSyncExternalStore } from 'react';
import { botStatus } from './bots';

import { contactOnline, type ChatsProps, type Person } from './model';

const dayMinutes = 24 * 60;

// Only the open profile and its member list need to refresh as the minute counts change.
// Replace each snapshot outright so a missing value never becomes history.
export function createLastSeen(account: string) {
  let minutes = new Map<string, number>();
  const listeners = new Set<() => void>();
  return {
    get: (id: string) => minutes.get(id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    expireFinalMinute() {
      const before = minutes.size;
      for (const [id, age] of minutes) {
        if (age === dayMinutes - 1) minutes.delete(id);
      }
      if (minutes.size !== before) listeners.forEach(notify => notify());
    },
    replace(contacts: Person[], values?: Record<string, number>) {
      const next = new Map<string, number>();
      let changed = false;
      if (values && typeof values === 'object' && !Array.isArray(values)) {
        for (const peer of contacts) {
          if (peer.id === account || peer.bot || peer.group || peer.deleted || peer.saved) continue;
          const age = values[peer.id];
          if (!Number.isInteger(age) || age < 0 || age >= dayMinutes) continue;
          next.set(peer.id, age);
          if (minutes.get(peer.id) !== age) changed = true;
        }
      }
      if (changed || minutes.size !== next.size) {
        minutes = next;
        listeners.forEach(notify => notify());
      }
      return minutes.size;
    },
  };
}

function lastSeenLabel(minutes?: number) {
  // A missing or expired observation tells us nothing about when
  // this person was active. Never infer it from messages or read receipts.
  if (minutes === undefined) return 'Last seen unavailable';
  if (minutes === 0) return 'Last seen just now';
  if (minutes < 60) return minutes === 1 ? 'Last seen 1 minute ago' : `Last seen ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  return hours === 1 ? 'Last seen 1 hour ago' : `Last seen ${hours} hours ago`;
}

const noSubscription = () => () => {};

export function useProfilePresence(peer: Person | undefined, chat: ChatsProps, surface: 'profile' | 'member' = 'profile') {
  const contact = peer && peer.id !== chat.account.id && !peer.deleted && !peer.saved && !peer.group
    ? chat.contacts.find(p => p.id === peer.id && !p.deleted && !p.saved && !p.group) : undefined;
  const online = contactOnline(contact, chat);
  const lastSeen = chat.connection === 'online' ? chat.lastSeen : undefined;
  const minutes = useSyncExternalStore(lastSeen?.subscribe ?? noSubscription,
    () => contact && !online ? lastSeen?.get(contact.id) : undefined);
  if (peer?.bot) return { online: false, label: botStatus(peer) };
  // Keep group rows compact when we have no observation for this contact.
  if (surface === 'member' && !online && minutes === undefined) return { online, label: null };
  if (!contact || chat.connection === 'demo' || chat.connection === 'revoked') return { online, label: null };
  if (chat.connection !== 'online') return { online, label: 'Status unavailable' };
  return { online, label: online ? 'Online' : lastSeenLabel(minutes) };
}
