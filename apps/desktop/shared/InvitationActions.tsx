import React, { useContext, useEffect, useRef, useState } from 'react';
import {
  accountInviteDetails, accountInviteHint, accountInvitePrivacy, accountInviteTitle, contactMessage, nodeMessage,
} from '../../mobile/invitationLink';
import { useChat } from '../../mobile/chatContext';
import type { Invitation } from '../../mobile/contactLink';
import type { ContactActions, Person, PersonActions, PersonInvite } from '../../mobile/model';
import { nodeLink } from '../../mobile/nodeLink';
import { reviewContact } from './invitations';

type Share = (text: string, active: () => boolean) => Promise<void>;

export const InvitationCreated = React.createContext<((copied: boolean) => void) | undefined>(undefined);

export function useInvitationToast(page: string | null, focused: boolean) {
  const [toast, setToast] = useState<{ label: string; page: string | null }>();
  useEffect(() => {
    if (!toast) return;
    if (toast.page !== page) return setToast(undefined);
    // The OS share picker can temporarily take focus from Pepper.
    if (!focused) return;
    const timer = setTimeout(() => setToast(undefined), 5500);
    return () => clearTimeout(timer);
  }, [toast, page, focused]);
  return {
    label: toast?.page === page ? toast.label : undefined,
    show: (copied: boolean) => setToast({ page, label: copied ? 'Contact link copied' : 'Contact link created' }),
  };
}

// Profile and New message share the same direct contact route. Only Profile also
// offers a bare link for pasting. Neither action can create a node account.
export function ContactLinkActions({ share, working, perform, Button, copy }: Pick<InvitationProps,
  'working' | 'perform' | 'share'> & {
  Button: React.ComponentType<{ label: string; disabled: boolean; onPress: () => void; primary: boolean }>;
  copy?: (url: string) => Promise<void> | void;
}) {
  const { account, requests } = useChat();
  const created = useContext(InvitationCreated);
  const generation = useRef(0);
  const pending = useRef(false);
  useEffect(() => () => { generation.current++; }, [account.id]);
  if (!requests) return null;
  const { invite } = requests;
  function send(clipboard?: typeof copy) {
    if (working || pending.current) return;
    perform(async () => {
      pending.current = true;
      const attempt = ++generation.current;
      const active = () => attempt === generation.current;
      try {
        const url = await invite();
        if (!active()) return '';
        const message = contactMessage(url);
        if (clipboard) {
          await clipboard(url);
          if (active()) created?.(true);
          return created ? '' : 'Contact link copied. Share it privately with one person.';
        }
        await share(message, active);
        if (active()) created?.(false);
        return '';
      } finally {
        pending.current = false;
      }
    }, clipboard ? 'Couldn’t copy your contact link. Try again.' : 'Couldn’t share your contact. Try again.');
  }
  return <>
    <Button primary label="Share my contact" disabled={working} onPress={() => send()} />
    {copy && <Button primary={false} label="Copy my contact link" disabled={working} onPress={() => send(copy)} />}
  </>;
}

type ContactReviewProps = Pick<InvitationProps, 'working' | 'perform' | 'note'> & {
  account: Person;
  contacts: Person[];
  invitation: Invitation;
  requests: ContactActions;
  select: (id: string) => void;
  close: () => void;
  identity: (person: Person) => React.ReactNode;
  button: (label: string, onPress: () => void, primary: boolean, disabled?: boolean) => React.ReactNode;
  codeField: (value: string, change: (value: string) => void, submit: () => void) => React.ReactNode;
};

export function ContactReview({ account, contacts, invitation, requests, select, close, working, perform,
  identity, note, button, codeField }: ContactReviewProps) {
  const [pin, setPin] = useState('');
  const review = reviewContact(invitation, account, contacts, requests, pin);
  const protectedRequest = review.action === 'code' || (review.action === 'change' && review.change.action === 'requestProtected');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function confirm() {
    if (working || review.action !== 'change') return;
    const { change } = review;
    perform(async () => {
      await requests.change(change);
      if (active.current) close();
      return change.action === 'approve' ? 'Contact added.' : 'Request sent. You can chat once they accept.';
    }, protectedRequest ? 'Couldn’t send your request. Check the code and make sure your node is up to date.' : change.action === 'request'
      ? 'Couldn’t send your request. Check your connection or ask for a fresh contact link.'
      : 'Couldn’t accept the request. Check your connection and try again.');
  }
  return <>
    {identity(review.person)}
    {note(review.hint)}
    {protectedRequest && codeField(pin, value => {
      if (/^[0-9]{0,6}$/.test(value)) setPin(value);
    }, confirm)}
    {review.action === 'chat' && button('Open chat', () => select(review.person.id), true)}
    {(review.action === 'change' || review.action === 'code') && button(review.action === 'change' && review.change.action === 'approve'
      ? 'Accept contact request' : 'Send contact request', confirm, true, review.action === 'code')}
    {button(review.action === 'done' ? 'Done' : 'Cancel', close, false)}
  </>;
}

type InvitationProps = {
  people: PersonActions;
  share: Share;
  working: boolean;
  perform: (action: () => Promise<string>, failure: string) => void;
  Button: React.ComponentType<{ label: string; disabled: boolean; onPress: () => void; danger?: boolean }>;
  disclosure: (label: string, hint: string, expanded: boolean, toggle: () => void) => React.ReactNode;
  note: (message: string) => React.ReactNode;
  preview?: boolean;
};

// Only the owner's Settings panel has access to account creation. Opening
// the disclosure never issues a grant or presents a share sheet.
export function AccountInvitation({ people, share, working, perform, Button, disclosure, note, preview }: InvitationProps) {
  const { account } = useChat();
  const [expanded, setExpanded] = useState(!!preview);
  const [grant, setGrant] = useState<PersonInvite>();
  const pending = useRef(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    if (!grant) return;
    const timer = setTimeout(() => setGrant(undefined), Math.max(0, grant.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [grant]);

  function send() {
    if (!expanded || working || pending.current) return;
    perform(async () => {
      pending.current = true;
      const attempt = ++generation.current;
      const active = () => generation.current === attempt;
      try {
        // A dismissed share sheet can retry the same grant. Never silently
        // replace an expired grant when the user chose Share again.
        const invite = grant ?? await people.invite();
        if (!active()) return '';
        if (invite.expiresAt <= Date.now()) {
          setGrant(undefined);
          return 'This invitation expired. Share a new one.';
        }
        setGrant(invite);
        await share(nodeMessage(nodeLink(invite)), active);
        return '';
      } finally {
        pending.current = false;
      }
    }, 'Couldn’t share your account invitation. Try again.');
  }

  return <>
    {disclosure(accountInviteTitle, accountInviteHint, expanded, () => setExpanded(!expanded))}
    {expanded && <>
      {note(`Hosting as ${account.name} · ${account.id.slice(0, 8)}…${account.id.slice(-8)}`)}
      {note(accountInviteDetails)}
      {note(grant ? 'This private link stays active until used or canceled. Expires ' + new Date(grant.expiresAt).toLocaleString() + '.' : accountInvitePrivacy)}
      <Button label={grant ? 'Share again' : 'Share account invitation'} disabled={working} onPress={send} />
      {grant && <Button danger label="Cancel invitation" disabled={working} onPress={() => perform(async () => {
        await people.cancel(grant);
        setGrant(undefined);
        return 'Invitation canceled.';
      }, 'Couldn’t cancel this invitation. It may already have been used.')} />}
    </>}
  </>;
}
