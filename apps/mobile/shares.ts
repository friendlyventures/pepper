import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

import { selectedFile } from './attachments';
import type { DraftMedia } from './draftMedia';
import { chatActivityAt, latestByChat } from './groups';
import { discardFile, validFileId } from './largeFiles';
import { hasQueuedUpload } from './mailbox';
import type { ChatAttachment, ChatsProps, Device, Person } from './model';
import { irohId } from './pairing';

export type SharedItem = {
  id: string; accountId?: string; peer?: string; text?: string;
  media?: DraftMedia[]; file?: Extract<ChatAttachment, { kind: 'file' }>;
  error?: string; confirmed?: boolean;
};

type Target = { id: string; name: string; photo?: string; group: boolean; recent: boolean; saved?: boolean };
type ShareModule = {
  syncShareTargets(accountId: string, targets: Target[]): Promise<void>;
  donateShare(accountId: string, peer: string): Promise<void>;
  clearShareTargets(): Promise<void>;
  addListener(event: 'onShare', listener: () => void): { remove(): void };
  pendingShare(): Promise<SharedItem | null>;
  finishShare(id: string): Promise<void>;
};

const moduleName = Platform.OS === 'ios' ? 'PepperShare' : Platform.OS === 'android' ? 'PepperActions' : null;
const bridge = moduleName && requireOptionalNativeModule<ShareModule>(moduleName);
export const shares = bridge && typeof bridge.pendingShare === 'function' ? bridge : null;

export async function finishShare(item: SharedItem, inbox: Pick<ShareModule, 'finishShare'> | null = shares) {
  if (!inbox) return;
  await inbox.finishShare(item.id);
  // Replays and failed sends can still refer to the same staged original,
  // even if updating the UI threw just after the queue transaction committed.
  const id = item.file?.localFileId;
  if (!id || !validFileId(id)) return;
  try {
    if (!hasQueuedUpload(id)) await discardFile(id);
  } catch {
    // Let startup reconciliation retry if ownership or cleanup is uncertain.
  }
}

export function shareScope(device: Device) {
  return irohId(device.url) + device.account.id;
}

// Only the synthetic destination from a supporting node may address self.
function shareable(person: Person, local: string) {
  if (person.deleted || person.bot) return false;
  return person.saved ? person.id === local : person.id !== local;
}

export function routeShare(item: SharedItem, device: Device, contacts: Person[], platform: string, botUI?: ChatsProps['botUI']) {
  const { peer } = item;
  if (item.error) throw new Error(item.error);
  if ((item.accountId || peer) && item.accountId !== shareScope(device)) {
    throw new Error('Share this item again from your current account.');
  }
  const appOnly = !!peer && !!botUI?.forPeer(peer)?.appOnly;
  if (peer && !contacts.some(p => p.id === peer && (shareable(p, device.account.id) || (appOnly && !p.deleted)))) {
    throw new Error('This chat is no longer available.');
  }
  if ((item.text !== undefined && typeof item.text !== 'string') ||
      (item.media !== undefined && (!Array.isArray(item.media) || item.media.some(m =>
        !m || (m.kind !== undefined && m.kind !== 'gif' && m.kind !== 'video'))))) {
    throw new Error('Couldn’t read this share. Please choose the items again.');
  }
  let file = item.file;
  if (file !== undefined) {
    if (item.media?.length) throw new Error('Share files separately from photos and videos.');
    if (file?.kind !== 'file') throw new Error('Choose a valid file.');
    file = selectedFile(file);
  }
  if (platform === 'ios') {
    if (item.confirmed !== true || !peer) throw new Error('Please share this item again.');
    if (!appOnly) return { action: 'send', peer, ...(file && { file }) } as const;
  }
  // Android launcher shortcuts have a recipient but no payload. Any
  // content from another app requires review, regardless of intent extras.
  if (platform === 'android' && peer && !file && !item.text && !item.media?.length) return { action: 'open', peer } as const;
  // A previously published shortcut can outlive Chat. Keep the payload in
  // review until an eligible recipient is chosen, even on a confirmed share.
  return { action: 'review', peer: appOnly ? undefined : peer, ...(file && { file }) } as const;
}

// Saved Messages is a permanent destination, even without a first note.
// Only destination metadata crosses the bridge, never message bodies or rosters.
export function shareTargets({ account, contacts, messages, botUI }: Pick<ChatsProps, 'account' | 'contacts' | 'messages' | 'botUI'>, now: number) {
  const latest = latestByChat(messages.filter(m => m.status !== 'failed'), account.id);
  const cutoff = now - 30 * 86400000;
  return contacts.filter(peer => shareable(peer, account.id) && !botUI?.forPeer(peer.id)?.appOnly)
    .sort((a, b) => Number(!!b.saved) - Number(!!a.saved) || chatActivityAt(latest.get(b.id)) - chatActivityAt(latest.get(a.id)))
    .map<Target>(({ id, name, photo, group, saved }) => saved
      ? { id, name, saved: true, group: false, recent: false }
      : { id, name, photo, group: !!group, recent: chatActivityAt(latest.get(id)) >= cutoff });
}

// Keep slow shortcut updates in order with logout. Never block delivery on OS suggestions.
let writes = Promise.resolve();
let published: { accountId: string; targets: Target[] } | undefined;
export function syncShareTargets(device: Device, book: ChatsProps) {
  if (!shares || device.account.id !== book.account.id) return;
  const accountId = shareScope(device);
  const peers = shareTargets(book, Date.now());
  const targets = Platform.OS === 'android' ? peers.filter(peer => peer.saved || peer.recent).slice(0, 8) : peers;
  const old = published?.targets;
  if (old && published?.accountId === accountId && targets.length === old.length && targets.every((target, i) =>
    target.id === old[i].id && target.name === old[i].name && target.photo === old[i].photo &&
    target.group === old[i].group && target.recent === old[i].recent && target.saved === old[i].saved)) return;
  const next = published = { accountId, targets };
  writes = writes.then(async () => {
    if (published === next) await shares.syncShareTargets(accountId, targets);
  }).catch(() => { if (published === next) published = undefined; });
}

export function donateShare(device: Device, peer: string) {
  if (!shares) return;
  const accountId = shareScope(device);
  writes = writes.then(async () => {
    if (published?.accountId === accountId) await shares.donateShare(accountId, peer);
  }).catch(() => {});
}

export function clearShareTargets() {
  published = undefined;
  if (shares) writes = writes.then(() => shares.clearShareTargets()).catch(() => {});
  return writes;
}
