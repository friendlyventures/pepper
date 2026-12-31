import { albumIds, albumKey } from './albums';
import { chatActivityAt, latestByChat, peerId } from './groups';
import { parseLocation, staticLocationBody } from './location';
import { mediaLabel, type ChatsProps, type Message, type MessageRef } from './model';
import { mediaFeatures, mediaUnavailable, pairedRequest, type MediaFeatures } from './mediaSupport';

export type ForwardOptions = {
  hideSender: boolean;
  hideCaption: boolean;
  // UI preference only. Removing a caption requires removing attribution.
  previousHideSender?: boolean;
};

export const hideSenderLabel = 'Hide sender when forwarding';
export function hideSenderHint(canSync?: boolean) {
  return canSync === false ? 'Saved on this device until your node is updated.' : 'You can change this for each forward.';
}

// Snapshot the preference on opening so a sync cannot undo a choice mid-forward.
export function initialForwardOptions(messages: readonly Message[], hideSenderByDefault = false): ForwardOptions {
  const note = messages.every(m => m.sender === m.recipient && !m.forwardedFrom);
  return { hideSender: hideSenderByDefault || note, hideCaption: false };
}

export function toggleForwardOption(options: ForwardOptions, key: 'hideSender' | 'hideCaption'): ForwardOptions {
  if (key === 'hideSender') return { hideSender: !options.hideSender, hideCaption: false };
  return options.hideCaption
    ? { hideSender: options.previousHideSender ?? true, hideCaption: false }
    : { hideSender: true, hideCaption: true, previousHideSender: options.hideSender };
}

export function canForward(message: Message) {
  return !message.notificationPreview && !message.botNotice && message.status !== 'queued' && message.status !== 'failed';
}

function captioned(message: Message) {
  return !!(message.image || message.attachment) && !!message.body.trim();
}

export function hasCaption(messages: readonly Message[]) {
  return messages.some(captioned);
}

function authorKey(m: Message) {
  return m.forwardedFrom ? 'credit:' + m.forwardedFrom : m.sender;
}

export function forwardChoices(messages: readonly Message[], options: ForwardOptions) {
  const sender = messages.some(m => authorKey(m) !== authorKey(messages[0])) ? 'Senders' : 'Sender';
  const captions = messages.filter(captioned).length;
  const caption = captions > 1 ? 'Captions' : 'Caption';
  const choices = [{
    label: options.hideCaption ? `Show ${sender} and ${caption}` : options.hideSender ? `Show ${sender}` : `Hide ${sender}`,
    next: toggleForwardOption(options, 'hideSender'),
  }];
  if (captions) choices.push({
    label: options.hideCaption ? `Show ${caption} Only` : options.hideSender ? `Hide ${caption}` : `Hide ${sender} and ${caption}`,
    // Restoring just the caption must never reveal its original sender.
    next: options.hideCaption ? { hideSender: true, hideCaption: false } : toggleForwardOption(options, 'hideCaption'),
  });
  return choices;
}

type Book = Pick<ChatsProps, 'contacts' | 'account'>;

export function forwardAuthor({ account, contacts }: Book, message: Message) {
  if (message.forwardedFrom) return message.forwardedFrom;
  if (message.sender === account.id) return account.name;
  return contacts.find(c => c.id === message.sender)?.name ??
    contacts.find(c => c.id === message.recipient)?.group?.members.find(m => m.id === message.sender)?.name ??
    message.botAuthorName ?? 'Former member';
}

function selectionLabel(messages: readonly Message[]) {
  const first = messages[0];
  if (messages.length === 1) return mediaLabel(first.image, first.attachment);
  const kind = (m: Message) => m.attachment?.kind ?? (m.image ? m.image.kind ?? 'photo' : 'text');
  const type = kind(first);
  const labels = { photo: 'photos', video: 'videos', gif: 'GIFs', file: 'files', voice: 'voice messages', text: 'messages' };
  return messages.length + ' ' + (messages.every(m => kind(m) === type) ? labels[type] : 'messages');
}

export function forwardPreview(book: Book, messages: readonly Message[], options: ForwardOptions) {
  const label = selectionLabel(messages);
  const authors = new Set(messages.map(authorKey));
  const author = authors.size === 1 ? forwardAuthor(book, messages[0]) : authors.size + ' people';
  const attribution = options.hideSender ? (authors.size === 1 ? 'Sender hidden' : 'Senders hidden') : 'Forwarded from ' + author;
  // A standalone text message is never a caption, even next to a photo.
  const text = messages.find(m => m.body.trim() && (!options.hideCaption || !(m.image || m.attachment)))?.body;
  // A forward contains only a static pin, including when the source is live.
  const preview = text && parseLocation(text) ? 'Location' : text;
  return {
    title: messages.length > 1 ? `Forward ${label}` : 'Forward to',
    attribution, preview: [label, preview].filter(Boolean).join(' · '),
  };
}

export function forwardTargets({ contacts, account, messages, botUI }: Book & Pick<ChatsProps, 'messages' | 'botUI'>, query: string) {
  const latest = latestByChat(messages, account.id);
  const term = query.trim().toLocaleLowerCase();
  return contacts.filter(c => !c.deleted && !c.bot && !!c.saved === (c.id === account.id) &&
    !botUI?.forPeer(c.id)?.appOnly && c.name.toLocaleLowerCase().includes(term))
    .sort((a, b) => Number(!!b.saved) - Number(!!a.saved) ||
      chatActivityAt(latest.get(b.id)) - chatActivityAt(latest.get(a.id)) || a.name.localeCompare(b.name));
}

export type ForwardRequest = {
  source: string;
  message: MessageRef;
  paired?: true;
  expectedEditedAt: number;
  recipient: string;
  id: string;
  hideSender: boolean;
  hideCaption: boolean;
};

