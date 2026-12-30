import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { approveDesktop, type DesktopHello, inspectDesktop } from '../desktopLink';
import type { Device, Person } from '../model';
import { NodeError } from '../nodeApi';
import { PasskeyError } from '../passkeys';
import { PairScanner } from './PairScanner';
import { Sheet } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { Avatar, ButtonFace, useLiquidGlass, noScrollIndicators } from './ui';

type Props = { notice: string; device: Device; account: Person; endpoint: string; scanned: (endpoint: string) => void; close: () => void };
type Stage =
  | { type: 'checking' }
  | { type: 'review'; hello: DesktopHello; error?: string }
  | { type: 'failed'; message: string }
  | { type: 'approved' };

export function DesktopSignIn({ notice, device, account, endpoint, scanned, close }: Props) {
  const glass = useLiquidGlass();
  const { base, color, s } = useStyles();
  const [stage, setStage] = useState<Stage>({ type: 'checking' });
  const [pending, setPending] = useState(false);
  const approval = useRef<AbortController | null>(null);

  useEffect(() => {
    Keyboard.dismiss();
    if (!endpoint) return;
    let active = true;
    void inspectDesktop(endpoint).then(hello => {
      if (active) setStage({ type: 'review', hello });
    }).catch(() => {
      if (active) setStage({ type: 'failed', message: 'The code may have expired. Check your connection and scan a new code.' });
    });
    return () => {
      active = false;
      approval.current?.abort();
    };
  }, [endpoint]);

  async function approve(hello: DesktopHello) {
    if (approval.current || account.id !== device.account.id) return;
    const request = new AbortController();
    approval.current = request;
    setPending(true);
    try {
      await approveDesktop(device, endpoint, hello, request.signal);
      if (!request.signal.aborted) setStage({ type: 'approved' });
    } catch (reason) {
      if (request.signal.aborted) return;
      if (reason instanceof PasskeyError) {
        setStage({ type: 'review', hello, error: reason.reason === 'cancelled' ? undefined : reason.message });
      } else if (reason instanceof NodeError && (reason.status === 400 || reason.status === 404)) {
        setStage({ type: 'failed', message: 'Desktop sign-in requires node version 0.25.0 or later. Check for an update and scan a new code.' });
      } else {
        setStage({ type: 'failed', message: 'Check Pepper on your computer. If you’re still signed out, scan a new code.' });
      }
    } finally {
      approval.current = null;
      if (!request.signal.aborted) setPending(false);
    }
  }

  return (
    <Sheet close={close} pending={pending}>
      <ScrollView {...noScrollIndicators} contentContainerStyle={s.content}>
        {!!notice && <Text accessibilityRole="alert" style={s.copy}>{notice}</Text>}
        {!endpoint ? <PairScanner onDesktop={scanned} /> : stage.type === 'checking' ? <>
          <ActivityIndicator size="large" color={color.primary} />
          <Text accessibilityRole="header" style={s.copy}>Checking sign-in code…</Text>
        </> : stage.type === 'review' ? <>
          <View style={s.identity}>
            <Avatar person={account} size={60} />
            <Text style={s.name}>{account.name}</Text>
          </View>
          <Text accessibilityRole="header" style={s.heading}>
            {stage.hello.platform === 'macos' ? 'Sign in on Mac?' : 'Sign in on Windows?'}
          </Text>
          <Text style={s.copy}>Only approve if this code matches the one on your own computer.</Text>
          <Text testID="desktop-code" style={s.code} numberOfLines={1} adjustsFontSizeToFit
            accessibilityLabel={stage.hello.code.split('').join(' ')}>
            {stage.hello.code.slice(0, 3)} {stage.hello.code.slice(3)}
          </Text>
          <Text style={s.copy}>This computer will have access to your chats. Never approve a code someone sent you.</Text>
          {!!stage.error && !pending && <Text accessibilityRole="alert" style={[s.copy, { color: color.error }]}>{stage.error}</Text>}
          <Pressable accessibilityRole="button" testID="approve-desktop" disabled={pending}
            accessibilityLabel="Approve sign-in with passkey" accessibilityState={{ busy: pending, disabled: pending }}
            onPress={() => void approve(stage.hello)}
            style={({ pressed }) => [{ marginTop: 14 }, (pending || (!glass && pressed)) && base.pressed]}>
            <ButtonFace style={s.confirm} radius={26} tint={color.primary} fallback={color.primary} disabled={pending}>
              {pending ? <ActivityIndicator color={color.onPrimary} /> :
                <Text style={[base.title, { color: color.onPrimary }]}>Approve sign-in</Text>}
            </ButtonFace>
          </Pressable>
          <Pressable accessibilityRole="button" testID="deny-desktop" disabled={pending} onPress={close}
            style={({ pressed }) => [s.cancel, (pressed || pending) && base.pressed]}>
            <Text style={base.title}>Deny</Text>
          </Pressable>
        </> : <>
          {stage.type === 'approved' && <View style={base.center}>
            <SymbolView name="checkmark" size={46} tintColor={color.primary} />
          </View>}
          <Text accessibilityRole="header" style={s.heading}>
            {stage.type === 'approved' ? 'Sign-in approved' : 'Couldn’t confirm sign-in'}
          </Text>
          <Text style={s.copy}>{stage.type === 'approved' ? 'Continue on your computer.' : stage.message}</Text>
          <Pressable accessibilityRole="button" onPress={close} style={({ pressed }) => [s.cancel, pressed && base.pressed]}>
            <Text style={[base.title, { color: color.primary }]}>Done</Text>
          </Pressable>
        </>}
      </ScrollView>
    </Sheet>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  content: { flexGrow: 1, justifyContent: 'center', padding: 24, paddingBottom: 56, width: '100%', maxWidth: 440, alignSelf: 'center', gap: 14 },
  identity: { ...base.center, gap: 8, marginBottom: 10 },
  name: { ...base.title, textAlign: 'center' },
  heading: { ...base.heading, fontSize: 27, textAlign: 'center' },
  copy: { ...base.copy, textAlign: 'center' },
  code: { ...base.heading, fontVariant: ['tabular-nums'], fontSize: 44, letterSpacing: 3, color: color.primary,
    textAlign: 'center', borderRadius: 22, overflow: 'hidden', backgroundColor: color.surface, padding: 16 },
  confirm: { ...base.center, padding: 12, minHeight: 52 },
  cancel: { ...base.center, minHeight: 48 },
}));
