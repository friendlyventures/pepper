import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useChat } from '../chatContext';
import type { IncomingCalls } from '../model';
import { incomingDetails } from '../settingsDetails';
import { SettingSwitchRow } from './AppearancePicker';
import { MobileSettingsGroup } from './MobileSettingsGroup';
import { SymbolView } from './symbols';
import { themedStyles } from './theme';

export function IncomingVoiceCalls({ control }: { control: IncomingCalls }) {
  const { connection, notifications } = useChat();
  const { s, base, color } = useStyles();
  const { wanted, enabled, ready, busy, error } = control;
  const disabled = busy || !!notifications?.busy;
  const detail = busy ? 'Updating…' : enabled ? 'Ring even when this device is locked.'
    : !wanted ? 'Only ring while Pepper is open.'
    : connection !== 'online' ? 'Reconnect to finish setup.'
    : !ready ? 'Turn on message notifications to finish setup.' : 'Setup needed';
  return <MobileSettingsGroup title="Calls on this device"
    note={enabled ? 'Turning off message notifications also stops calls from ringing in the background.'
      : !wanted || notifications?.enabled ? incomingDetails : undefined}>
    <View style={s.panel}>
      <SettingSwitchRow title="Incoming voice calls" testID="incoming-voice-calls"
        icon={<SymbolView name="phone" size={20} tintColor={color.primary} />}
        detail={detail} value={wanted} disabled={disabled} accessibilityState={{ busy, disabled, checked: wanted }}
        onValueChange={control.change} />
      {wanted && !enabled && ready && !disabled && <Pressable accessibilityRole="button"
        testID="enable-incoming-voice-calls" onPress={() => control.change(true)}
        style={({ pressed }) => [s.finish, pressed && base.pressed]}>
        <Text style={[base.copy, { color: color.primary }]}>{error ? 'Try again' : 'Finish setup'}</Text>
      </Pressable>}
    </View>
    {!!error && <Text accessibilityRole="alert" style={[base.copy, s.error]}>{error}</Text>}
  </MobileSettingsGroup>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  panel: { borderRadius: 16, backgroundColor: color.surface },
  error: { paddingHorizontal: 10, color: color.error },
  finish: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 16, borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line },
}));
