import { galleryKey } from './mediaGallery';
import type { MediaInfo, Message, MessageRef } from './model';

export type AlbumRow = Message & { album?: readonly Message[] };

// Only an explicit still-photo batch gets a shared UUIDv8 prefix. The node
// can change the random part for delivery while retaining count and slot.
export function albumIds(photos: readonly MediaInfo[], uuid: () => string) {
  if (photos.length < 2 || photos.length > 6 || photos.some(photo => photo.kind !== undefined)) return;
  const seed = uuid().toLowerCase();
  return photos.map((_, index) => seed.slice(0, 14) + '8a' + photos.length + index + seed.slice(18));
}

const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-8a([2-6])([0-5])-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function part(message: Message) {
  if (!message.image || message.image.kind !== undefined) return;
  const id = message.submissionId ?? message.id;
  const match = pattern.exec(id);
  if (!match || match[2] >= match[1]) return;
  const base = (id.slice(0, 17) + id.slice(18)).toLowerCase();
  return { key: 'album:' + message.recipient + ':' + message.sender + ':' + base,
    index: Number(match[2]), count: Number(match[1]) };
}

// A single surviving member still has two distinct reaction targets.
export function isAlbumPhoto(message: Message): boolean {
  return !!part(message);
}

export function photoReplyLabel(message: Message) {
  const slot = part(message);
  return slot ? `Photo ${slot.index + 1} of ${slot.count}` : 'Photo';
}

// One sealed preview can arrive before the rest of the album. Advertise its
// original position without inventing messages or reviving deleted siblings.
export function pendingAlbum(photos: readonly Message[]) {
  if (!photos.some(photo => photo.notificationPreview)) return;
  const slot = part(photos[0]);
  if (slot) return { count: slot.count, index: slot.index };
}

// Edits can give the visible photo its own caption. Otherwise keep the
// shared caption anchored to its original photo, even after partial delivery.
export function albumCaption(current: Message, album?: readonly Message[]): Message {
  return current.body ? current : album?.find(photo => photo.body) ?? album?.[0] ?? current;
}

// A group reply can be ordered between any two photos. Build one bounded
// set of exact sibling lookups, never a timestamp scan of the conversation.
export function missingAlbumParts(messages: readonly Message[]) {
  const albums = new Map<string, { seed: Message; count: number; seen: Set<number> }>();
  for (const message of messages) {
    const slot = part(message);
    if (!slot) continue;
    let album = albums.get(slot.key);
    if (!album) {
      album = { seed: message, count: slot.count, seen: new Set() };
      albums.set(slot.key, album);
    }
    album.seen.add(slot.index);
  }
  const missing: { key: string; sender: string; id?: string; submissionId?: string }[] = [];
  for (const [key, { seed, count, seen }] of albums) {
    const base = seed.submissionId ?? seed.id;
    for (let i = 0; i < count; i++) {
      if (seen.has(i)) continue;
      const sibling = base.slice(0, 17) + i + base.slice(18);
      missing.push({ key, sender: seed.sender, ...(seed.submissionId ? { submissionId: sibling } : { id: sibling }) });
    }
  }
  return missing;
}

// Keep the row mounted across late arrivals, acknowledgments and changes of cover.
export function albumKey(message: Message) {
  return part(message)?.key ?? galleryKey(message);
}

export function albumRows(messages: readonly Message[]): AlbumRow[] {
  const rows: AlbumRow[] = [];
  const groups = new Map<string, { row: number; parts: Message[] }>();
  for (const message of messages) {
    const slot = part(message);
    if (!slot) {
      rows.push(message);
      continue;
    }
    let group = groups.get(slot.key);
    if (!group) {
      group = { row: rows.length, parts: [] };
      groups.set(slot.key, group);
      rows.push(message);
    }
    group.parts[slot.index] = message;
  }
  for (const { row, parts } of groups.values()) {
    // Missing slots can be in transit or deleted. Never display a phantom slide.
    const album = parts.filter(Boolean);
    if (album.length > 1 || album[0].notificationPreview) rows[row] = { ...album[0], album };
  }
  return rows;
}

// Gallery navigation follows visible stack order, with an individual
// addressable entry for each photo. Single photos and clips keep their order.
export function albumGallery(messages: Message[]) {
  const rows = albumRows(messages);
  return rows.length === messages.length ? messages : rows.flatMap(row => row.album ?? [row]);
}

export function albumContains(row: AlbumRow, ref: MessageRef) {
  return (row.album ?? [row]).some(message => message.sender === ref.sender && message.id === ref.id);
}

export function albumReadIds(row: AlbumRow) {
  // While the stack is noninteractive, even a synced sibling may be hidden.
  if (row.album && pendingAlbum(row.album)) return [];
  // Exposure is per alert, even when the same report stays on screen.
  // The mailbox strips the local suffix before sending the message UUID.
  return (row.album ?? [row]).filter(message => message.status === 'received' && !message.notificationPreview)
    .map(message => message.alertEntry ? message.id + '@' + message.alertEntry : message.id);
}

// Row keys are stable across album arrivals and edits. Measure only the
// rows whose displayed parts still have a matching unread revision.
export function unreadRows(rows: readonly AlbumRow[], peer: string,
  pendingReadIds?: (peer: string, ids: string[]) => Set<string>) {
  const targets = new Map<string, string[]>();
  for (const row of rows) {
    const ids = albumReadIds(row);
    if (ids.length) targets.set(albumKey(row), ids);
  }
  if (!pendingReadIds || !targets.size) return targets;
  const pending = pendingReadIds(peer, Array.from(targets.values()).flat());
  for (const [key, ids] of targets) {
    const unread = ids.filter(id => pending.has(id));
    if (unread.length) targets.set(key, unread);
    else targets.delete(key);
  }
  return targets;
}
