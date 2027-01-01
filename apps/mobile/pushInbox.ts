import type { ChatsProps, Device, Message } from './model';

export type Inbox = { scope: string; revision: number; active: string[] };
export type ReactionAlert = { entry: number; peer: string; sender: string; emoji: string };
export type PushSnapshot = {
  device: Device; inbox?: Inbox; reactionAlerts?: ReactionAlert[];
  /** Newest unread came in while muted, even if mute expired during sleep. */
  quietPeers?: string[];
  unreadRevision?: number; unreadEdits?: Message[]; unreadIds?: Record<string, string[]>;
};
export type AddressBook = Pick<ChatsProps, 'account' | 'contacts' | 'messages' | 'mutedUntil'> & { appOnly?: string[]; mutedApps?: string[] };

const opaque = (tag: unknown): tag is string => typeof tag === 'string' && /^[0-9a-f]{32}$/.test(tag);

// Native verifies the sealed envelope against the notification's active tag.
// Accept only its display fields. Never spread a bridge object into a message.
export type PendingPush = {
  senderId: string; groupId?: string; id: string; body: string;
  createdAt: number; entry: number; expiresAt: number;
  photo?: { width: number; height: number; thumbnail?: string; captioned?: true };
};

function readPhoto(raw: unknown): PendingPush['photo'] {
  if (!raw || typeof raw !== 'object') return;
  const { width, height, thumbnail, captioned } = raw as Record<string, unknown>;
  const dimension = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 65535;
  if (!dimension(width) || !dimension(height)) return;
  const valid = typeof thumbnail === 'string' && thumbnail.length <= 1024 && thumbnail.length % 4 === 0 &&
    /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(thumbnail);
  return { width, height, ...(valid && { thumbnail }), ...(captioned === true && { captioned: true }) };
}

export function readPendingMessages(raw: unknown, scope: string, now: number): PendingPush[] {
  if (!opaque(scope) || !Array.isArray(raw) || raw.length > 16) return [];
  const seen = new Set<string>();
  const messages: PendingPush[] = [];
  for (const item of raw) {
    if (item?.scope !== scope || !opaque(item.tag) || item.reaction) continue;
    const { senderId, groupId, id, body, createdAt, entry, expiresAt } = item;
    if (typeof senderId !== 'string' || !/^[0-9a-f]{64}$/.test(senderId) ||
        (groupId !== undefined && (typeof groupId !== 'string' || !/^group:[0-9a-f]{64}:[0-9a-f-]{36}$/.test(groupId))) ||
        typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
        typeof body !== 'string' || !body.trim() || body.length > 1500 ||
        !Number.isSafeInteger(entry) || entry <= 0 || !Number.isSafeInteger(createdAt) || createdAt <= 0 ||
        createdAt > 8.64e15 || !Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 3_600_000) continue;
    const key = [groupId, senderId, id].join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    const photo = readPhoto(item.photo);
    messages.push({ senderId, groupId, id, body, createdAt, entry, expiresAt, ...(photo && { photo }) });
  }
  return messages.sort((a, b) => a.entry - b.entry);
}

// Project previews onto the latest chat list and live tail only. Keeping the
// cursors in the same snapshot as the rows makes the swap atomic, even when
// sync coalesces several pages or ends with a deletion rather than a message.
export function withPushPreviews(book: ReturnType<typeof import('./mailbox').snapshot>, pending?: readonly PendingPush[]) {
  const { history, contacts, account, messages } = book;
  if (!pending?.length) return book;
  const previews: Message[] = [];
  for (const { senderId: sender, groupId, id, body, createdAt, entry, photo } of pending) {
    if (sender === account.id || entry <= (groupId ? history.groupCursor : history.directCursor)) continue;
    const contact = contacts.find(person => person.id === (groupId ?? sender));
    if (!contact || contact.saved || contact.deleted || contact.bot?.blocked || contact.bot?.status === 'removed' ||
        (groupId && !contact.group?.members.some(member => member.id === sender && !member.deleted)) ||
        history.locate(contact.id, { sender, id })) continue;
    previews.push({ sender, recipient: groupId ?? account.id, id, createdAt, status: 'received', notificationPreview: true,
      body: photo && !photo.captioned ? '' : body,
      ...(photo && { image: { width: photo.width, height: photo.height }, notificationThumbnail: photo.thumbnail }) });
  }
  if (!previews.length) return book;
  return { ...book, messages: messages.concat(previews).sort((a, b) => a.createdAt - b.createdAt),
    history: { ...history, previews } };
}

// The authenticated sync carries these separately from the opaque provider
// inbox. Windows has no push route and still needs to see arrivals and clears.
export function readReactionAlerts(alerts?: ReactionAlert[]): ReactionAlert[] | undefined {
  if (!Array.isArray(alerts) || alerts.length > 16) return;
  let last = 0;
  for (const alert of alerts) {
    if (!alert || !Number.isSafeInteger(alert.entry) || alert.entry <= last ||
        typeof alert.sender !== 'string' || !/^[0-9a-f]{64}$/.test(alert.sender) ||
        typeof alert.peer !== 'string' || (alert.peer !== alert.sender && !/^group:[0-9a-f]{64}:[0-9a-f-]{36}$/.test(alert.peer)) ||
        typeof alert.emoji !== 'string' || !alert.emoji || alert.emoji.length > 64) return;
    last = alert.entry;
  }
  return alerts;
}

// A bad snapshot must never be interpreted as an instruction to clear alerts.
// Only forward the three fields authenticated by sync, never a message id.
export function readInbox(value?: Inbox): Inbox | undefined {
  if (!value || !opaque(value.scope) || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !Array.isArray(value.active) || value.active.length > 16 || !value.active.every(opaque) ||
      new Set(value.active).size !== value.active.length) return;
  return { scope: value.scope, revision: value.revision, active: value.active };
}

// Only the local notification extension receives this bounded map. No names,
// archived profile data for deleted contacts, or additional network requests.
export function selectAvatars({ account, contacts, messages }: AddressBook) {
  const photos = new Map<string, string>();
  const remember = ({ id, photo, deleted }: AddressBook['account']) => {
    if (id !== account.id && !deleted && photo && photo.length <= 24576 && /^[0-9a-f]{64}$/.test(id)) photos.set(id, photo);
  };
  for (const contact of contacts) {
    if (!contact.deleted) contact.group?.members.forEach(remember);
  }
  for (const contact of contacts) {
    if (contact.deleted) photos.delete(contact.id);
    else remember(contact);
  }
  const limit = 64;
  if (photos.size <= limit) return photos;
  const recent = new Map<string, string>();
  for (let i = messages.length - 1; i >= 0 && recent.size < limit; i--) {
    const { sender, recipient } = messages[i];
    const peer = sender === account.id ? recipient : sender;
    const photo = photos.get(peer);
    if (photo) recent.set(peer, photo);
  }
  for (const [id, photo] of photos) {
    if (recent.size === limit) break;
    recent.set(id, photo);
  }
  return recent;
}

// The mailbox reconstructs contacts from SQLite on every change. Compare
// selected photos by value before serializing anything for the native bridge.
export function sameAvatars(previous: Map<string, string>, next: Map<string, string>) {
  if (previous.size !== next.size) return false;
  for (const [id, photo] of next) if (previous.get(id) !== photo) return false;
  return true;
}
