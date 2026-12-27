import React, { useRef, useState } from 'react';
import { ActivityIndicator, Linking, requireNativeComponent, ScrollView, Text, View, type ViewProps } from 'react-native';

import { desktopAuth, desktopAuthError } from '../../shared/desktopAuth';
import { reviewSignIn } from '../../shared/invitations';
import { RegistrationPhoto, useRegistrationPhoto } from '../../shared/native/ProfilePhoto';
import { pickProfilePhoto, ProfileAvatar } from './ProfileAvatar';
import type { Invitation } from '../../../mobile/contactLink';
import type { Device } from '../../../mobile/model';
import { enterNode, NodeError } from '../../../mobile/nodeApi';
import type { NodeLink } from '../../../mobile/nodeLink';
import { validDisplayName } from '../../../mobile/pairing';
import { useDesktopLink } from '../../../mobile/useDesktopLink';
import { Button, Field, fieldFrame, Mark, Note, s, useColors, Wordmark } from './ui';

const LinkCode = requireNativeComponent<ViewProps & { link: string }>('PepperLinkCode');
const RegistrationPassword = requireNativeComponent<ViewProps & {
  enabled: boolean;
  textColor: string;
  onPasswordChange: (event: { nativeEvent: { text: string } }) => void;
  onPasswordSubmit: () => void;
}>('PepperRegistrationPassword');

