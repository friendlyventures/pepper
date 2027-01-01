import type { BotUI } from './botUi';
import { appInbox } from './groups';
import type { AddressBook } from './pushInbox';

// This is a display projection only. Keep the original mailbox counts for
// read receipts, message notifications and restoring Chat when an app closes.
// A tab update or an attached notice can badge its row and Back, never the OS.
export function botBadges(book: AddressBook, botUI: BotUI | undefined,
  counts: Record<string, number>, total: number | undefined) {
  let unreadByPeer = counts;
  const hidden = new Set<string>();
  const mutedApps: string[] = [];
  if (botUI) for (const person of book.contacts) {
    if (person.deleted || (!person.bot && !person.group) || hidden.has(person.id)) continue;
    const row = appInbox({ botUI }, person.id);
    if (!row) continue;
    hidden.add(person.id);
    if (botUI.forPeer(person.id)?.appOnly?.alerts === false) mutedApps.push(person.id);
    if (total !== undefined) total = Math.max(0, total - (counts[person.id] ?? 0));
    if (unreadByPeer === counts) unreadByPeer = { ...counts };
    if (row.unread) unreadByPeer[person.id] = row.unread;
    else delete unreadByPeer[person.id];
  }
  // Exclude active mutes from the OS badge only. App-only conversations
  // already had their transcript counts subtracted above.
  if (total !== undefined && book.mutedUntil) {
    for (const peer of Object.keys(book.mutedUntil)) {
      if (!hidden.has(peer)) total = Math.max(0, total - (counts[peer] ?? 0));
    }
  }
  return { unreadByPeer, total, book: hidden.size ? { ...book, appOnly: [...hidden], mutedApps } : book };
}
