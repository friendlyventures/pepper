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
