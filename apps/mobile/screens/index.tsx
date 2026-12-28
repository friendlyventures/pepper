import { useEffect, useState } from 'react';
import { BackHandler, Keyboard, Linking, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';

import { parseInvitation } from '../contactLink';
import { parseSignInInput } from '../invitationLink';
import { signInFirst } from '../mobileInvitation';
import type { PairProps } from '../model';
import { parseNodeLink } from '../nodeLink';
import { showAlert } from '../showAlert';
import { JoinNode } from './JoinNode';
import { PairScanner } from './PairScanner';
import { Screen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { IconButton, Mark, noScrollIndicators } from './ui';
import { WelcomeArt, Wordmark } from './WelcomeArt';

type Step = 'start' | 'host' | 'scan' | 'paste' | 'link';
const guide = 'https://peppermessenger.com/setup';

export function PairScreen({ initialLink, connect, setReviewing, tryDemo, contactLink, dismissInvitation, onInvitation }: PairProps) {
  const { base, color, s } = useStyles();
  const node = parseNodeLink(initialLink);
  const contact = contactLink && parseInvitation(contactLink);
  const [step, setStep] = useState<Step>('start');
  const [input, setInput] = useState('');
  const reviewing = !!node || !!input;
  useEffect(() => { setReviewing(reviewing); }, [reviewing, setReviewing]);

  function show(next: Step) {
    Keyboard.dismiss();
    setInput('');
    setStep(next);
  }

  useEffect(() => {
    if (node || step === 'start') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { show('start'); return true; });
    return () => sub.remove();
  }, [node, step]);

  function accept(url: string) {
    show('start');
    onInvitation(url);
  }

  function paste(value: string) {
    const link = parseSignInInput(value);
    if (link.type === 'node' || link.type === 'contact') accept(link.url);
    else setInput(value);
  }

  if (node) return <JoinNode link={node} connect={connect} hasContact={!!contact} cancel={() => setReviewing(false)} />;

  const scan = <Pressable accessibilityRole="button" testID="pair-scan" onPress={() => show('scan')}
    style={({ pressed }) => [s.button, step === 'paste' ? s.secondary : s.primary, pressed && base.pressed]}>
    <SymbolView name="qrcode.viewfinder" size={22} tintColor={step === 'paste' ? color.primary : color.onPrimary} weight="semibold" />
    <Text style={[s.label, step !== 'paste' && s.white]}>Scan QR code</Text>
  </Pressable>;
  const manual = <Pressable accessibilityRole="button" testID="pair-manual" onPress={() => show('paste')}
    style={({ pressed }) => [s.button, pressed && base.pressed]}>
    <Text style={s.label}>Paste a link or node ID</Text>
  </Pressable>;

  return (
    <Screen navigation={step !== 'start' && <IconButton name="chevron.left" label="Back to welcome" onPress={() => show('start')} />}>
      <ScrollView {...noScrollIndicators} key={step} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive" contentContainerStyle={s.page}>
        <View style={s.content}>
          {step === 'scan' ? <>
            <PairScanner onInvitation={accept} />
            {manual}
          </> : step === 'paste' ? <>
            <Text accessibilityRole="header" style={base.heading}>Open a link</Text>
            <Text style={base.copy}>Paste your invitation, or use your node ID to sign in with a passkey.</Text>
            <TextInput testID="pair-link" accessibilityLabel="Pepper link or node ID" secureTextEntry autoFocus
              style={s.input} value={input} placeholder="Link or node ID" onChangeText={paste}
              autoCorrect={false} autoCapitalize="none" autoComplete="off" keyboardType="url"
              placeholderTextColor={color.muted} />
            {!!input && <Text accessibilityRole="alert" style={[base.copy, { color: color.error }]}>
              {parseSignInInput(input).type === 'desktop' ? signInFirst : 'Paste a complete Pepper link or a 64-character node ID.'}
            </Text>}
            {scan}
          </> : step === 'link' ? <>
            <Text accessibilityRole="header" style={s.title}>Link this device</Text>
            <Text style={s.intro}>Scan your node’s QR code or paste its public ID. You’ll need your passkey to sign in.</Text>
            {scan}
            {manual}
          </> : step === 'host' ? <>
            <WelcomeArt invite />
            <Text accessibilityRole="header" style={s.title}>Set up your node</Text>
            <Text style={s.intro}>Your node stores your chats and media. Run it on a computer you keep online.</Text>
            <Pressable accessibilityRole="link" onPress={() => Linking.openURL(guide).catch(() =>
              showAlert('Open this guide on your computer', guide))}
              style={({ pressed }) => [s.button, s.primary, pressed && base.pressed]}>
              <Text style={[s.label, s.white]}>Open setup guide</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => Share.share({ message: guide }).catch(() =>
              showAlert('Open this guide on your computer', guide))}
              style={({ pressed }) => [s.button, s.secondary, pressed && base.pressed]}>
              <SymbolView name="square.and.arrow.up" size={19} tintColor={color.primary} />
              <Text style={s.label}>Share setup guide</Text>
            </Pressable>
            <Text selectable style={[base.note, s.center]}>{guide}</Text>
            <Text style={s.intro}>Ready? Scan the private QR code on your node’s setup page.</Text>
            {scan}
            {manual}
          </> : <>
            <View style={s.hero}>
              {contact ? <>
                <WelcomeArt />
                <Text accessibilityRole="header" style={s.title}>Chat with {contact.name}</Text>
                <Text style={s.intro}>Sign in or set up your own node. We’ll reopen this link for you to review.</Text>
              </> : <>
                <Mark />
                <Wordmark />
                <Text style={s.intro}>A place for your people.</Text>
              </>}
            </View>
            <Pressable accessibilityRole="button" testID="pair-setup" onPress={() => show('host')}
              style={({ pressed }) => [s.button, s.primary, pressed && base.pressed]}>
              <Text style={[s.label, s.white]}>{contact ? 'Set up my own node' : 'Get started'}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" testID="pair-link-device" onPress={() => show('link')}
              style={({ pressed }) => [s.button, s.secondary, pressed && base.pressed]}>
              <Text style={s.label}>Link this device</Text>
            </Pressable>
            {!contact && <Pressable accessibilityRole="button" onPress={() => show('paste')}
              style={({ pressed }) => [s.button, pressed && base.pressed]}>
              <Text style={s.label}>I have an invite</Text>
            </Pressable>}
            {contact ? <Pressable accessibilityRole="button" onPress={dismissInvitation}
              style={({ pressed }) => [s.button, pressed && base.pressed]}>
              <Text style={base.copy}>Dismiss contact link</Text>
            </Pressable> : <Pressable accessibilityRole="button" testID="try-demo" onPress={tryDemo}
              accessibilityHint="Explore Pepper on this device without a server."
              style={({ pressed }) => [s.button, pressed && base.pressed]}>
              <Text style={base.copy}>Try a demo</Text>
            </Pressable>}
          </>}
        </View>
      </ScrollView>
    </Screen>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  page: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  content: { width: '100%', maxWidth: 420, gap: 10, justifyContent: 'center', flexGrow: 1 },
  hero: { justifyContent: 'center', flexGrow: 1, paddingVertical: 24 },
  title: { ...base.heading, textAlign: 'center', fontSize: 28, marginTop: 14 },
  center: { textAlign: 'center' },
  intro: { fontSize: 17, color: color.muted, textAlign: 'center', lineHeight: 24, maxWidth: 340, alignSelf: 'center', marginVertical: 6 },
  input: { color: color.text, fontSize: 16, padding: 15, minHeight: 54, backgroundColor: color.surface, borderRadius: 16, marginVertical: 12 },
  button: { ...base.center, minHeight: 48, borderRadius: 17, flexDirection: 'row', gap: 9, padding: 12 },
  primary: { minHeight: 54, backgroundColor: color.primary },
  secondary: { minHeight: 54, backgroundColor: color.surface },
  label: { ...base.title, textAlign: 'center', color: color.primary, flexShrink: 1 },
  white: { color: color.onPrimary },
}));
