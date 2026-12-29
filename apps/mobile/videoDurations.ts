import { galleryKey } from './mediaGallery';
import type { Message } from './model';

// Scoped to a mailbox's media loader. Never attach local metadata to a
// signed message, or let an old session update a new account's badges.
export function createVideoDurations(read: (message: Message) => number | undefined) {
  const times = new Map<string, number>();
  const listeners = new Map<string, Set<() => void>>();
  return {
    get(message: Message) {
      return times.get(galleryKey(message));
    },
    set(message: Message, seconds: number) {
      if (!Number.isFinite(seconds) || seconds <= 0) return;
      const key = galleryKey(message);
      if (times.get(key) === seconds) return;
      times.set(key, seconds);
      if (times.size > 512) times.delete(times.keys().next().value!);
      listeners.get(key)?.forEach(changed => changed());
    },
    subscribe(message: Message, changed: () => void) {
      const key = galleryKey(message);
      const current = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, current);
      current.add(changed);
      if (!times.has(key) && message.image?.kind === 'video') {
        try {
          const seconds = read(message);
          if (seconds) this.set(message, seconds);
        } catch { /* Optional metadata may be unavailable. */ }
      }
      return () => {
        current.delete(changed);
        if (!current.size) listeners.delete(key);
      };
    },
  };
}
