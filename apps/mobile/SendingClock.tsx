import React, { useEffect, useState } from 'react';
import { Animated, Easing, Platform, Pressable, Text, View } from 'react-native';
import { useChat } from './chatContext';
import { AnimationVisible } from './animationVisibility';
import { pendingReceipt } from './receipt';

// Both hands run from one timeline. Keep the face still and reserve the
// same line as the final receipt, even while a connection is being restored.
export function SendingClock({ color, actionColor, reduced, size = 14, receipt = false, compact = false }: {
  color: string; actionColor?: string; reduced: boolean; size?: number; receipt?: boolean; compact?: boolean;
}) {
  const { caption, action, label, wake } = pendingReceipt(useChat());
  const [phase] = useState(() => new Animated.Value(0));
  const visible = React.useContext(AnimationVisible);
  useEffect(() => {
    if (!visible) return;
    if (reduced) return phase.setValue(0);
    const spin = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration: 6000, easing: Easing.linear, isInteraction: false,
      useNativeDriver: Platform.OS !== 'macos',
    }));
    spin.start();
    return () => spin.stop();
  }, [phase, reduced, visible]);

  function hand(start: number, turns: number, length: number) {
    const rotate = phase.interpolate({ inputRange: [0, 1], outputRange: [start + 'deg', start + turns * 360 + 'deg'] });
    return <Animated.View style={{ position: 'absolute', width: size, height: size,
      alignItems: 'center', transform: [{ rotate }] }}>
      <View style={{ position: 'absolute', bottom: size / 2 - 0.6, width: 1.3, height: length + 0.6,
        borderRadius: 1, backgroundColor: color }} />
    </Animated.View>;
  }
  const content = <>
    <View style={{ width: size, height: size }}>
      <View style={{ width: size, height: size, borderColor: color, borderWidth: 1.3, borderRadius: size / 2 }} />
      {hand(-90, 1, size * 0.21)}
      {hand(0, 6, size * 0.32)}
    </View>
    {receipt && !compact && !!caption && <Text numberOfLines={1} style={{ color, fontSize: size - 2, marginLeft: 4, flexShrink: 1 }}>
      {caption}{action && <> · <Text style={{ color: actionColor ?? color, fontWeight: '600' }}>{action}</Text></>}
    </Text>}
  </>;
  const mobileTarget = compact && (Platform.OS === 'ios' || Platform.OS === 'android');
  const style = { flexDirection: 'row', alignItems: 'center',
    ...mobileTarget && { width: 44, height: 44, justifyContent: 'flex-end' as const, paddingRight: 8 } } as const;
  return receipt && wake
    ? <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="Try connecting now"
        hitSlop={4} style={style} onPress={wake}>{content}</Pressable>
    : <View accessible accessibilityLabel={label} style={style}>{content}</View>;
}
