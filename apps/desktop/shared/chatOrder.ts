import { chatRecents, listChats } from '../../mobile/groups';
import type { ChatsProps, Message, Person } from '../../mobile/model';
import { splitPinned } from '../../mobile/pins';

// Keyboard shortcuts, search recents, the rail and the full list all use
// the same order. A pin stays in its slot as new messages arrive.
export function inboxChats(contacts: Person[], messages: Message[], pinned: readonly string[] | undefined, local: string,
  drafts?: ChatsProps['composerDrafts'], botUI?: ChatsProps['botUI']) {
  const { latest, rows, activityAt } = chatRecents(contacts, messages, local, botUI);
  const visible = listChats(rows, messages, pinned, drafts, botUI);
  const { favorites, remaining } = splitPinned(visible, pinned);
  return { latest, activityAt, favorites, remaining, sorted: [...favorites, ...remaining] };
}
