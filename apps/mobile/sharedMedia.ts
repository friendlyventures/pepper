import { classifyShared } from './classifyShared';
import { isGroupId } from './groups';
import { classifyInvitationLink } from './invitationLink';
import { messageContent } from './links/preview';
import type { Message } from './model';

// Keep profile order and count labels identical across the four clients.
const labels = {
  photos: 'Photo',
  videos: 'Video',
  files: 'File',
  audio: 'Audio file',
  links: 'Shared link',
  voice: 'Voice message',
  gifs: 'GIF',
};
export type SharedKind = keyof typeof labels;
export const sharedKinds = Object.keys(labels) as SharedKind[];
export type SharedCounts = Record<SharedKind, number>;
export type SharedItem = { message: Message; url?: string; ordinal: number };
export type SharedPage = { items: SharedItem[]; next?: string };

const swatches = ['avatarViolet', 'avatarBlue', 'avatarSky', 'avatarPeach'] as const;

// Use the same validated, sender-provided card as the transcript. Older
// messages and additional links in a caption need no network lookup.
export function sharedLinkDetails(message: Message, url: string) {
  let host = 'Link';
  let path = '';
  try {
    const target = new URL(url);
    host = target.host.replace(/^www\./i, '') || host;
    path = target.pathname;
    path = decodeURI(path);
  } catch { /* Keep the encoded path if it contains malformed escapes. */ }
  const link = classifyInvitationLink(url);
  const preview = message.linkPreview;
  const page = link.type === 'other' && !message.linkPreviewRemoved && !message.editedAt && preview?.href === url
    ? messageContent(message.body, preview).card?.page : undefined;
  let title = page?.title || host;
  let subtitle = page?.description;
  // Show the purpose without displaying a private fragment or sender-supplied metadata.
  if (link.type === 'contact') title = 'Contact invitation';
  else if (link.type === 'node') title = link.node.code ? 'Node invitation' : 'Account recovery';
  else if (link.type === 'desktop') title = 'Desktop sign-in';
  else if (link.type === 'invalid') title = 'Invalid Pepper link';
  else if (!page) {
    const parts = path.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').split('/').map(s => s.trim()).filter(Boolean);
    const last = parts.at(-1) || '';
    // Keep opaque share IDs distinguishable without presenting them as titles.
    if (/^[a-f\d-]{12,}$/i.test(last) || (/^[a-z\d]{12,}$/i.test(last) && /\d/.test(last))) {
      const short = last.slice(0, 6) + '…' + last.slice(-4);
      subtitle = [...parts.slice(-2, -1), short].join(' / ');
    } else if (last) {
      title = parts.join(' / ');
    }
  }
  const hash = Array.from(host).reduce((h, ch) => h + ch.charCodeAt(0), 0);
  return {
    title, host,
    subtitle: subtitle !== title ? subtitle : undefined,
    image: page?.image ? 'data:image/jpeg;base64,' + page.image.jpeg : undefined,
    initial: host[0].toUpperCase(),
    swatch: swatches[hash % swatches.length],
  };
}

export function emptySharedCounts(): SharedCounts {
  return { photos: 0, videos: 0, files: 0, audio: 0, links: 0, voice: 0, gifs: 0 };
}

export function sharedLabel(kind: SharedKind, count?: number): string {
  const label = labels[kind] + (count === 1 ? '' : 's');
  if (count === undefined) return label;
  return count.toLocaleString() + ' ' + (kind === 'gifs' ? label : label.toLowerCase());
}

// Demo messages are already in memory, oldest first. A group member's posts
// belong to the group alone, even when viewing that member's direct chat.
export function demoSharedMedia(messages: Message[], peer: string) {
  const counts = emptySharedCounts();
  const items = new Map<SharedKind, SharedItem[]>();
  for (const message of messages) {
    const incoming = message.status === 'received' && !isGroupId(message.recipient);
    if ((incoming ? message.sender : message.recipient) !== peer) continue;
    if (message.status === 'queued' || message.status === 'failed') continue;
    for (const { kind, ...entry } of classifyShared(message)) {
      const rows = items.get(kind) ?? [];
      rows.push({ message, ...entry });
      items.set(kind, rows);
      counts[kind]++;
    }
  }
  for (const rows of items.values()) rows.reverse();
  return { counts, items };
}
