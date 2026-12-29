import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useChat } from '../chatContext';
import type { ChatsProps } from '../model';
import { SettingSwitchRow } from './AppearancePicker';
import { MobileSettingsGroup } from './MobileSettingsGroup';
import { Sheet, useScreen } from './Screen';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';
import { noScrollIndicators } from './ui';

// Only Enable authorizes setup. A foreground call or a microphone grant
// alone must never enroll a device for background ringing.
export function IncomingVoiceCalls({ control }: { control: NonNullable<ChatsProps['incomingCalls']> }) {
  const { connection, notifications } = useChat();
  const { s, base, color } = useStyles();
  const { enabled, busy, error } = control;
  const [confirming, setConfirming] = useState(false);
  const close = useCallback(() => setConfirming(false), []);
  useFocusEffect(useCallback(() => close, [close]));

  const prerequisite = connection !== 'online' ? 'Reconnect to your node to enable calls.'
    : notifications?.busy ? 'Updating message notifications…'
    : notifications?.issue ? 'Restore message notifications first.'
    : !notifications?.enabled ? 'Turn on message notifications first.' : undefined;
  const disabled = busy || (!enabled && !!prerequisite);
  if (confirming && (disabled || enabled)) setConfirming(false);
  return <MobileSettingsGroup title="Calls on this device"
    note="Turning off message notifications also stops calls from ringing when Pepper is in the background.">
    <View style={s.panel}>
      <SettingSwitchRow title="Incoming voice calls" testID="incoming-voice-calls"
        icon={<SymbolView name="phone" size={20} tintColor={color.primary} />}
        detail={busy ? 'Updating…' : (!enabled && prerequisite) || 'Ring even when this device is locked.'}
        value={enabled} disabled={disabled} accessibilityState={{ busy, disabled, checked: enabled }}
        onValueChange={next => {
          if (disabled || next === enabled) return;
          if (next) setConfirming(true);
          else control.change(false);
        }} />
    </View>
    {!!error && <Text accessibilityRole="alert" style={[base.copy, s.error]}>{error}</Text>}
    {confirming && !disabled && !enabled && <Sheet close={close}>
      <CallConsent close={close} enable={() => { close(); control.change(true); }} />
    </Sheet>}
  </MobileSettingsGroup>;
}

function CallConsent({ close, enable }: { close: () => void; enable: () => void }) {
  const { base, s, color } = useStyles();
  const { fold } = useScreen();
  return <ScrollView {...noScrollIndicators} contentInsetAdjustmentBehavior="never"
    style={fold && { width: fold.start }} contentContainerStyle={s.consent}>
    <Text accessibilityRole="header" style={s.heading}>Enable incoming voice calls?</Text>
    <Text style={base.copy}>This device can ring for one-to-one voice calls from your contacts even when it’s locked. A call alert may appear on the lock screen.</Text>
    <Text style={base.copy}>To enable background ringing, Pepper needs message notifications and microphone permission. Your microphone stays off until you answer.</Text>
    <Text style={base.copy}>After you answer, you and your contact can see each other’s local or public IP addresses, even if audio never connects.</Text>
    <Text style={base.copy}>Either person’s Pepper Node can forward encrypted audio if needed. This doesn’t hide your IP address. Public relays never carry call audio.</Text>
    <Text style={base.copy}>Pepper saves call history to your account, including missed and declined calls.</Text>
    <Pressable accessibilityRole="button" testID="enable-incoming-voice-calls" onPress={enable}
      style={({ pressed }) => [s.button, s.enable, pressed && base.pressed]}>
      <Text style={[base.title, { color: color.onPrimary }]}>Enable</Text>
    </Pressable>
    <Pressable accessibilityRole="button" onPress={close} style={({ pressed }) => [s.button, pressed && base.pressed]}>
      <Text style={[base.title, { color: color.primary }]}>Cancel</Text>
    </Pressable>
  </ScrollView>;
}

const useStyles = themedStyles(({ base, color }) => StyleSheet.create({
  panel: { borderRadius: 16, backgroundColor: color.surface },
  error: { paddingHorizontal: 10, color: color.error },
  consent: { width: '100%', maxWidth: 460, alignSelf: 'center', padding: 20, gap: 14 },
  heading: { ...base.heading, fontSize: 25 },
  button: { ...base.center, minHeight: 48, padding: 10 },
  enable: { borderRadius: 24, backgroundColor: color.primary },
}));
