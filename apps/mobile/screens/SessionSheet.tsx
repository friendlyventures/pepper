import { Sheet } from './Screen';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { useChat } from '../chatContext';
import type { SessionAction } from '../model';
import { PasskeyError } from '../passkeys';
import { themedStyles } from './theme';
import { Avatar, ControlSurface, noScrollIndicators } from './ui';

export function SessionSheet({ action, close }: { action: 'logout' | 'delete'; close: () => void }) {
  const { base, color, s } = useStyles();
  const { account, endSession, setBusy } = useChat();
  const [confirmation, setConfirmation] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const deleting = action === 'delete';
  const disabled = pending || (deleting && confirmation !== 'DELETE');
  const glassButton = Platform.OS === 'ios' && !disabled;

  // Keep a staged update from interrupting confirmation or the passkey prompt.
  useEffect(() => {
    setBusy(true);
    return () => setBusy(false);
  }, [setBusy]);

  async function submit(choice: SessionAction) {
    if (disabled) return;
    Keyboard.dismiss();
    setPending(true);
    setError('');
    try {
      await endSession(choice);
    } catch (reason) {
      setPending(false);
      if (reason instanceof PasskeyError) {
        if (reason.reason !== 'cancelled') setError(reason.message);
      } else if (deleting) {
        setError('Couldn’t confirm deletion. Check your connection to the node and try again.');
      } else {
        setError('Couldn’t confirm logout. If you clear only this device, its session may stay active on the node.');
      }
    }
  }

  return (
    <Sheet close={close} pending={pending}>
      <ScrollView {...noScrollIndicators} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={s.sheet}>
        <View style={base.center}><Avatar person={account} size={66} /></View>
        <Text style={s.name}>{account.name}</Text>
        <Text accessibilityRole="header" style={s.title}>{deleting ? 'Delete account?' : 'Log out of this device?'}</Text>
        {deleting ? <>
          <Text style={base.copy}>This erases your account, profile and chats from the node and signs out all your devices. Other accounts stay active and keep their copies of your messages.</Text>
          <Text style={base.copy}>You can’t undo this. Your passkey won’t restore this account.</Text>
          <Text style={base.title}>Type DELETE, then confirm with your passkey.</Text>
          <TextInput testID="delete-confirmation" accessibilityLabel="Type DELETE to confirm" editable={!pending}
            value={confirmation} onChangeText={setConfirmation} placeholder="DELETE" placeholderTextColor={color.muted}
            autoCorrect={false} autoCapitalize="characters" autoComplete="off" style={s.input} />
        </> : (
          <Text style={base.copy}>Logging out clears chat history on this device and discards unsent messages. Your account and chats stay on the node. Scan its QR code and use your passkey to log back in.</Text>
        )}
        {!!error && <Text accessibilityRole="alert" style={[base.copy, { color: color.error }]}>{error}</Text>}
        <Pressable accessibilityRole="button" disabled={disabled} testID={deleting ? 'confirm-delete' : 'confirm-logout'}
          onPress={() => void submit(action)} accessibilityState={{ busy: pending, disabled }}
          style={({ pressed }) => [s.confirm, !glassButton && s.solid, (pressed || disabled) && (glassButton ? s.highlight : base.pressed)]}>
          {glassButton && <ControlSurface radius={26} fallback={color.surface} />}
          {pending ? <ActivityIndicator color={color.text} /> :
            <Text style={[base.title, deleting && { color: color.error }]}>{deleting ? 'Delete account permanently' : 'Log out'}</Text>}
        </Pressable>
        {!deleting && !!error && <Pressable accessibilityRole="button" disabled={pending}
          onPress={() => void submit('forget')} style={s.button}>
          <Text style={[base.copy, { color: color.error }]}>Clear this device only</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" disabled={pending} onPress={close} style={s.button}>
          <Text style={[base.title, { color: color.primary }]}>Cancel</Text>
        </Pressable>
      </ScrollView>
    </Sheet>
  );
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  sheet: { width: '100%', maxWidth: 460, alignSelf: 'center', gap: 14, padding: 24, paddingVertical: 36 },
  name: { ...base.title, textAlign: 'center' },
  title: { ...base.heading, fontSize: 25, marginTop: 10 },
  input: { ...base.title, borderRadius: 14, padding: 16, backgroundColor: color.surface },
  confirm: { ...base.center, minHeight: 52, padding: 12, borderRadius: Platform.OS === 'ios' ? 26 : 15 },
  solid: { backgroundColor: color.surface },
  highlight: { backgroundColor: color.selection },
  button: { ...base.center, minHeight: 44 },
}));
