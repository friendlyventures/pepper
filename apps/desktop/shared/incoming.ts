import type { ChatsProps, GroupInvite, NotificationMode, Person, mediaLabel } from '../../mobile/model';
import type { AddressBook, PushSnapshot, ReactionAlert } from '../../mobile/pushInbox';

function text(value: string, max: number) {
  return value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
    .slice(0, max).replace(/[\ud800-\udbff]$/, '');
}

// A group author can also be a direct contact with independent unread messages.
function incomingPeer(message: AddressBook['messages'][number]) {
  return message.recipient?.startsWith('group:') ? message.recipient : message.sender;
}

function incomingMessage(book: AddressBook, peer: string) {
  for (let i = book.messages.length - 1; i >= 0; i--) {
    const candidate = book.messages[i];
    if (candidate.status === 'received' && incomingPeer(candidate) === peer) return candidate;
  }
}

export function notificationContent(book: AddressBook, peer: string, label: typeof mediaLabel, reaction?: ReactionAlert,
  edited?: AddressBook['messages'][number]) {
  const person = book.contacts.find(p => p.id === peer && !p.deleted);
  const source = reaction ?? edited ?? incomingMessage(book, peer);
  if (!person || !source) return;
  const author = person.group?.members.find(p => p.id === source.sender);
  return {
    title: text(author ? author.name + ' in ' + person.name : person.name, 128) || 'Pepper',
    body: 'emoji' in source ? text(`Reacted ${source.emoji} to your message`, 240)
      : source.body.trimStart().startsWith('📍 Location') ? 'Location'
      : text(source.body, 240) || text(label(source.image, source.attachment), 240) || 'New message',
    sender: author ?? person,
  };
}

export const requestRowKey = 'inbox:requests';
export const requestRowHeight = 44;

export function pendingRequests(chat: Pick<ChatsProps, 'groups' | 'requests'>) {
  return (chat.requests?.incoming.length ?? 0) + (chat.groups?.invitations.length ?? 0);
}

export type RequestRow = { key: typeof requestRowKey; requestCount: number; label: string };

// Insert after pins and outside the activity sort. The row is never a recipient.
export function withRequests<T>(chats: T[], count: number): (T | RequestRow)[] {
  if (!count) return chats;
  return [{ key: requestRowKey, requestCount: count, label: `Requests, ${count} pending` }, ...chats];
}

export function requestNotice(chat: Pick<ChatsProps,
  'connection' | 'checkingConnection' | 'catchingUp' | 'groups' | 'requests'>) {
  if (chat.connection === 'offline' || chat.connection === 'revoked') return 'Reconnect to check requests and invitations.';
  if (chat.connection === 'connecting' || chat.checkingConnection || chat.catchingUp) return 'Checking requests…';
  if (!pendingRequests(chat)) return 'No pending requests or invitations.';
}

export type RequestBaseline = { preference: NotificationMode; ids: Set<string> };

// The pending lists can change without an unread message or a cursor change.
// Ignore profile edits and reordering, and silently baseline the first full
// sync and any change to the notification setting.
export function reconcileRequests(before: RequestBaseline | undefined, preference: NotificationMode,
  incoming: Person[], invitations: GroupInvite[]) {
  const ids = new Set([...incoming.map(p => p.id), ...invitations.map(g => g.id)]);
  if (before?.preference === preference && ids.size === before.ids.size && [...ids].every(id => before.ids.has(id))) return;
  const next = { preference, ids };
  const arrivals: { id: string; title?: string; body?: string }[] = [];
  if (before?.preference === preference && preference !== 'off') {
    function add(id: string, name: string, body: string) {
      if (before?.ids.has(id)) return;
      arrivals.push(preference === 'preview'
        ? { id, title: text(name, 128) || 'Pepper', body: text(body, 240) }
        : { id });
    }
    for (const person of incoming) add(person.id, person.name, 'Sent you a contact request');
    for (const group of invitations) add(group.id, group.inviter.name, 'Invited you to ' + group.name);
  }
  return { next, arrivals: arrivals.slice(-16) };
}

type Latest = Pick<AddressBook['messages'][number], 'sender' | 'id' | 'createdAt'>;
export type Baseline = {
  counts: Record<string, number>;
  preference: NotificationMode;
  reactions: Record<string, number>;
  latest: Map<string, Latest>;
  unreadIds?: Record<string, string[]>;
  lastReaction?: number;
  unreadRevision?: number;
};

