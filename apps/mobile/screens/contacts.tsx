import { requireNativeView } from 'expo';
import { useRouter } from 'expo-router';
import { Sheet, useScreen } from './Screen';
import { SymbolView } from './symbols';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Modal, Platform, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View,
  type NativeSyntheticEvent, type ViewProps,
} from 'react-native';
import { showAlert } from '../showAlert';

import { useChat } from '../chatContext';
import { alreadyPairedHint, classifyInvitationLink, contactMessage } from '../invitationLink';
import { recoveryHint } from '../mobileInvitation';
import { NodeError } from '../nodeApi';
import type { ContactActions, Person } from '../model';
import { themedStyles } from './theme';
import { Avatar, ButtonFace, ControlSurface, noScrollIndicators, useLiquidGlass } from './ui';

const Menu = Platform.OS === 'ios' || Platform.OS === 'android'
  ? requireNativeView<ViewProps & {
      onContactAction: (event: NativeSyntheticEvent<{ action: 'add' | 'share' }>) => void;
    }>('PepperActions', 'ContactMenuView')
  : null;

export function contactFailure(error: unknown, protectedLink = false) {
  if (error instanceof NodeError) {
    if (protectedLink && [400, 404, 422].includes(error.status)) return 'Update your node to use invitations with a code.';
    if (error.status === 404) return 'Update your node to use contact invitations.';
    if (error.status === 401) return 'Pair this device with your node again.';
    if (error.status === 429) return 'Too many pending requests or invitations. Try again later.';
    if ([400, 403, 409].includes(error.status)) return 'Check your requests in Chats or ask for a new contact link.';
  }
  return 'Check your connection to your node and try again.';
}

function Identity({ person }: { person: Person }) {
  const { base, color, s } = useStyles();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        accessibilityHint={expanded ? 'Hide full account ID' : 'Show full account ID'}
        onPress={() => setExpanded(value => !value)}
        style={({ pressed }) => [s.row, pressed && base.pressed]}>
        <Avatar person={person} size={42} />
        <View style={s.flex}>
          <Text style={base.title}>{person.name}</Text>
          {!!person.viaGroupName && <Text style={base.note}>From {person.viaGroupName}</Text>}
          <View style={s.row}>
            <Text style={[base.note, s.idLabel]}>Account ID</Text>
            <SymbolView name={expanded ? 'chevron.up' : 'chevron.down'} size={12} tintColor={color.muted} />
          </View>
        </View>
      </Pressable>
      {expanded && <Text selectable style={s.id}>{person.id}</Text>}
    </>
  );
}

type ShareAttempt = { prepare: () => void; close: () => void };

export function useContactShare(requests?: ContactActions, created?: () => void) {
  const [attempt, setAttempt] = useState<ShareAttempt>();
  const [notice, setNotice] = useState(false);
  const active = useRef<ShareAttempt | null>(null);
  useEffect(() => () => active.current?.close(), []);

  function share() {
    if (!requests || active.current) return;
    setNotice(false);
    const ios = Platform.OS === 'ios';
    let phase: 'opening' | 'inviting' | 'sharing' | 'failed' = 'opening';
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const state = AppState.addEventListener('change', next => {
      // Opening an extension can background the app. Keep blocking updates
      // until the native sheet actually finishes or the user cancels.
      if (next === 'background' && phase !== 'sharing') close();
    });
    const close = () => {
      if (active.current !== current) return;
      active.current = null;
      clearTimeout(deadline);
      state.remove();
      requests.setSharing(false);
      setAttempt(undefined);
    };
    const prepare = async () => {
      if (active.current !== current || phase !== 'opening') return;
      phase = 'inviting';
      clearTimeout(deadline);
      try {
        const url = await requests.invite();
        if (active.current !== current || AppState.currentState !== 'active') return close();
        phase = 'sharing';
        await Share.share({ message: contactMessage(url) });
        if (active.current !== current) return;
        close();
        if (created) created();
        else setNotice(true);
      } catch (error) {
        if (active.current !== current || AppState.currentState !== 'active') return close();
        if (phase === 'sharing') created?.();
        const message = phase === 'sharing' ? 'Couldn’t open the share sheet. Try again.' : contactFailure(error);
        phase = 'failed';
        showAlert('Could not share contact', message, [{ text: 'OK', onPress: close }], { onDismiss: close });
      }
    };
    const current = { prepare, close };
    active.current = current;
    requests.setSharing(true);
    setAttempt(current);
    // iOS needs a stable presenter after either menu. If UIKit refuses the
    // modal, release the lock without ever asking for a one-use invitation.
    if (ios) deadline = setTimeout(() => {
      if (active.current !== current || phase !== 'opening') return;
      close();
      if (AppState.currentState === 'active') showAlert('Could not share contact', 'Please try again.');
    }, 5000);
    else void prepare();
  }

  const progress = Platform.OS === 'ios' && attempt && <ShareProgress {...attempt} />;
  return { sharing: !!attempt, share, progress, notice, dismissNotice: () => setNotice(false) };
}

