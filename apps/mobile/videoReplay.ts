import type { ChatsProps, Message } from './model';

type Loader = NonNullable<ChatsProps['loadVideo']>;
type Lookup = (message: Message) => string | undefined;

const evictions = new Set<(key?: string) => void>();

// The mailbox hands out opaque, device-local names only for committed media.
// Never derive a path from incoming message fields or from a previous login.
export function bindVideoReplay(load: Loader, lookup: Lookup): Loader {
  return Object.assign(load, { replayToken: lookup });
}

export function videoReplayKey(message: Message, load: ChatsProps['loadVideo']) {
  if (!load || message.status === 'queued' || message.status === 'failed' || message.notificationPreview) return;
  const key = load.replayToken?.(message);
  return key && /^[a-f0-9]{64}$/.test(key) ? key : undefined;
}

export function registerVideoEviction(callback: (key?: string) => void) {
  evictions.add(callback);
  return () => { evictions.delete(callback); };
}

export function evictVideo(key?: string) {
  for (const remove of evictions) {
    try { remove(key); } catch { /* Disk cleanup must never block message deletion. */ }
  }
}

export function videoVictims(entries: { key: string; size: number; touched: number }[], now = Date.now()) {
  const victims: string[] = [];
  let retained = 0;
  // Allow a single larger clip up to the wire limit. Never keep it alongside
  // another video, and don't count expired files against the remaining budget.
  for (const entry of [...entries].sort((a, b) => b.touched - a.touched)) {
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > 4 * 1024 ** 3 ||
        !Number.isFinite(entry.touched) || entry.touched < now - 7 * 86400000 ||
        (retained && retained + entry.size > 2 * 1024 ** 3)) victims.push(entry.key);
    else retained += entry.size;
  }
  return victims;
}
