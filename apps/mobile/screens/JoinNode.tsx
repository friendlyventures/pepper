import { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { enterNode, NodeError } from '../nodeApi';
import type { NodeLink } from '../nodeLink';
import type { PairProps } from '../model';
import { validDisplayName } from '../pairing';
import { PasskeyError } from '../passkeys';
import { ProfilePhoto } from './ProfilePhoto';
import { Screen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar, IconButton, noScrollIndicators } from './ui';
import { WelcomeArt } from './WelcomeArt';

function failure(error: unknown, creating: boolean) {
  if (error instanceof PasskeyError) return error.message;
  if (error instanceof NodeError) {
    if (error.status === 401) return creating
      ? 'This invitation has expired or was used. Ask for a new one, or sign in if you already joined.'
      : 'This node couldn’t verify that passkey. Try again with the passkey you saved here.';
    if (error.status === 410) return 'Registration is closed. Use your passkey to sign in to an existing account.';
    if (error.status === 409 && creating) return 'That display name is taken. Go back and choose another name.';
    if (error.status === 400 && creating) return 'Go back and try a different name.';
    if (error.status === 429) return 'This node can’t accept more requests right now. Try again later.';
    if (error.status === 404) return 'Ask the node owner to update their server to support passkeys.';
  }
  return 'Couldn’t connect to this node. Check your connection and try again.';
}

type Stage = 'review' | 'profile' | 'passkey';

export function JoinNode({ link, connect, cancel, hasContact }: {
  link: NodeLink; connect: PairProps['connect']; cancel: () => void; hasContact: boolean;
}) {
  const { base, color, s } = useStyles();
  const [stage, setStage] = useState<Stage>('review');
  const [password, setPassword] = useState<string>();
  const [input, setInput] = useState('');
  const [photo, setPhoto] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const name = input.trim();
  const review = stage === 'review';
  const profile = stage === 'profile';
  const invite = review && !!link.code;
  const disabled = pending || picking || (!review && !validDisplayName(name)) || (stage === 'passkey' && password === '');
  const hint = profile && !validDisplayName(name) && name ? 'Use a shorter name without special formatting.' : error;
  const person = { id: 'new-account', name, photo };

  function move(next: Stage) {
    Keyboard.dismiss();
    setError('');
    setStage(next);
    if (next === 'review') setPassword(undefined);
  }

  function back() {
    if (pending || picking) return;
    if (review) cancel();
    else move(profile ? 'review' : 'profile');
  }

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => sub.remove();
  });

  async function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    setPending(true);
    setError('');
    const creating = stage === 'passkey';
    try {
      await connect(async () => {
        const device = await enterNode(link, creating ? name : undefined, creating ? password : undefined);
        return { ...device, nodeId: link.id };
      }, creating ? photo : undefined, creating);
    } catch (reason) {
      if (creating && reason instanceof NodeError && reason.status === 403) {
        setError(password ? 'Incorrect registration password. Try again.' : '');
        setPassword('');
      } else setError(failure(reason, creating));
      setPending(false);
    }
  }

  const action = invite ? 'Accept invitation' : profile ? 'Continue' : review ? 'Sign in with passkey' : 'Create passkey';
  return (
    <Screen title={profile ? 'Your profile' : invite ? 'Node invitation' : 'Your account'}
      navigation={!pending && !picking && <IconButton name="chevron.left" label="Back" onPress={back} />}>
      <ScrollView {...noScrollIndicators} key={stage} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive" contentContainerStyle={s.page}>
        <View testID="account-review" style={s.content}>
          <View style={s.body}>
            {profile ? <>
              <ProfilePhoto setup person={person} disabled={pending}
                busy={picking} setBusy={setPicking} onChange={value => setPhoto(value ?? undefined)} />
              <Text style={[base.title, { marginTop: 12 }]}>Your name</Text>
              <TextInput testID="account-name" accessibilityLabel="Display name" placeholder="Your display name"
                value={input} onChangeText={value => { setInput(value); setError(''); }} editable={!pending}
                style={s.input} placeholderTextColor={color.muted} autoCapitalize="words" autoCorrect={false}
                maxLength={100} returnKeyType="done" onSubmitEditing={() => { if (!disabled) move('passkey'); }} />
            </> : <>
              {invite ? <WelcomeArt invite /> : <View style={s.icon}>
                <SymbolView name="person.badge.key.fill" size={38} tintColor={color.primary} />
              </View>}
              <Text accessibilityRole="header" style={s.title}>
                {invite ? 'You’re invited' : review ? 'Welcome back' : 'Save your passkey'}
              </Text>
              <Text style={[base.copy, s.center]}>
                {invite ? 'Only create an account here if you trust the host. They can read your messages and view your media.'
                  : review ? 'Use the passkey you saved for this node to restore your chats and contacts.'
                    : 'Save your passkey in your password manager to sign in again on another device.'}
              </Text>
              {!review && <View style={s.identity}>
                <Avatar person={person} size={44} />
                <Text style={[base.title, { flex: 1 }]}>{name}</Text>
              </View>}
              <View style={s.account}>
                <Text style={base.note}>Node ID</Text>
                <Text selectable style={s.id}>{link.id}</Text>
              </View>
              {!review && password !== undefined && <>
                <Text style={base.copy}>Enter the registration password from this node’s host. You only need it to join.</Text>
                <TextInput accessibilityLabel="Registration password" autoFocus placeholder="Registration password"
                  autoCapitalize="none" autoCorrect={false} autoComplete="off" secureTextEntry
                  style={s.input} placeholderTextColor={color.muted} value={password} editable={!pending}
                  onChangeText={value => { setPassword(value); setError(''); }} />
              </>}
            </>}
          </View>
          {hasContact && <Text style={[base.note, s.center]}>We’ll reopen your contact link once you’re signed in.</Text>}
          {!!hint && <Text accessibilityRole="alert" style={[base.copy, { color: color.warning }]}>{hint}</Text>}
          <Pressable testID={invite ? 'account-create' : profile ? 'account-continue' : review ? 'account-recover' : 'account-submit'}
            accessibilityRole="button" disabled={disabled} accessibilityLabel={action}
            accessibilityState={{ disabled, busy: pending && !invite }}
            onPress={invite ? () => move('profile') : profile ? () => move('passkey') : submit}
            style={({ pressed }) => [s.primary, (pressed || disabled) && base.pressed]}>
            {pending && !invite ? <ActivityIndicator color={color.onPrimary} /> :
              <Text style={[base.title, s.center, { color: color.onPrimary }]}>{action}</Text>}
          </Pressable>
          {invite && <Pressable testID="account-recover" accessibilityRole="button" disabled={pending}
            accessibilityState={{ busy: pending }} onPress={submit}
            style={({ pressed }) => [s.secondary, pressed && base.pressed]}>
            {pending ? <ActivityIndicator color={color.primary} /> :
              <Text style={[base.title, s.center, { color: color.primary }]}>Sign in instead</Text>}
          </Pressable>}
          {review && !pending && <Pressable testID="account-cancel" accessibilityRole="button" onPress={cancel}
            style={({ pressed }) => [s.secondary, pressed && base.pressed]}>
            <Text style={base.copy}>Not now</Text>
          </Pressable>}
        </View>
      </ScrollView>
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', padding: 20 },
  content: { flexGrow: 1, width: '100%', maxWidth: 420, gap: 8 },
  body: { flexGrow: 1, justifyContent: 'center', gap: 12, paddingBottom: 20 },
  center: { textAlign: 'center' },
  title: { ...base.heading, fontSize: 28, textAlign: 'center' },
  icon: { ...base.center, alignSelf: 'center', width: 78, height: 78, borderRadius: 39, marginBottom: 8, backgroundColor: color.selection },
  account: { backgroundColor: color.panel, borderRadius: 16, padding: 14, gap: 6 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 8 },
  id: { color: color.text, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 13, lineHeight: 19 },
  input: { ...base.title, backgroundColor: color.surface, padding: 16, borderRadius: 15, minHeight: 54 },
  primary: { ...base.center, backgroundColor: color.primary, borderRadius: 17, minHeight: 54, padding: 12, marginTop: 10 },
  secondary: { ...base.center, minHeight: 44 },
}));
