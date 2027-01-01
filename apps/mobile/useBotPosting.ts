import { useState } from 'react';
import { groupBotPosting } from './bots';
import type { ChatsProps, Person } from './model';

// The member screen may resolve to a direct contact. Always read permission
// from the original group's live roster, even after an unassignment.
export function useBotPosting(chat: ChatsProps, groupId: string | undefined, person: Person) {
  const [review, setReview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { bots } = chat;
  const group = groupId && chat.contacts.find(p => p.id === groupId);
  if (!bots || !group) return;
  const posting = groupBotPosting(group, person.id, chat.account.id);
  if (!posting) return;
  const enabled = posting.destinationId !== null;
  const key = JSON.stringify([group.id, group.name, person.id, person.name, posting.grant, posting.destinationId]);
  const reviewing = review === key;
  return {
    reviewing, busy, error: reviewing ? error : '',
    status: enabled ? 'Can post updates' : 'Replies only',
    hint: enabled ? 'Can send messages without a mention.' : 'Allows messages without a mention. This doesn’t add an app.',
    action: enabled ? 'Stop updates' : 'Allow updates',
    question: enabled ? 'Stop updates from ' + person.name + ' in ' + group.name + '?'
      : 'Allow ' + person.name + ' to post updates in ' + group.name + '?',
    explanation: enabled
      ? 'The bot can still reply. Tabs that depend on this permission may disappear.'
      : 'Everyone in the group will see these posts. The bot can see reactions to its posts as well as new text that mentions or replies to it.',
    start() { setError(''); setReview(key); },
    cancel() { if (!busy) setReview(undefined); },
    async confirm() {
      if (!reviewing || busy) return;
      setBusy(true);
      setError('');
      try {
        await bots.setPosting(person.id, group.id, posting, !enabled);
        setReview(undefined);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Couldn’t change this permission.');
      } finally {
        setBusy(false);
      }
    },
  };
}
