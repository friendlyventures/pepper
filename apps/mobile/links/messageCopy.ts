import type { Message } from '../model';
import { isLink, type MessagePart, type WebLink } from './messageLinks';
import { messageContent } from './preview';

// Search rows may have no hit location. Only fall back to a single parsed
// link, and never accept a target from card metadata or a stale native hit.
export function messageCopy({ body, mentions }: Pick<Message, 'body' | 'mentions'>, pressedHref?: string,
  links: readonly WebLink[] = messageContent(body, undefined, mentions).links) {
  const link = pressedHref === undefined
    ? (links.length === 1 ? links[0] : undefined)
    : links.find(candidate => candidate.href === pressedHref);
  const bare = link && body.trim() === link.text;
  return { copyLink: link?.href, copyText: !!body && !bare };
}

// Native hit testing uses UTF-16 positions in the displayed paragraph.
// Markdown delimiters and hidden destinations occupy no space there.
export function messageLinkRanges(parts: readonly MessagePart[]) {
  const ranges: { start: number; length: number; href: string }[] = [];
  let start = 0;
  for (const part of parts) {
    const length = typeof part === 'string' ? part.length : part.text.length;
    if (isLink(part)) ranges.push({ start, length, href: part.href });
    start += length;
  }
  return ranges;
}