// History and mute state can repaint while the next page of unread IDs
// and quiet peers is still in flight. Only consume the history once the
// mailbox publishes its matching counts (or a new unread revision).
export function reconcileSnapshot(before: Baseline | null, counts: Baseline['counts'],
  messages: AddressBook['messages'], snapshot?: PushSnapshot): ReturnType<typeof reconcile> {
  const unchanged = !snapshot || before?.unreadRevision === snapshot.unreadRevision;
  if (before?.counts === counts && unchanged) {
    return { latest: before.latest, unreadIds: before.unreadIds ?? {}, retained: [], replaced: [], arrivals: [],
      reports: new Map<string, AddressBook['messages'][number]>() };
  }
  // A local read can also publish new counts ahead of sync. Apply the
  // removal without consuming any incoming rows from a later revision.
  const localRead = before?.unreadRevision !== undefined && unchanged;
  const next = reconcile(before, counts, localRead ? undefined : messages, snapshot?.unreadEdits, snapshot?.unreadIds);
  if (snapshot?.quietPeers?.length) {
    // Keep the full baseline even when a desktop slept through an entire mute.
    const quiet = new Set(snapshot.quietPeers);
    next.arrivals = next.arrivals.filter(peer => !quiet.has(peer));
  }
  return next;
}

// Coalesce a batch per chat. Removing the newest reaction can expose older
// entries in the bounded window, so diffing sets alone would replay them.
export function reconcileReactions(before: Baseline | null, alerts: ReactionAlert[] | undefined, account: string) {
  const previous = before?.lastReaction;
  // A missing snapshot during reconnect is not an acknowledgement.
  if (!alerts) return { lastReaction: previous, reactions: before?.reactions ?? {}, arrivals: [] };
  const latest = new Map<string, ReactionAlert>();
  let lastReaction = previous ?? 0;
  for (const alert of alerts) {
    lastReaction = Math.max(lastReaction, alert.entry);
    if (alert.sender !== account) latest.set(alert.peer, alert);
  }
  const reactions = Object.fromEntries(Array.from(latest, ([peer, item]) => [peer, item.entry]));
  const arrivals = [...latest.values()].filter(item => previous !== undefined && item.entry > previous);
  return { lastReaction, reactions, arrivals };
}

// Compare identities only at the end of a sync, never while paging through
// history. A new message can arrive in the same interval as several reads.
export function reconcile(before: Baseline | null, counts: Baseline['counts'], messages: AddressBook['messages'] | undefined,
  edits?: AddressBook['messages'], recent?: Record<string, string[]>) {
  // Read and removal can expose an older report. Only a newly issued entry
  // can alert again, including when the same message was already unread.
  const reports = new Map<string, AddressBook['messages'][number]>();
  if (before?.unreadRevision !== undefined) for (const edit of edits ?? []) {
    if (edit.alertEntry && edit.alertEntry > before.unreadRevision && counts[edit.recipient]) reports.set(edit.recipient, edit);
  }
  const latest = new Map<string, Latest>();
  const peers = Object.keys(counts);
  if (!messages) {
    for (const peer of peers) {
      const previous = before?.latest.get(peer);
      if (previous) latest.set(peer, previous);
    }
  } else for (let i = messages.length - 1; i >= 0 && latest.size < peers.length; i--) {
    const message = messages[i];
    const peer = incomingPeer(message);
    if (message.status === 'received' && counts[peer] && !latest.has(peer)) {
      const { sender, id, createdAt } = message;
      latest.set(peer, { sender, id, createdAt });
    }
  }
  // The node orders unread IDs by alert entry, independently of transcript
  // timestamps. Only use complete windows matching projected counts. A local
  // read may have decreased them before the node has acknowledged it.
  const unreadIds: Record<string, string[]> = {};
  const retained: string[] = [];
  const replaced: string[] = [];
  const arrivals: string[] = [];
  for (const peer of peers) {
    const ids = recent?.[peer];
    if (Array.isArray(ids) && ids.length === counts[peer] && ids.length <= 128 &&
        ids.every(id => typeof id === 'string' && !!id) && new Set(ids).size === ids.length) {
      unreadIds[peer] = ids;
    }
    if (!before) continue;
    const previous = before.unreadIds?.[peer];
    const first = unreadIds[peer]?.[0];
    if (reports.has(peer)) {
      replaced.push(peer);
      arrivals.push(peer);
      continue;
    }
    if (first && previous) {
      if (first === previous[0]) {
        if (counts[peer] < before.counts[peer]) retained.push(peer);
      } else {
        replaced.push(peer);
        if (!previous.includes(first)) arrivals.push(peer);
      }
      continue;
    }
    // Older or truncated snapshots still retire a deleted message without
    // announcing the older row exposed by the deletion.
    const prior = before.latest.get(peer);
    const current = latest.get(peer);
    const changed = prior && current ? prior.sender !== current.sender || prior.id !== current.id :
      !!prior || counts[peer] > (before.counts[peer] ?? 0);
    if (!changed) continue;
    replaced.push(peer);
    if (!prior || (current && current.createdAt >= prior.createdAt)) arrivals.push(peer);
  }
  return { latest, unreadIds, retained, replaced, arrivals, reports };
}