export function SignIn({ node, setNode, invitation, setInvitation, connect, tryDemo }: {
  node: NodeLink | null; setNode: (node: NodeLink | null) => void;
  invitation: Invitation | null; setInvitation: (value: Invitation | null) => void;
  connect: (device: Device, initialPhoto?: string) => Promise<void>; tryDemo: () => void;
}) {
  const c = useColors();
  const [compact, setCompact] = useState(true);
  const [manual, setManual] = useState(false);
  const showPhone = !node && !manual;
  const phone = useDesktopLink('macos', showPhone, connect);
  const [link, setLink] = useState('');
  const [creating, setCreating] = useState(false);
  const [input, setInput] = useState('');
  const [password, setPassword] = useState<string>();
  const [challenge, setChallenge] = useState(0);
  const [connectingToNode, setConnectingToNode] = useState(false);
  const [error, setError] = useState('');
  const portrait = useRegistrationPhoto(node, creating, pickProfilePhoto, setError);
  const busy = connectingToNode || portrait.picking;
  const connecting = useRef(false);
  const name = input.trim();
  const invalid = creating && (!validDisplayName(name) || password === '');

  function review() {
    const target = reviewSignIn({ node, invitation, notice: '' }, link);
    if (target.notice) return setError(target.notice);
    setLink('');
    setError('');
    if (target.node) setNode(target.node);
    else setInvitation(target.invitation);
  }

  async function submit() {
    if (!node || invalid || busy || connecting.current) return;
    connecting.current = true;
    setConnectingToNode(true);
    setError('');
    try {
      const device = await enterNode(node, creating ? name : undefined, creating ? password : undefined);
      try {
        await connect(device, portrait.photo);
      } catch {
        portrait.clear();
        setCreating(false);
        setPassword(undefined);
        setError('Couldn’t save the account on this Mac. Unlock your keychain and sign in with your passkey.');
      }
    } catch (err) {
      if (creating && err instanceof NodeError && err.status === 403) {
        if (password) setError('Incorrect registration password. Try again.');
        setChallenge(previous => previous + 1);
        setPassword('');
      } else setError(desktopAuthError(err, creating, 'macos'));
    } finally {
      connecting.current = false;
      setConnectingToNode(false);
    }
  }

  function back() {
    if (connecting.current || busy) return;
    portrait.clear();
    if (creating) setCreating(false);
    else setNode(null);
    setPassword(undefined);
    setError('');
  }

  const setup = <Button label={desktopAuth.setupLabel} onPress={() => {
    void Linking.openURL(desktopAuth.setupURL).catch(() => setError(`Open ${desktopAuth.setupURL} in your browser.`));
  }} />;
  const request = invitation && <View style={[s.row, { backgroundColor: c.selection, borderRadius: 8, padding: 10 }]}>
    <View style={s.fill}><Note>{desktopAuth.contactHint(invitation.name)}</Note></View>
    <Button label="Dismiss" onPress={() => setInvitation(null)} />
  </View>;

  if (showPhone) {
    const size = compact ? 153 : 204;
    const gap = compact ? 6 : 12;
    const title = phone.busy ? 'Signing in…' : phone.code ? 'Check the code' : 'Sign in with your phone';
    return <ScrollView onLayout={event => setCompact(event.nativeEvent.layout.height < 420)}
      contentContainerStyle={[s.page, { paddingVertical: gap }]}>
      <View style={[s.form, s.center, { gap }]}>
        {request}
        <Text style={[s.title, { color: c.text }]}>{title}</Text>
        {phone.error ? <>
          <Text style={{ color: c.muted, textAlign: 'center', fontSize: 13 }}>{phone.error}</Text>
          <Button primary label="Get a new code" onPress={phone.refresh} />
        </> : phone.busy ? <ActivityIndicator color={c.primary} /> : phone.code ? <>
          <Text style={{ color: c.primary, fontSize: 36, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
            {phone.code.slice(0, 3)} {phone.code.slice(3)}
          </Text>
          <Text style={{ color: c.muted, textAlign: 'center', fontSize: 13 }}>
            Only approve if both codes match.
          </Text>
          <Button label="Get a new code" onPress={phone.refresh} />
        </> : <>
          <Text style={{ color: c.muted, textAlign: 'center', fontSize: 13, lineHeight: 18 }}>{desktopAuth.qrHint}</Text>
          <View style={[s.center, { width: size + 24, height: size + 24, borderRadius: 16, backgroundColor: 'white' }]}>
            {phone.url ? <LinkCode link={phone.url} accessibilityLabel="Phone sign-in QR code"
              style={{ width: size, height: size }} /> : <ActivityIndicator color={c.muted} />}
          </View>
        </>}
        {!phone.busy && <View style={s.center}>
          <Button label="Use a passkey or invitation" onPress={() => setManual(true)} />
          {setup}
          {!!error && <Note error>{error}</Note>}
          <Button label="Try a local demo" onPress={tryDemo} />
        </View>}
      </View>
    </ScrollView>;
  }

  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>
    <View style={s.form}>
      <View style={[s.center, { gap: 12, marginBottom: 2 }]}>
        {!creating && <Mark size={64} />}
        {!node ? <Wordmark /> : <Text style={[s.title, { color: c.text }]}>
          {creating ? 'Create your account' : node.code ? 'Join this node' : 'Welcome back'}
        </Text>}
      </View>
      {request}
      {!node ? <>
        <Note>{desktopAuth.prompt}</Note>
        <Field autoFocus placeholder={desktopAuth.placeholder} value={link}
          onChangeText={v => { setLink(v); setError(''); }} onSubmitEditing={review} />
        <Button primary label="Continue" disabled={!link.trim()} onPress={review} />
        {setup}
        <Button label="Sign in with your phone" onPress={() => { setManual(false); setError(''); }} />
      </> : <>
        {creating ? <>
          <Note>{desktopAuth.profileHint}</Note>
          <Field placeholder="Display name" value={input} autoFocus maxLength={100} editable={!busy}
            onChangeText={setInput} onSubmitEditing={submit} />
          {!!name && !validDisplayName(name) && <Note error>Choose a shorter name without special formatting.</Note>}
          {pickProfilePhoto && <RegistrationPhoto name={name} draft={portrait} busy={busy} Portrait={ProfileAvatar} Button={Button} />}
          {password !== undefined && <>
            <Note>This node requires a password to register. Ask its administrator for the password.</Note>
            <View style={[fieldFrame(c), { justifyContent: 'center' }]}>
              {/* Start each challenge with a fresh secure editor. Never echo a password back through props. */}
              <RegistrationPassword key={challenge} style={{ height: 18 }} enabled={!busy} textColor={c.text}
                onPasswordChange={e => setPassword(e.nativeEvent.text)} onPasswordSubmit={submit} />
            </View>
          </>}
        </> : <>
          <Note>{node.code ? desktopAuth.inviteHint : desktopAuth.recoveryHint}</Note>
          <Text selectable style={[s.note, { fontFamily: 'Menlo', color: c.muted }]}>{node.id}</Text>
          {node.code && <Button primary label="Create account" disabled={busy}
            onPress={() => { setCreating(true); setError(''); }} />}
        </>}
        <Button primary={creating || !node.code}
          label={connectingToNode ? 'Connecting…' : creating ? 'Save passkey and join' : 'Sign in with passkey'}
          disabled={busy || invalid} onPress={submit} />
        <Button label="Back" disabled={busy} onPress={back} />
      </>}
      {!!error && <Note error>{error}</Note>}
    </View>
  </ScrollView>;
}
