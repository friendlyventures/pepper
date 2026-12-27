import { isAudioFile } from './attachments';
import { isLink, messageLinks } from './links/messageLinks';
import { validMentions } from './mentions';
import type { Message } from './model';
import type { SharedKind } from './sharedMedia';

type Entry = { kind: SharedKind; ordinal: number; url?: string };

export function classifyShared({ image, attachment, body, mentions }: Message): Entry[] {
  const entries: Entry[] = [];
  if (image) {
    const kind = image.kind === 'gif' ? 'gifs' : image.kind === 'video' ? 'videos' : 'photos';
    entries.push({ kind, ordinal: 0 });
  } else if (attachment) {
    const kind = attachment.kind === 'voice' ? 'voice' : isAudioFile(attachment.name) ? 'audio' : 'files';
    entries.push({ kind, ordinal: 0 });
  }
  // Index the same clickable URLs as the transcript, even in a caption or
  // after the sender removes a preview. A repeated URL counts once per post.
  if (body && /https?:\/\/|www\.|[a-z0-9]\.[a-z0-9]/i.test(body)) {
    const urls = new Set<string>();
    for (const part of messageLinks(body, mentions && validMentions(body, mentions))) {
      if (!isLink(part) || urls.has(part.href)) continue;
      urls.add(part.href);
      entries.push({ kind: 'links', url: part.href, ordinal: urls.size });
    }
  }
  return entries;
}