// Android can resolve Share.share as soon as the chooser opens. Give the
// sender the full reading time once they return to Pepper.
export function ContactLinkNotice({ dismiss, beforeManage }: { dismiss: () => void; beforeManage?: () => void }) {
  const router = useRouter();
  const { base, color, s } = useStyles();
  const { bottom, paddingLeft, paddingRight } = useScreen();
  const glass = useLiquidGlass();
  const hide = useRef(dismiss);
  useEffect(() => { hide.current = dismiss; }, [dismiss]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function update(state: typeof AppState.currentState) {
      clearTimeout(timer);
      if (state === 'active') timer = setTimeout(() => hide.current(), 5000);
    }
    update(AppState.currentState);
    const sub = AppState.addEventListener('change', update);
    return () => { clearTimeout(timer); sub.remove(); };
  }, []);
  return <View pointerEvents="box-none" style={[s.notice, { bottom: bottom + 12, left: paddingLeft + 12, right: paddingRight + 12 }]}>
    <Pressable accessibilityRole="button" accessibilityLiveRegion="polite" accessibilityLabel="Contact link created. Manage invitations"
      testID="manage-contact-link" onPress={() => { dismiss(); beforeManage?.(); router.push('/invitations'); }}
      style={({ pressed }) => [{ maxWidth: '94%' }, !glass && pressed && base.pressed]}>
      <ButtonFace style={[s.row, s.toast, !glass && s.outline]} radius={24} fallback={color.surface}>
        <Text style={[base.copy, { color: color.text, flexShrink: 1 }]}>Contact link created</Text>
        <Text style={s.action}>Manage</Text>
      </ButtonFace>
    </Pressable>
  </View>;
}

function ShareProgress({ prepare, close }: ShareAttempt) {
  const { base, color, s } = useStyles();
  const { bottom, paddingLeft, paddingRight } = useScreen();
  return <Modal transparent onShow={prepare} onRequestClose={close}>
    <View style={[s.progress, { paddingBottom: bottom + 16, paddingLeft, paddingRight }]}>
      <View style={[s.row, s.pill]} accessibilityViewIsModal onAccessibilityEscape={close}>
        <ControlSurface radius={24} fallback={color.surface} />
        <ActivityIndicator color={color.primary} />
        <Text style={[base.copy, s.preparing]} accessibilityLiveRegion="polite">Preparing contact link…</Text>
        <Pressable accessibilityRole="button" onPress={close} style={[base.center, s.cancel]}>
          <Text style={s.action}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  </Modal>;
}

