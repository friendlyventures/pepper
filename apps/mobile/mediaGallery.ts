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
  // Normal inline media omits size. The protocol caps those clips at
  // 4 MiB and those stills at 384 KiB. Extended media declares its size.
  if (image.size !== undefined && (!Number.isSafeInteger(image.size) || image.size <= 0)) return false;
  return canPreloadPhoto(message) || (path === 'direct' && (image.size ?? 0) <= 4 * 1024 ** 2);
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

// The viewer mounts exactly three pages. Beyond those, warm only the byte
// cache, one small still at a time, in the direction of an actual step.
export function createGalleryPrefetch() {
  type Focus = { key: string; direct: boolean; direction: number; neighbors: string[]; ahead: Message[] };
  let focus: Focus | undefined;
  let previous: Focus | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function select(key: string, items: readonly Message[], path: NodePath | undefined,
    load: NonNullable<ChatsProps['loadImage']>, spareCapacity: () => boolean, foreground: () => boolean) {
    clearTimeout(timer);
    const { index, next, previous: back } = galleryWindow(items, key);
    const last = focus ?? previous;
    const direction = !last ? 0 : last.key === key ? last.direction :
      back && galleryKey(back) === last.key ? 1 : next && galleryKey(next) === last.key ? -1 : 0;
    const neighbors = (direction < 0 ? [back, next] : [next, back])
      .filter((item): item is Message => !!item).map(galleryKey);
    const ahead: Message[] = [];
    if (path === 'direct' && direction && index >= 0 && canPreloadPhoto(items[index])) {
      for (const distance of [2, 3]) {
        const item = items[index + direction * distance];
        if (item && canShowInChat(item) && canPreloadPhoto(item)) ahead.push(item);
      }
    }
    const current = { key, direct: path === 'direct', direction, neighbors, ahead };
    focus = current;
    // A second swipe can promote a speculative read before the newly
    // mounted page subscribes. Let that page inherit the existing request.
    const wanted = (id: string) => !!focus && foreground() && (focus.key === id ||
      (focus.direct && focus.neighbors.includes(id)) || focus.ahead.some(item => galleryKey(item) === id));
    async function warm() {
      for (const item of ahead) {
        if (focus !== current || !foreground() || !spareCapacity()) return;
        const id = galleryKey(item);
        try {
          await load(item, () => wanted(id));
        } catch { return; } // Selection owns failures and visible retries.
      }
    }
    if (ahead.length) timer = setTimeout(() => void warm(), 90);
    return () => {
      if (focus !== current) return;
      clearTimeout(timer);
      focus = undefined;
      // React releases the previous effect immediately before the next one.
      previous = current;
      queueMicrotask(() => { if (previous === current) previous = undefined; });
    };
  }

  return {
    select,
    priority() { return focus ? [focus.key, ...focus.neighbors] : []; },
    clear() { clearTimeout(timer); focus = previous = undefined; },
  };
}
