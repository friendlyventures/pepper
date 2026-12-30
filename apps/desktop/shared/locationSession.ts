import { messageLocation, type SharedLocation } from '../../mobile/location';
import { inConversation } from '../../mobile/mediaGallery';
import type { ChatsProps, MessageRef } from '../../mobile/model';

export type LocationTarget = MessageRef & { account: string; peer: string; token: number };
export type LocationSession = LocationTarget & { point: SharedLocation };

// A detached map outlives navigation. Resolve its original pin again on
// every mailbox change, even when another conversation owns the transcript.
export function resolveLocation(
  { account, contacts, connection, history, messages }: Pick<ChatsProps, 'account' | 'contacts' | 'connection' | 'history' | 'messages'>,
  target: LocationTarget,
): LocationSession | undefined {
  if (account.id !== target.account || connection === 'revoked') return;
  const { peer, sender, id } = target;
  if (!contacts.some(contact => contact.id === peer && !contact.deleted)) return;
  const anchor = history?.locate(peer, target);
  const source = history && anchor ? history.messageWindow(peer, { anchor, before: 0, after: 1 }).messages : messages;
  const message = source.find(m => m.id === id && m.sender === sender && inConversation(m, peer, account.id));
  // A stale inbox summary can't resurrect a removed message. Pending
  // outgoing pins have only their local queue entry until acknowledged.
  if (!message || (history && !anchor && message.status !== 'queued' && message.status !== 'failed')) return;
  const point = messageLocation(message);
  if (point) return { ...target, point };
}
