import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Invitation } from '../../mobile/contactLink';
import type { NodeLink } from '../../mobile/nodeLink';
import { emptyLinks, receiveInvitation, type LinkState, type Session } from './invitations';
import { restoreContact, reviewLifetime, saveContact } from './pendingContact';

const pendingKey = 'pepper-pending-contact';
type State = LinkState & { expiresAt?: number; account?: string };

export function useInvitations(session: Session, account: string | undefined, loaded: boolean) {
  const [links, setLinks] = useState<State>(emptyLinks);
  const [restored, setRestored] = useState(false);
  const stored = useRef<string | null>(null);
  const openLink = useCallback((value: string) => {
    const expiresAt = Date.now() + reviewLifetime;
    setLinks(current => {
      const next = receiveInvitation(current, value, session, account);
      return next.invitation === current.invitation ? next : { ...next, account, expiresAt };
    });
  }, [session, account]);
  const setNotice = useCallback((notice: string) => setLinks(old => ({ ...old, notice })), []);
  const setNode = useCallback((node: NodeLink | null) => setLinks(old => ({ ...old, node, notice: '' })), []);
  const setInvitation = useCallback((invitation: Invitation | null) => {
    const expiresAt = invitation ? Date.now() + reviewLifetime : undefined;
    setLinks(old => invitation && invitation === old.invitation ? old
      : { ...old, invitation, expiresAt, account: invitation ? account : undefined, notice: '' });
  }, [account]);

  // Wait for the local account before reading its pending review. Never
  // persist node grants, provider challenges, passwords or profile drafts.
  useEffect(() => {
    if (!loaded || restored) return;
    let live = true;
    SecureStore.getItemAsync(pendingKey).then(value => {
      if (!live) return;
      stored.current = value;
      const saved = value && restoreContact(value, account);
      if (saved) setLinks(old => {
        if (!old.invitation) return { ...old, ...saved, account };
        // A buffered launch URL can arrive before the keychain responds.
        const same = old.invitation.id === saved.invitation.id && old.invitation.code === saved.invitation.code;
        return { ...old, ...saved, account, notice: same ? old.notice :
          'Finish reviewing the saved contact, then open the new link again.' };
      });
      setRestored(true);
    }, () => {
      if (live) setRestored(true);
    });
    return () => { live = false; };
  }, [loaded, restored, account]);

  const { invitation, expiresAt } = links;
  const changedAccount = links.account !== undefined && links.account !== account;
  useEffect(() => {
    if (changedAccount) setInvitation(null);
    else if (account && invitation && !links.account) setLinks(old => ({ ...old, account }));
  }, [account, changedAccount, invitation, links.account, setInvitation]);

  useEffect(() => {
    if (!restored || changedAccount) return;
    if (!invitation || !expiresAt) {
      if (stored.current) {
        stored.current = null;
        void SecureStore.deleteItemAsync(pendingKey).catch(() => {
          setNotice('Couldn’t clear the saved contact link. It may reappear when you restart Pepper.');
        });
      }
      return;
    }
    const timer = setTimeout(() => {
      setLinks(old => old.invitation !== invitation ? old : {
        ...old, invitation: null, expiresAt: undefined, account: undefined,
        notice: 'This contact link expired. Ask for a new one.',
      });
    }, Math.max(0, expiresAt - Date.now()));
    let live = true;
    const value = saveContact(invitation, expiresAt, account);
    if (value === stored.current) return () => clearTimeout(timer);
    stored.current = value;
    SecureStore.setItemAsync(pendingKey, value, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    }).catch(() => {
      if (live) setNotice('Couldn’t save this contact link. Reopen it if you restart Pepper.');
    });
    return () => { live = false; clearTimeout(timer); };
  }, [restored, changedAccount, account, invitation, expiresAt, setNotice]);

  useEffect(() => {
    if (!links.notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [links.notice, setNotice]);
  // Don't mount an OS-delivered review before the keychain check resolves.
  // Both renderers initialize their review from the first invitation shown.
  return { node: links.node, notice: links.notice, invitation: restored && !changedAccount ? invitation : null,
    openLink, setNode, setInvitation, setNotice };
}
