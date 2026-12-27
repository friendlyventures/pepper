import { Platform, StyleSheet, View } from 'react-native';
import { SymbolView } from './symbols';
import { mediaControl } from './theme';

// The entire photo remains the target. Only the viewer can play motion.
export function MotionBadge({ compact = false }: { compact?: boolean }) {
  return <View pointerEvents="none" accessible={false} style={[styles.badge, compact && styles.small]}>
    <SymbolView name="livephoto" type="hierarchical" tintColor="white" size={compact ? 15 : 19} />
  </View>;
}

const styles = StyleSheet.create({
  badge: { position: 'absolute', top: 11, left: 11,
    alignItems: 'center', justifyContent: 'center',
    ...Platform.select({
      ios: { shadowOpacity: 0.5, shadowRadius: 1, shadowOffset: { width: 0, height: 0 }, shadowColor: 'black' },
      android: { backgroundColor: mediaControl.fill, borderRadius: 14, padding: 2 },
    }) },
  small: { top: 4, left: 4, width: 21, height: 21 },
});
