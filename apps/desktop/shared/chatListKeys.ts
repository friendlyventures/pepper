type ChatListAction = 'next' | 'previous' | 'open';

export function chatListKey(key: string): ChatListAction | undefined {
  if (key === 'ArrowDown' || key === 'j') return 'next';
  if (key === 'ArrowUp' || key === 'k') return 'previous';
  if (key === 'Enter') return 'open';
}

// The cursor follows the chat across new arrivals and pin changes. Opening
// requires an explicit selection so a removed row never opens its neighbor.
export function chatListTarget(ids: readonly string[], cursor: string | undefined, action: ChatListAction): string | undefined {
  const index = cursor === undefined ? -1 : ids.indexOf(cursor);
  if (action === 'open') return index < 0 ? undefined : cursor;
  if (index < 0) return action === 'next' ? ids[0] : ids[ids.length - 1];
  return ids[index + (action === 'next' ? 1 : -1)] ?? cursor;
}

// Back and Tab can supply a starting position for the next arrow key. Only
// explicit list navigation arms Return. Key repeats can arrive before paint.
export function createChatListCursor(onClear: (id: string) => void) {
  let current: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    if (current === undefined) return;
    clearTimeout(timer);
    const id = current;
    current = undefined;
    onClear(id);
  }
  return {
    clear,
    get current() { return current; },
    target(ids: readonly string[], action: ChatListAction, anchor?: string | null) {
      const start = action === 'open' ? current : current ?? anchor ?? undefined;
      const id = chatListTarget(ids, start, action);
      if (id === undefined) clear();
      else if (action !== 'open') {
        current = id;
        clearTimeout(timer);
        timer = setTimeout(clear, 2000);
      }
      return id;
    },
  };
}