export function ContactMenu({ requests, share, sharing }: { requests: ContactActions; share: () => void; sharing: boolean }) {
  const { base, color, s } = useStyles();
  if (!Menu) return null;
  return (
    <View style={[base.action, Platform.OS === 'android' && s.ripple]}>
      {Platform.OS === 'ios' && <ControlSurface radius={22} fallback={color.surface} />}
      {sharing && Platform.OS === 'android' ? <ActivityIndicator color={color.primary} accessibilityLabel="Preparing invitation" /> : <>
        <SymbolView name="ellipsis" tintColor={Platform.OS === 'android' ? color.text : color.primary} weight="semibold" size={22} />
        <Menu style={StyleSheet.absoluteFill}
          {...Platform.select({ android: {
            accessible: true, accessibilityLabel: 'More', accessibilityRole: 'button' as const, testID: 'contact-menu',
          } })}
          onContactAction={({ nativeEvent }) => {
            if (nativeEvent.action === 'add') requests.add();
            if (nativeEvent.action === 'share') void share();
          }} />
      </>}
    </View>
  );
}

function IncomingRequest({ requests, person }: { requests: ContactActions; person: Person }) {
  const { base, color, s } = useStyles();
  const pending = useRef(false);
  const [status, setStatus] = useState('');

  async function respond(action: 'approve' | 'decline') {
    if (pending.current) return;
    pending.current = true;
    setStatus(action === 'approve' ? 'Accepting…' : 'Declining…');
    try {
      await requests.change({ action, peer: person.id });
      setStatus(action === 'approve' ? 'Contact added' : 'Request declined');
    } catch (error) {
      pending.current = false;
      setStatus('');
      showAlert('Could not update request', contactFailure(error));
    }
  }

  return <View style={s.card}>
    <Identity person={person} />
    {status ? <Text accessibilityLiveRegion="polite" style={base.copy}>{status}</Text> :
      <View style={s.row}>
        <Pressable accessibilityRole="button" onPress={() => respond('decline')}
          style={({ pressed }) => [s.button, s.flex, pressed && base.pressed]}>
          <Text style={[s.action, { color: color.error }]}>Decline</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={() => respond('approve')}
          style={({ pressed }) => [s.button, s.flex, s.primary, pressed && base.pressed]}>
          <Text style={s.onPrimary}>Accept</Text>
        </Pressable>
      </View>}
  </View>;
}

export function GroupMemberAction({ groupId, person, state, requests }: {
  groupId: string; person: Person; state: 'contact' | 'outgoing' | 'incoming' | 'request'; requests?: ContactActions;
}) {
  const router = useRouter();
  const { base, s } = useStyles();
  const [status, setStatus] = useState('');
  const phase = useRef<'idle' | 'confirming' | 'sending'>('idle');
  // The roster or request can change beneath a native confirmation alert.
  useEffect(() => () => { phase.current = 'idle'; }, []);

  function open() {
    if (state === 'contact') return router.push({ pathname: '/conversation', params: { peer: person.id } });
    if (state !== 'request' || !requests || phase.current !== 'idle') return;
    phase.current = 'confirming';
    const cancel = () => { phase.current = 'idle'; };
    showAlert('Connect with ' + person.name + '?', 'You can message each other privately once they accept.', [
      { text: 'Cancel', style: 'cancel', onPress: cancel },
      { text: 'Send request', onPress: async () => {
        if (phase.current !== 'confirming') return;
        phase.current = 'sending';
        setStatus('Sending request…');
        try {
          await requests.change({ action: 'requestGroup', group: groupId, peer: person.id });
          setStatus('Request sent');
        } catch (error) {
          if (phase.current !== 'sending') return;
          phase.current = 'idle';
          setStatus('');
          showAlert('Couldn’t send request', error instanceof NodeError && [400, 403, 404, 409, 422].includes(error.status)
            ? 'Check that you’re both still in the group and your nodes are up to date.' : contactFailure(error));
        }
      } },
    ], { onDismiss: cancel });
  }

  if (state === 'incoming') {
    const incoming = requests?.incoming.find(p => p.id === person.id);
    return incoming && requests ? <View style={s.request}>
      <Text style={base.note}>Verify this person’s account ID before accepting.</Text>
      <IncomingRequest person={incoming} requests={requests} />
    </View> : null;
  }
  if (state === 'outgoing' || status) {
    return <Text accessibilityLiveRegion="polite" style={[s.button, s.description]}>{status || 'Request sent'}</Text>;
  }
  return <Pressable accessibilityRole="button" testID="group-member-action" onPress={open}
    style={({ pressed }) => [s.button, s.primary, pressed && base.pressed]}>
    <Text style={s.onPrimary}>{state === 'contact' ? 'Message' : 'Request to connect'}</Text>
  </Pressable>;
}

