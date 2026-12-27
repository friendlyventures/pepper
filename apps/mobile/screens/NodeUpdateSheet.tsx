import { useEffect } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useChat } from '../chatContext';
import { NodeUpdateControls } from './NodeUpdateControls';
import { Sheet } from './Screen';
import { useTheme } from './theme';
import { noScrollIndicators } from './ui';

function Action({ label, disabled, onPress, primary }: {
  label: string; disabled?: boolean; onPress: () => void; primary?: boolean;
}) {
  const { base, color } = useTheme();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [base.center, { backgroundColor: primary ? color.primary : 'transparent',
      minHeight: primary ? 50 : 44, paddingHorizontal: 10, borderRadius: 25, opacity: disabled ? 0.48 : pressed ? 0.7 : 1 }]}>
    <Text style={[base.title, { color: primary ? color.onPrimary : color.primary }]}>{label}</Text>
  </Pressable>;
}

export function NodeUpdateSheet() {
  const { nodeUpdates, setBusy } = useChat();
  const { color } = useTheme();
  const reduced = useReducedMotion();
  useEffect(() => {
    setBusy(true);
    return () => setBusy(false);
  }, [setBusy]);
  if (!nodeUpdates) return null;
  return <Sheet title="Node updates" close={nodeUpdates.close}>
    <ScrollView {...noScrollIndicators} contentContainerStyle={{
      width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 20, paddingVertical: 36,
    }}>
      {nodeUpdates.working && !reduced && <ActivityIndicator color={color.primary} accessible={false}
        style={{ position: 'absolute', top: 8, alignSelf: 'center' }} />}
      <NodeUpdateControls updates={nodeUpdates} Button={Action} />
    </ScrollView>
  </Sheet>;
}
