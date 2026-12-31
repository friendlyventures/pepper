import { draftPreview, messagePreview } from '../../mobile/chatPreview';
import { appInbox, groupAuthor } from '../../mobile/groups';
import { contactOnline, contactTyping, type ChatsProps, type Message, type Person } from '../../mobile/model';
import { pinnedPreview } from '../../mobile/pins';
import { inboxReceipt } from '../../mobile/receipt';

export { inboxChats } from './chatOrder';

export function inboxRow(chat: ChatsProps, person: Person, last: Message | undefined, rail: boolean, tile: boolean,
  time: string | undefined, searching = false) {
  const { account, unreadByPeer, pinned } = chat;
  const present = contactOnline(person, chat);
  const isPinned = !!pinned?.includes(person.id);
  const pinnedRow = isPinned && !searching && !tile && !rail && !!chat.pinsAsRows;
  const app = !person.deleted && appInbox(chat, person.id);
  if (app) {
    const { unread, preview } = app;
    const label = [person.name, isPinned && 'Pinned', unread && unread + ' unread', preview].filter(Boolean).join(', ');
    const pin = isPinned && (tile || rail) ? { kind: 'text' as const, text: preview } : undefined;
    return { present, isPinned, pinnedRow, unread, writing: false, pin, outgoing: undefined, draft: undefined,
      preview, label, caption: person.group ? person.name : person.name.trim().split(/\s+/)[0] };
  }
  const unread = person.saved ? 0 : unreadByPeer?.[person.id] ?? 0;
  const writing = contactTyping(person, chat);
  const draft = !person.deleted && !writing && !unread ? draftPreview(chat.composerDrafts?.[person.id]) : undefined;
  const pin = isPinned && (tile || rail) ? pinnedPreview(person, last, unread, account.id, writing)
    ?? (draft ? { kind: 'text' as const, text: 'Draft' } : undefined) : undefined;
  const outgoing = draft ? undefined : inboxReceipt(person, last, account.id);
  const author = last && !last.botNotice && person.group && !outgoing
    ? groupAuthor(person, last.sender, last.botAuthorName) : undefined;
  const prefix = author ? author.name + ': ' : '';
  const preview = person.deleted ? 'Deleted account' : writing ? 'Typing' : draft ? draft
    : last ? prefix + messagePreview(last)
      : person.saved ? 'Save a note' : 'Start a conversation';
  const pinLabel = pin?.kind === 'text' ? pin.text : pin?.kind === 'typing' ? 'Typing' : pin && 'Photo';
  const label = [person.name, present && 'Online', isPinned && 'Pinned', unread && unread + ' unread',
    rail ? pinLabel : draft ? 'Draft: ' + preview : author?.bot && !writing ? 'Bot, ' + preview : preview, !rail && outgoing?.label, !rail && time].filter(Boolean).join(', ');
  const caption = person.group ? person.name : person.name.trim().split(/\s+/)[0];
  return { present, isPinned, pinnedRow, unread, writing, pin, outgoing, draft, preview, label, caption };
}
