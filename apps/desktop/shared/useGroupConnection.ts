import { useEffect, useRef, useState } from 'react';
import { groupContactState } from '../../mobile/groupContact';
import type { ChatsProps, Person } from '../../mobile/model';

export function useGroupConnection({ contacts, requests, account }: ChatsProps, groupId: string, member: Person) {
  const group = contacts.find(p => p.id === groupId);
  const state = groupContactState({ group, member, self: account.id, contacts, requests });
  const [review, setReview] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [completed, setCompleted] = useState<{ state: typeof state; label: string }>();
  const pending = useRef(false);
  // The home node acknowledges the action before sync publishes its new
  // address book. Don't offer a second request or enable DMs in that gap.
  useEffect(() => {
    setReview(false);
    setCompleted(undefined);
    setError('');
  }, [state]);

  async function submit(action: 'requestGroup' | 'approve' | 'decline') {
    if (!requests || pending.current || completed?.state === state) return;
    if (action === 'requestGroup' ? state !== 'request' || !review : state !== 'incoming') return;
    pending.current = true;
    setWorking(true);
    setError('');
    try {
      await requests.change(action === 'requestGroup'
        ? { action, group: groupId, peer: member.id }
        : { action, peer: member.id });
      setReview(false);
      setCompleted({ state, label: action === 'requestGroup' ? 'Request sent' : action === 'approve' ? 'Contact added' : 'Request declined' });
    } catch {
      setError(action === 'requestGroup'
        ? 'Couldn’t send the request. Check your connection and that both nodes are up to date.'
        : 'Couldn’t respond to this request. Check your connection and try again.');
    } finally {
      pending.current = false;
      setWorking(false);
    }
  }

  return {
    state, working, error,
    status: state === 'outgoing' ? 'Request sent' : completed?.state === state ? completed.label : undefined,
    incoming: requests?.incoming.find(p => p.id === member.id),
    reviewing: state === 'request' && review,
    start: () => setReview(true),
    cancel: () => { if (!pending.current) { setReview(false); setError(''); } },
    send: () => submit('requestGroup'),
    approve: () => submit('approve'),
    decline: () => submit('decline'),
    question: 'Connect with ' + member.name + '?',
    explanation: 'You can message each other privately once they accept.',
  };
}