// A definite rejection before any successful sends allows changing options.
export class ForwardRejected extends Error {}

function canFreezeLocation(version: ChatsProps['nodeVersion']) {
  const parts = version?.match(/^(\d+)\.(\d+)\.\d+$/);
  return !!parts && (Number(parts[1]) > 0 || Number(parts[2]) >= 62);
}

// One picker, one immutable message selection. Each recipient can reach the
// node independently, even when queuing their follow-up comment fails locally.
export function createShareDelivery() {
  type Attempt = {
    hideSender: boolean;
    hideCaption: boolean;
    forwarded: boolean;
    comment: string;
    delivery?: Promise<void>;
  };
  const attempts = new Map<string, Attempt>();
  let selection: readonly Message[] | undefined;

  return async function deliver(chat: Pick<ChatsProps, 'forward' | 'send' | 'nodeVersion'>, messages: readonly Message[],
    recipient: string, options: ForwardOptions, comment: string): Promise<void> {
    const body = staticLocationBody(comment.trim());
    if (new TextEncoder().encode(body).length > 4000) throw new Error('Write a shorter comment, up to 4,000 bytes.');
    if (!chat.forward || !messages.length || (selection && selection !== messages)) throw new Error('Message unavailable.');
    selection = messages;
    const previous = attempts.get(recipient);
    if (previous && (previous.hideSender !== options.hideSender || previous.hideCaption !== options.hideCaption)) {
      throw new Error('This forward already started. Restore the original forwarding options to retry.');
    }
    if (previous?.delivery) {
      if (previous.comment !== body) throw new Error('Check the destination chat before adding a different comment.');
      return previous.delivery;
    }

    const attempt: Attempt = { ...options, forwarded: previous?.forwarded ?? false, comment: body };
    const forward = chat.forward;
    async function submit() {
      if (!attempt.forwarded) {
        // An old node copies the unmodified body. Without attribution the
        // recipient cannot tell that a live pin is really a snapshot.
        if ((options.hideSender || (options.hideCaption && hasCaption(messages))) &&
            !canFreezeLocation(chat.nodeVersion) && messages.some(m => parseLocation(m.body)?.expiresAt)) {
          throw new ForwardRejected('Show the sender or reconnect to a node running 0.62.0 or later to forward this location.');
        }
        await forward(messages, recipient, options);
        attempt.forwarded = true;
      }
      if (body) chat.send(recipient, body);
    }
    attempt.delivery = submit().catch(error => {
      if (!attempt.forwarded) {
        attempts.delete(recipient);
        throw error;
      }
      attempt.delivery = undefined;
      throw new Error('Message forwarded. Couldn’t queue the comment. Try again to send only the comment.');
    });
    attempts.set(recipient, attempt);
    return attempt.delivery;
  };
}

// Only adjacent selected siblings should form a new album. Compact missing
// slots without grouping unrelated pictures or moving intervening messages.
function forwardIds(messages: readonly Message[], uuid: () => string) {
  const ids: string[] = [];
  for (let start = 0; start < messages.length;) {
    const key = albumKey(messages[start]);
    let end = start + 1;
    while (end < messages.length && albumKey(messages[end]) === key) end++;
    const album = end > start + 1 && albumIds(messages.slice(start, end).flatMap(m => m.image ?? []), uuid);
    if (album) ids.push(...album);
    else for (let i = start; i < end; i++) ids.push(uuid());
    start = end;
  }
  return ids;
}

// A picker owns one immutable selection. Retry the same operation after a
// lost acknowledgement, but give an intentional second forward fresh IDs.
export function createForwarder(local: string, uuid: () => string, send: (request: ForwardRequest) => Promise<void>,
  mediaAllowed?: (recipient: string, features: MediaFeatures) => boolean) {
  type Batch = ForwardOptions & { requests: ForwardRequest[]; next: number };
  const attempts = new WeakMap<readonly Message[], Map<string, Batch>>();
  return async (messages: readonly Message[], recipient: string, options: ForwardOptions) => {
    if (!messages.length || !messages.every(canForward)) throw new Error('Message unavailable.');
    // Validate the entire batch against the local mailbox before forwarding
    // the first item, even when an extended photo follows plain text.
    const images = messages.flatMap(message => message.image ?? []);
    if (images.some(image => image.size || image.motionSize || image.hdrSize)) {
      const features = mediaFeatures(images);
      if (!mediaAllowed?.(recipient, features)) throw new ForwardRejected(mediaUnavailable(features));
    }
    const hideCaption = options.hideCaption && hasCaption(messages);
    const hideSender = options.hideSender || hideCaption;
    let targets = attempts.get(messages);
    if (!targets) attempts.set(messages, targets = new Map());
    let pending = targets.get(recipient);
    if (!pending) {
      const ids = forwardIds(messages, uuid);
      const requests = messages.map(({ sender, id, editedAt, image, attachment }, i) => ({
        source: peerId(messages[i], local), message: { sender, id }, expectedEditedAt: editedAt ?? 0,
        recipient, id: ids[i], hideSender, hideCaption: hideCaption && !!(image || attachment), ...pairedRequest(image),
      }));
      pending = { requests, next: 0, hideSender, hideCaption };
      targets.set(recipient, pending);
    } else if (pending.hideSender !== hideSender || pending.hideCaption !== hideCaption) {
      throw new Error('Check the destination chat before forwarding again with different options.');
    }
    while (pending.next < pending.requests.length) {
      const index = pending.next;
      try {
        await send(pending.requests[index]);
      } catch (error) {
        if (error instanceof ForwardRejected && pending.next === 0) targets.delete(recipient);
        throw error;
      }
      if (pending.next === index) pending.next++;
    }
  };
}
