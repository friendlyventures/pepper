import { noScrollIndicators } from './ui';
import { Sheet } from './Screen';
import { SymbolView } from './symbols';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Pressable, ScrollView, Share, StyleSheet, Text, View,
} from 'react-native';

import { useChat } from '../chatContext';
import { NodeError } from '../nodeApi';
import { nodeLink } from '../nodeLink';
import { accountInviteDetails, accountInvitePrivacy, accountInviteTitle, nodeMessage } from '../invitationLink';
import type { PersonActions, PersonInvite } from '../model';
import { WelcomeArt } from './WelcomeArt';
import { themedStyles } from './theme';

function failure(error: unknown) {
  if (error instanceof NodeError) {
    if (error.status === 401) return 'Pair this device with your node again.';
    if (error.status === 403) return 'Only the node owner can invite someone.';
    if (error.status === 409) return 'This invitation is no longer active.';
    if (error.status === 429) return 'This server has reached its limit for new accounts.';
    if (error.status === 503) return 'Your node is temporarily unavailable. Try again in a moment.';
  }
  return 'Check your connection to your node and try again.';
}

function Invitation({ people }: { people: PersonActions }) {
  const { base, color, s } = useStyles();
  const { account } = useChat();
  const [grant, setGrant] = useState<PersonInvite | null>(null);
  const [working, setWorking] = useState<'share' | 'cancel' | null>(null);
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const pending = useRef(false);

  // Keep the private link only while this sheet is open. A dismissed share
  // sheet can be retried with the very same link, without replacing the grant.
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    if (!grant) return;
    function expire() {
      setGrant(null);
      setNotice('This invitation expired. Share a new one.');
    }
    const timer = setTimeout(expire, Math.max(0, grant.expiresAt - Date.now()));
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active' && Date.now() >= grant.expiresAt) expire();
    });
    return () => { clearTimeout(timer); sub.remove(); };
  }, [grant]);

  async function share() {
    if (pending.current) return;
    pending.current = true;
    const attempt = ++generation.current;
    setWorking('share');
    setNotice('');
    try {
      const invitation = grant ?? await people.invite();
      if (attempt !== generation.current) return;
      if (Date.now() >= invitation.expiresAt) {
        setGrant(null);
        setNotice('This invitation expired. Share a new one.');
        return;
      }
      const url = nodeLink(invitation);
      setGrant(invitation);
      if (AppState.currentState !== 'active') return;
      try {
        await Share.share({ message: nodeMessage(url) });
      } catch {
        setNotice('Couldn’t open sharing. Tap Share again to retry.');
      }
    } catch (error) {
      setNotice(failure(error));
    } finally {
      pending.current = false;
      setWorking(null);
    }
  }

  async function cancel() {
    if (pending.current || !grant) return;
    pending.current = true;
    setWorking('cancel');
    try {
      await people.cancel(grant);
      setGrant(null);
      setNotice('Invitation canceled. Already paired devices keep their access.');
    } catch (error) {
      if (error instanceof NodeError && error.status === 409) setGrant(null);
      setNotice(failure(error));
    } finally {
      pending.current = false;
      setWorking(null);
    }
  }

  const disabled = !!working;
  return (
    <>
      {grant ? <>
        <View style={s.card}>
          <SymbolView name="link" size={36} tintColor={color.primary} />
          <Text style={[base.title, s.center]}>Single-use node invitation</Text>
          <Text style={[base.copy, s.center]}>Expires {new Date(grant.expiresAt).toLocaleString(undefined,
            { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</Text>
        </View>
        <Text style={base.copy}>Anyone with this link can use it once, even after you close this screen. Send a new invite for each person.</Text>
      </> : <>
        <WelcomeArt invite />
        <Text accessibilityRole="header" style={s.heading}>Invite someone to your node?</Text>
        <Text style={[base.copy, s.center]}>{accountInviteDetails}</Text>
        <View style={s.host}>
          <Text style={base.title}>Hosted by {account.name}</Text>
          <Text style={base.note}>You’ll store their messages and media on your node.</Text>
          <Text selectable style={base.note}>{account.id}</Text>
        </View>
        <Text style={[base.note, s.center]}>{accountInvitePrivacy}</Text>
      </>}
      {!!notice && <Text accessibilityRole="alert" style={[base.copy, { color: color.warning }]}>{notice}</Text>}
      <Pressable accessibilityRole="button" testID={grant ? 'reshare-person' : 'share-person'}
        onPress={share} disabled={disabled} accessibilityState={{ disabled, busy: working === 'share' }}
        style={({ pressed }) => [s.primary, (pressed || disabled) && base.pressed]}>
        {working === 'share' ? <ActivityIndicator color={color.onPrimary} /> : <>
          <SymbolView name="square.and.arrow.up" size={20} tintColor={color.onPrimary} weight="semibold" />
          <Text style={[base.title, s.center, { flexShrink: 1, color: color.onPrimary }]}>{grant ? 'Share again' : 'Create and share invitation'}</Text>
        </>}
      </Pressable>
      {grant ? <Pressable accessibilityRole="button" testID="cancel-person" disabled={!!working} onPress={cancel}
        style={({ pressed }) => [s.secondary, pressed && base.pressed]}>
        {working === 'cancel' ? <ActivityIndicator color={color.error} /> :
          <Text style={[base.title, { color: color.error }]}>Cancel invitation</Text>}
      </Pressable> : null}
    </>
  );
}

export function NodeInvitationSheet({ people, close }: { people: PersonActions; close: () => void }) {
  const { s } = useStyles();
  const { setBusy } = useChat();
  useEffect(() => {
    setBusy(true);
    return () => setBusy(false);
  }, [setBusy]);
  return (
    <Sheet title={accountInviteTitle} close={close}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={s.sheet} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Invitation people={people} />
      </ScrollView>
    </Sheet>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  sheet: { width: '100%', maxWidth: 460, alignSelf: 'center', padding: 20, paddingBottom: 44, gap: 18 },
  heading: { ...base.heading, fontSize: 26, textAlign: 'center' },
  host: { padding: 16, borderRadius: 16, backgroundColor: color.panel, gap: 6 },
  primary: { ...base.center, backgroundColor: color.primary, flexDirection: 'row', gap: 9, borderRadius: 16, minHeight: 54, padding: 12 },
  secondary: { ...base.center, minHeight: 44 },
  center: { textAlign: 'center' },
  card: { backgroundColor: color.surface, borderRadius: 22, minHeight: 160, padding: 18,
    alignItems: 'center', justifyContent: 'center', gap: 10 },
}));
