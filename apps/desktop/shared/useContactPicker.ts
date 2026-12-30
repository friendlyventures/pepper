import { useState } from 'react';
import type { Invitation } from '../../mobile/contactLink';
import type { ChatsProps } from '../../mobile/model';
import { newChatContacts } from './botContacts';
import { pendingRequests, requestNotice } from './incoming';
import { contactInput } from './invitations';

export type ContactDestination = 'message' | 'contacts' | 'requests';

// The same command can open the picker as a sheet or a nested directory page.
// An external link owns the whole review. A pasted link returns to its input.
export function useContactPicker(chat: ChatsProps, mode: ContactDestination, invitation: Invitation | null,
  working: boolean, close: () => void) {
  const [step, setStep] = useState<'list' | 'add' | 'group' | 'requests'>('list');
  const [input, setInput] = useState('');
  const [review, setReview] = useState(invitation);
  const [filter, setFilter] = useState('');
  const directory = mode === 'contacts';
  const requestsOnly = mode === 'requests' || step === 'requests';
  const listing = step === 'list' && !requestsOnly && !review;
  const title = requestsOnly ? 'Requests' : review || step === 'add' ? 'Add contact' : directory ? 'Contacts' : 'New message';
  const pending = pendingRequests(chat);
  const { contact, error } = contactInput(input, chat.account.id);

  function reset() {
    setReview(null);
    setInput('');
    setStep('list');
  }
  function back() {
    if (working) return true;
    if (review && !invitation) setReview(null);
    else if (step !== 'list') reset();
    else return false;
    return true;
  }

  return {
    step, setStep, directory, requestsOnly, listing, title, filter, setFilter,
    input, setInput, contact, error, review, setReview,
    recipients: listing ? newChatContacts(chat.contacts, filter, directory) : [],
    notice: requestsOnly && (pending > 0 || !chat.requests?.outgoing.length) && requestNotice(chat),
    requestLabel: pending ? 'Requests (' + pending + ')' : chat.requests?.outgoing.length ? 'Requests' : null,
    back,
    dismiss() { if (!back()) close(); },
    finish: invitation ? close : reset,
  };
}
