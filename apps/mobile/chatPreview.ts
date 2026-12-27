import { messageLinks } from './links/messageLinks';
import { locationLabel, messageLocation, parseLocation } from './location';
import { validMentions } from './mentions';
import { mediaLabel, type ComposerDraft, type Message } from './model';

// Project only visible runs. Parse before folding lines so lists, quotes and
// fenced code keep their meaning. No card lookup or link fetching in the list.
const previews = new WeakMap<ComposerDraft, { body: string; mentions: ComposerDraft['mentions']; text: string }>();

export function previewText(source: ComposerDraft | Message) {
  const { body, mentions } = source;
  // Live status expires even if the message object hasn't changed.
  const location = 'recipient' in source ? messageLocation(source) : parseLocation(body);
  if (location) return locationLabel(location);
  const cached = previews.get(source);
  if (cached && cached.body === body && cached.mentions === mentions) return cached.text;
  const text = messageLinks(body, mentions && validMentions(body, mentions))
    .map(part => typeof part === 'string' ? part : part.quoteMarker ? '' : part.text)
    .join('').replace(/\s+/g, ' ').trim();
  previews.set(source, { body, mentions, text });
  return text;
}

export function messagePreview(message: Message) {
  return previewText(message) || mediaLabel(message.image, message.attachment);
}

export function draftPreview(draft?: ComposerDraft) {
  return draft && (previewText(draft) || (draft.reply ? 'Reply' : undefined));
}
