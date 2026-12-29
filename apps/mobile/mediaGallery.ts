import type { ChatsProps, Message, NodePath } from './model';

export function canShowInChat(message?: Message) {
  return !!message && !message.notificationPreview && message.status !== 'failed' && message.status !== 'queued';
}

// A menu can outlive its item. Check the archive again on selection, since
// the original message may be outside the currently loaded transcript.
export function hasChatMessage({ account, history, messages }: ChatsProps, peer: string, message: Message) {
  if (!canShowInChat(message) || !inConversation(message, peer, account.id)) return false;
  return history ? !!history.locate(peer, message) : messages.some(item =>
    item.sender === message.sender && item.recipient === message.recipient && item.id === message.id && canShowInChat(item));
}

/** Only confirmed still photos are quote targets. The caller checks chat permissions. */
export function isReplyablePhoto(message?: Message): boolean {
  return !!message?.image && message.image.kind === undefined && canShowInChat(message);
}

export function inConversation(message: Message, peer: string, local: string) {
  if (peer === local) return message.sender === local && message.recipient === local;
  return message.recipient === peer || (message.sender === peer && message.recipient === local);
}

/** The mailbox is oldest first. Keep that order, even for a burst sent in the same millisecond. */
export function galleryItems(messages: readonly Message[], peer: string, local: string): Message[] {
  return messages.filter(m => m.image && inConversation(m, peer, local));
}

export function galleryKey(m: Message): string {
  // Acknowledgements replace a queued message's ID with the node's ID.
  // A sender's group and direct messages can share an ID. Native poster
  // caches span conversations, so key them by destination as well.
  return m.recipient + ':' + m.sender + ':' + (m.submissionId ?? m.id);
}

// Legacy stills are capped at 384 KiB. Extended sizes include any embedded movie.
export function canPreloadPhoto(message: Message): boolean {
  const { image } = message;
  return !!image && !image.kind && !message.notificationPreview && (image.size ?? 0) <= 1024 * 1024;
}

// A direct path can still be cellular. Only the two immediate neighbors can
// fetch medium photos or short inline clips. Larger video stays on demand.
export function canPreloadMedia(message: Message, path?: NodePath): boolean {
  const { image } = message;
  if (!image || message.notificationPreview || message.status === 'queued' || message.status === 'failed') return false;
  if (canPreloadPhoto(message)) return true;
  return path === 'direct' && image.size !== undefined && image.size > 0 &&
    image.size <= (image.kind ? 2 : 4) * 1024 ** 2;
}

/** Anchor by message identity so new arrivals and acknowledgements can't move the selection. */
export function galleryWindow(items: readonly Message[], key: string) {
  const index = items.findIndex(item => galleryKey(item) === key);
  return {
    index,
    current: index < 0 ? undefined : items[index],
    previous: index > 0 ? items[index - 1] : undefined,
    next: index >= 0 ? items[index + 1] : undefined,
  };
}
