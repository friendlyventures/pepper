import { type ComponentRef, useEffect, useRef } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { CallActions } from '../calling';
import { useChat } from '../chatContext';
import { CallLayer } from './CallMenu';
import { useScreen } from './Screen';
import { useTheme } from './theme';
import { Avatar, noScrollIndicators } from './ui';

export function CallPrivacy({ notice }: { notice: NonNullable<CallActions['privacy']> }) {
  const { contacts } = useChat();
  const contact = contacts.find(peer => peer.id === notice.peer && !peer.deleted);
  // A centered dialog needs the window inset, not the conversation bar's
  // occlusion bounds, which can extend down the side in landscape.
  const { top, bottom } = useSafeAreaInsets();
  const { paddingLeft, paddingRight, fold } = useScreen();
  const { base, color } = useTheme();
  const heading = useRef<ComponentRef<typeof Text>>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (heading.current) AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [notice]);

  // The controller owns expiry, first-use acknowledgement and permission.
  // Only a deliberate tap may advance the current invitation.
  function action(label: string, onPress: () => void, primary = false) {
    return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [{
        flexGrow: 1, flexBasis: 120, minHeight: 48, padding: 10, borderRadius: 16,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: primary ? color.primary : color.surface,
      }, pressed && base.pressed]}>
      <Text style={[base.title, { textAlign: 'center', color: primary ? color.onPrimary : color.text }]}>{label}</Text>
    </Pressable>;
  }
  return <CallLayer close={notice.cancel}>
    <View pointerEvents="box-none" style={[base.center, {
      flex: 1, paddingTop: top + 12, paddingBottom: bottom + 12,
      paddingLeft: paddingLeft + 14, paddingRight: paddingRight + 14,
      width: fold ? paddingLeft + fold.start : '100%',
    }]}>
      <View testID="call-privacy" style={{ width: '100%', maxWidth: 376, maxHeight: '100%',
        backgroundColor: color.background, borderRadius: 26, overflow: 'hidden' }}>
        <ScrollView {...noScrollIndicators} keyboardShouldPersistTaps="always" contentInsetAdjustmentBehavior="never"
          contentContainerStyle={{ padding: 20, gap: 14 }}>
          <Text ref={heading} accessibilityRole="header" style={[base.title, { fontSize: 21 }]}>{notice.title}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {contact && <Avatar person={contact} size={36} />}
            <Text style={[base.title, { flex: 1 }]}>{contact?.name ?? 'Unavailable contact'}</Text>
          </View>
          <Text style={[base.copy, { color: color.text }]}>{notice.message}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {action('Cancel', notice.cancel)}
            {contact && action('Continue', notice.continue, true)}
          </View>
        </ScrollView>
      </View>
    </View>
  </CallLayer>;
}
