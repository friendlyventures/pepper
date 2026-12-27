function unreadLabel(label: string, unread: number, suffix = '') {
  if (!unread) return { label, badge: undefined };
  return {
    label: `${label}, ${unread} unread ${unread === 1 ? 'message' : 'messages'}${suffix}`,
    badge: unread > 99 ? '99+' : String(unread),
  };
}

// Use the same per-conversation snapshot as the chat list. Loaded pages
// also contain our own messages, and other devices can read offscreen rows.
export function jumpToLatestLabel(unread = 0) {
  return unreadLabel('Jump to latest', unread);
}

export function chatBackLabel(counts: Record<string, number> | undefined, peerId: string) {
  let unread = 0;
  if (counts) {
    for (const id of Object.keys(counts)) {
      const count = counts[id];
      if (id !== peerId && Number.isSafeInteger(count) && count > 0) unread += count;
    }
  }
  return { ...unreadLabel('Back to chats', unread, ' in other chats'), unread };
}