export function IncomingRequests({ requests }: { requests: ContactActions }) {
  const { base, s } = useStyles();
  if (!requests.incoming.length) return null;
  return <View style={s.tools}>
    <Text accessibilityRole="header" style={s.label}>Contact requests</Text>
    <Text style={base.note}>Verify each person’s account ID before accepting.</Text>
    {requests.incoming.map(person => <IncomingRequest key={person.id} person={person} requests={requests} />)}
  </View>;
}

export function OutgoingRequests({ people }: { people: Person[] }) {
  const { base, color, s } = useStyles();
  if (!people.length) return null;

  return (
    <View style={s.tools}>
      <Text accessibilityRole="header" style={s.label}>Pending</Text>
      <Text style={base.note}>You can chat once the other person approves your request.</Text>
      {people.map(person => (
        <View key={person.id} style={[s.card, s.row]}>
          <Avatar person={person} size={38} />
          <View style={s.flex}>
            <Text style={base.title}>{person.name}</Text>
            <Text style={base.note}>{person.id.slice(0, 12)}…{person.id.slice(-8)}</Text>
          </View>
          <SymbolView name="clock" tintColor={color.muted} size={18} />
        </View>
      ))}
    </View>
  );
}

type ContactFormProps = {
  link: string; change: (link: string) => void; notice?: string; requests: ContactActions; close: () => void;
};

export function AddContact(props: ContactFormProps) {
  const [pending, setPending] = useState(false);
  return <Sheet title={classifyInvitationLink(props.link).type === 'contact' ? 'Contact link' : 'Add contact'}
    close={props.close} pending={pending}>
    <ContactForm {...props} pending={pending} setPending={setPending} />
  </Sheet>;
}

