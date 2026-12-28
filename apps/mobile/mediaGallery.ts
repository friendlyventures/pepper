import type { Message } from './model';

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
