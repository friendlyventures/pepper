import { chatRecents, listChats } from '../../mobile/groups';
import type { ChatsProps, Message, Person } from '../../mobile/model';
import { splitPinned } from '../../mobile/pins';

// Keyboard shortcuts, search recents, the rail and the full list all use
// the same order. A pin stays in its slot as new messages arrive.
export function inboxChats(contacts: Person[], messages: Message[], pinned: readonly string[] | undefined, local: string,
  drafts?: ChatsProps['composerDrafts']) {
  const { latest, rows } = chatRecents(contacts, messages, local);
  const visible = listChats(rows, messages, pinned, drafts);
  const { favorites, remaining } = splitPinned(visible, pinned);
  return { latest, favorites, remaining, sorted: [...favorites, ...remaining] };
}