export function ContactForm({ link, change, notice, requests, close, pending, setPending }: ContactFormProps & {
  pending: boolean; setPending: (pending: boolean) => void;
}) {
  const { base, color, s } = useStyles();
  const { contacts, account, nodeId } = useChat();
  const [error, setError] = useState('');
  const parsed = classifyInvitationLink(link);
  const invitation = parsed.type === 'contact' ? parsed.contact : null;
  const [pin, setPin] = useState('');
  const ready = !pending && (!invitation?.protected || /^[0-9]{6}$/.test(pin));
  const hint = parsed.type === 'node' ? (nodeId === parsed.node.id ? 'You’re already signed in on this node.'
    : parsed.node.code ? alreadyPairedHint : recoveryHint)
    : parsed.type === 'desktop' ? 'Use Link desktop to sign in on your computer.'
      : 'Paste the complete contact link or ask the sender for a new one.';
  const id = invitation?.id;
  const existing = id === account.id ? 'This is your own invitation.'
    : contacts.some(person => person.id === id) ? 'You’re already contacts.'
    : requests.outgoing.some(person => person.id === id) ? 'Your request is pending.'
    : requests.incoming.some(person => person.id === id) ? 'Review this person’s request in Chats.' : '';

  async function submit() {
    if (!invitation || existing || !ready) return;
    setPending(true);
    try {
      const contact = { peer: invitation.id, name: invitation.name, code: invitation.code };
      await requests.change(invitation.protected
        ? { ...contact, action: 'requestProtected', pin }
        : { ...contact, action: 'request' });
      close();
    } catch (reason) {
      setError(contactFailure(reason, invitation.protected));
    } finally {
      setPending(false);
    }
  }

  return (
    <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={s.sheet}>
      {!!notice && <Text accessibilityRole="alert" style={s.error}>{notice}</Text>}
      {invitation ? (
        <>
          <View style={s.contact}>
            <Avatar person={invitation} size={84} />
            <Text accessibilityRole="header" style={s.heading}>Connect with {invitation.name}?</Text>
            <Text style={s.description}>{existing || 'You’ll stay on your node. Sending a request shares your name and public account ID.'}</Text>
          </View>
          {!existing && <>
            <View style={s.card}>
              <Text style={base.title}>Check this link with the sender</Text>
              <Text style={base.note}>The name comes from the link. Confirm the account ID before sending.</Text>
              <Text selectable style={s.id}>{invitation.id}</Text>
            </View>
            {invitation.protected && <View style={s.code}>
              <Text style={base.title}>Invitation code</Text>
              <Text style={base.copy}>Enter the six digits shared separately. The sender still needs to approve your request.</Text>
              <TextInput accessibilityLabel="Invitation code" testID="contact-invitation-code" style={[s.input, s.pin]}
                value={pin} editable={!pending} onChangeText={value => { if (/^[0-9]{0,6}$/.test(value)) setPin(value); setError(''); }}
                keyboardType="number-pad" secureTextEntry autoComplete="off" autoCorrect={false} />
            </View>}
            <Text style={s.description}>Sending as {account.name}</Text>
          </>}
          {error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          {!existing && (
            <Pressable accessibilityRole="button" disabled={!ready} testID="send-contact-request" onPress={submit}
              style={({ pressed }) => [s.button, s.primary, (!ready || pressed) && base.pressed]}>
              {pending ? <ActivityIndicator color={color.onPrimary} /> : <Text style={s.onPrimary}>Send contact request</Text>}
            </Pressable>
          )}
          <Pressable accessibilityRole="button" disabled={pending} onPress={close}
            style={({ pressed }) => [s.button, pressed && base.pressed]}>
            <Text style={s.action}>{existing ? 'Done' : 'Not now'}</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={base.copy}>Ask your friend to choose “Share my contact” in New message, then paste their link here.</Text>
          <TextInput testID="paste-contact" accessibilityLabel="Paste a contact link" autoFocus
            placeholder="Paste a contact link" placeholderTextColor={color.muted} value={link} onChangeText={change}
            secureTextEntry autoCapitalize="none" autoCorrect={false}
            autoComplete="off" style={s.input} />
          {!!link && <Text accessibilityRole="alert" style={s.error}>{hint}</Text>}
        </>
      )}
    </ScrollView>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  progress: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  pill: { maxWidth: '94%', paddingHorizontal: 18 },
  notice: { position: 'absolute', zIndex: 10, alignItems: 'center' },
  toast: { minHeight: 48, paddingVertical: 10, paddingHorizontal: 18 },
  outline: { borderColor: color.line, borderWidth: StyleSheet.hairlineWidth },
  code: { gap: 8 },
  pin: { fontSize: 22, letterSpacing: 5, textAlign: 'center' },
  preparing: { flexShrink: 1 },
  cancel: { minHeight: 48 },
  tools: { marginHorizontal: 20, marginTop: 8, gap: 9 },
  request: { gap: 9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex: { flex: 1 },
  ripple: { overflow: 'hidden' },
  action: { color: color.primary, fontWeight: '600', fontSize: 15, flexShrink: 1 },
  label: { ...base.title, marginTop: 10 },
  card: { backgroundColor: color.surface, borderRadius: 18, padding: 16, gap: 9 },
  idLabel: { color: color.primary, flexShrink: 1 },
  id: { fontFamily: 'Menlo', fontSize: 14, lineHeight: 20, color: color.text },
  button: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 13, padding: 10 },
  primary: { backgroundColor: color.primary },
  onPrimary: { ...base.title, color: color.onPrimary },
  sheet: { width: '100%', maxWidth: 460, alignSelf: 'center', padding: 20, gap: 14 },
  contact: { alignItems: 'center', gap: 12, paddingVertical: 24 },
  heading: { ...base.heading, fontSize: 26, textAlign: 'center' },
  description: { ...base.copy, textAlign: 'center' },
  input: { padding: 15, borderRadius: 14, backgroundColor: color.surface, color: color.text, fontSize: 16 },
  error: { ...base.copy, color: color.error },
}));
