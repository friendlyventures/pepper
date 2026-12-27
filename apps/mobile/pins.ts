import { previewText } from './chatPreview';
import type { Message, Person } from './model';

// Keep the same crop and overlap from the compact rail to a full pin.
// Incoming bubbles have a tighter lower-left corner (one third the radius).
export function pinnedPhotoLayout(size: number) {
  const width = Math.round(size * 0.55);
  const height = Math.round(width * 0.9);
  const radius = Math.round(height * 0.3);
  const offset = -Math.round(size * 0.08);
  return { width, height, radius, corner: Math.round(radius / 3), inset: 1, top: offset, right: offset };
}

export type PinPreview =
  | { kind: 'typing' }
  | { kind: 'photo'; message: Message }
  | { kind: 'text'; text: string };

// Typing temporarily covers the latest unread message. Derive the preview
// from live chat state so a read on another device clears it too.
export function pinnedPreview(person: Person, last: Message | undefined, unread: number,
  accountId: string, typing = false): PinPreview | undefined {
  if (person.saved || person.deleted) return;
  if (typing) return { kind: 'typing' };
  if (!(unread > 0) || last?.status !== 'received' || last.sender === accountId) return;
  // A group member can also be a pinned direct contact.
  if (person.group ? last.recipient !== person.id : last.sender !== person.id || last.recipient !== accountId) return;
  if (last.image && !last.image.kind) return { kind: 'photo', message: last };
  const text = previewText(last);
  if (text) return { kind: 'text', text };
}

// Pins keep their own order even when a message moves the chat in the inbox.
// Resolve IDs against the live roster so names and photos never go stale.
export function splitPinned(sortedPeople: readonly Person[], pinned: readonly string[] = []) {
  const byId = new Map(sortedPeople.map(person => [person.id, person]));
  const favorites: Person[] = [];
  for (const id of pinned) {
    const person = byId.get(id);
    if (!person || person.deleted) continue;
    favorites.push(person);
    byId.delete(id);
  }
  return { favorites, remaining: Array.from(byId.values()) };
}

// The target is a slot in the visible grid. Store its successor so a replay
// can still place the pin if another device changed the order.
export function pinReorderTarget(ids: readonly string[], peer: string, targetIndex: number): string | null {
  return ids.filter(id => id !== peer)[Math.max(0, targetIndex)] ?? null;
}

export function movePinnedBefore(ids: readonly string[], peer: string, before: string | null): string[] {
  const next = ids.slice();
  const from = next.indexOf(peer);
  if (from < 0 || before === peer || (before !== null && !next.includes(before))) return next;
  next.splice(from, 1);
  next.splice(before === null ? next.length : next.indexOf(before), 0, peer);
  return next;
}
