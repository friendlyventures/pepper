import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChat } from '../../mobile/chatContext';
import { contactMessage } from '../../mobile/invitationLink';
import { useContactInvitations } from '../../mobile/useContactInvitations';

type Props = {
  active: boolean;
  share: (text: string, active: () => boolean) => Promise<void>;
  copy: (text: string) => Promise<void> | void;
  Section: React.ComponentType<{ children: React.ReactNode }>;
  Button: React.ComponentType<{
    label: string; onPress: () => void; disabled: boolean; primary?: boolean; danger?: boolean;
  }>;
  title: (text: string) => React.ReactNode;
  note: (text: string, error?: boolean) => React.ReactNode;
  code: (pin: string) => React.ReactNode;
};

// Contact links belong to the current account. The management list contains
// neither link tokens nor codes. Only the creating device can show a new PIN.
export function ContactInvitations({ active, share, copy, Section, Button, title, note, code }: Props) {
  const { requests, account } = useChat();
  const { invitations, loading, error, refresh, revoke, revoking } = useContactInvitations(requests, active);
  const [confirm, setConfirm] = useState<string>();
  const lastList = useRef(invitations);
  useLayoutEffect(() => { lastList.current = invitations; }, [invitations]);
  const [grant, setGrant] = useState<{ url: string; pin: string; id: string; before: typeof invitations }>();
  const [notice, setNotice] = useState<{ text: string; failed: boolean }>();
  const [working, setWorking] = useState(false);
  const generation = useRef(0);
  const pending = useRef(false);
  useEffect(() => () => { generation.current++; }, [account.id]);
  // The list in view while the node creates a link cannot contain it yet.
  // Only a later successful refresh can establish expiry or remote revocation.
  useEffect(() => {
    if (grant && invitations !== grant.before && !invitations.some(link => link.id === grant.id)) {
      setGrant(undefined);
    }
    if (confirm && !invitations.some(link => link.id === confirm)) setConfirm(undefined);
  }, [invitations, grant, confirm]);
  const disabled = working || !!revoking;
  const protectedInvite = requests?.inviteProtected;
  async function perform(task: (current: () => boolean) => Promise<string>, failure: string) {
    if (!active || disabled || pending.current) return;
    pending.current = true;
    const attempt = ++generation.current;
    const current = () => generation.current === attempt;
    setWorking(true);
    setNotice(undefined);
    try {
      const text = await task(current);
      if (current() && text) setNotice({ text, failed: false });
    } catch {
      if (current()) setNotice({ text: failure, failed: true });
    } finally {
      pending.current = false;
      if (current()) setWorking(false);
    }
  }
  function send(requireCode: boolean) {
    if (!requests || (requireCode && !protectedInvite)) return;
    setConfirm(undefined);
    void perform(async current => {
      const invitation = requireCode && protectedInvite ? await protectedInvite() : undefined;
      if (requireCode && !invitation) throw new Error('Protected link unavailable');
      const url = invitation ? invitation.url : await requests.invite();
      if (!current()) return '';
      setGrant(invitation && { ...invitation, before: lastList.current });
      refresh();
      await share(contactMessage(url), current);
      return invitation ? '' : 'Contact link created.';
    }, requireCode ? 'Couldn’t share a protected link. Check your connection and node version.'
      : 'Couldn’t share the link. Check your connection and try again.');
  }
  return <>
    <Section>
      {grant ? <>
        {title('Invitation code')}
        {code(grant.pin)}
        {note('Send this code separately from the link. It’s only shown once.')}
        <Button label="Copy code" primary disabled={disabled} onPress={() => void perform(async () => {
          await copy(grant.pin);
          return 'Code copied.';
        }, 'Couldn’t copy the code.')} />
        <Button label="Share link again" disabled={disabled} onPress={() => void perform(async current => {
          await share(contactMessage(grant.url), current);
          return '';
        }, 'Couldn’t share the link.')} />
        <Button label="Done" disabled={disabled} onPress={() => { setGrant(undefined); setNotice(undefined); }} />
      </> : <>
        {note('Each link works once and expires in 24 hours. You choose whether to accept the request.')}
        <Button label="Share my contact" primary disabled={disabled || !requests} onPress={() => send(false)} />
        <Button label="Share with a code" disabled={disabled || !protectedInvite} onPress={() => send(true)} />
        {note('For added privacy, send a six-digit code separately from the link.')}
      </>}
      {!!notice && note(notice.text, notice.failed)}
    </Section>
    {title('Active links')}
    {error && <>
      {note(error, true)}
      <Button label="Try again" onPress={refresh} disabled={disabled || loading} />
    </>}
    {!error && !invitations.length && note(loading ? 'Loading…' : 'No active links.')}
    {invitations.map(link => <Section key={link.id}>
      {title(link.protected ? 'Link with code' : 'Contact link')}
      {link.claimedBy && note('Request from \u2068' + link.claimedBy + '\u2069')}
      {note('Expires ' + new Date(link.expiresAt).toLocaleString())}
      {confirm === link.id ? <>
        {note('This will disable the link and cancel any pending request.')}
        <Button label="Revoke link" danger disabled={disabled} onPress={() => void perform(async current => {
          await revoke(link.id);
          if (current()) setConfirm(undefined);
          return 'Link revoked.';
        }, 'Couldn’t revoke the link. Try again.')} />
        <Button label="Cancel" disabled={disabled} onPress={() => setConfirm(undefined)} />
      </> : <Button label="Revoke…" danger disabled={disabled} onPress={() => setConfirm(link.id)} />}
    </Section>)}
  </>;
}
