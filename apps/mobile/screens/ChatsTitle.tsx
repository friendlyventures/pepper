import { useEffect, useState } from 'react';
import { StyleSheet, Text, View, type ViewProps } from 'react-native';
import Animated, { cancelAnimation, Easing, FadeIn, FadeOut, Keyframe, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { busyTitle, relayTitle } from '../useConnectionTitle';
import { themedStyles } from './theme';

const appear = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.86 }] },
  25: { opacity: 0 },
  100: { opacity: 1, transform: [{ scale: 1 }], easing: Easing.out(Easing.quad) },
}).duration(185);
const disappear = new Keyframe({
  0: { opacity: 1, transform: [{ scale: 1 }] },
  100: { opacity: 0, transform: [{ scale: 0.86 }] },
}).duration(110);
const fadeIn = FadeIn.duration(125);
const fadeOut = FadeOut.duration(125);

function Ring({ reduced }: { reduced: boolean }) {
  const { s } = useStyles();
  const turn = useSharedValue(0);
  useEffect(() => {
    if (reduced) return;
    turn.value = withRepeat(withTiming(360, { duration: 500, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [turn, reduced]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: turn.value + 'deg' }] }));
  return <Animated.View style={[s.ring, spin]} entering={reduced ? undefined : fadeIn} exiting={reduced ? undefined : fadeOut} />;
}

type Props = { status?: string; reduced: boolean } & Pick<ViewProps, 'accessibilityActions' | 'onAccessibilityAction'>;

export function ChatsTitle({ status, reduced, ...search }: Props) {
  const { base, s } = useStyles();
  const busy = busyTitle(status);
  const [narrow, setNarrow] = useState(false);
  const relayed = status === relayTitle;
  const label = relayed && narrow ? 'Via relay' : status ?? 'Chats';
  // Keep the search action and heading in place while only the words change.
  return <View style={s.slot} accessible accessibilityRole="header" accessibilityLiveRegion="polite"
    accessibilityLabel={status ? 'Chats, ' + status : label} {...search}
    onLayout={event => setNarrow(event.nativeEvent.layout.width < 106)}>
    {busy && <Ring reduced={reduced} />}
    <Animated.View key={label} aria-hidden style={[s.words, busy && !narrow && s.indent]}
      entering={reduced ? undefined : appear} exiting={reduced ? undefined : disappear}>
      {!(busy && narrow) && <Text style={[base.heading, s.title, relayed && s.relay]} numberOfLines={1}
        adjustsFontSizeToFit maxFontSizeMultiplier={1.35}>{label}</Text>}
    </Animated.View>
  </View>;
}

// The collapsed sidebar has no heading. Keep its settings target and avatars fixed.
export function RailConnection({ status, reduced }: { status: string; reduced: boolean }) {
  const { s } = useStyles();
  return <View style={s.badge} pointerEvents="none" accessible accessibilityRole="text" accessibilityLabel={status}
    accessibilityLiveRegion="polite">
    {status === 'Offline' ? <Text style={s.offline}>!</Text> :
      status === relayTitle ? <View style={s.relayDot} /> : <Ring reduced={reduced} />}
  </View>;
}

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  slot: { flex: 1, height: 44, justifyContent: 'center' },
  words: { ...StyleSheet.absoluteFill, justifyContent: 'center', transformOrigin: '20% 50%' },
  indent: { paddingStart: 26 },
  title: { fontSize: 22, letterSpacing: -0.45 },
  relay: { color: color.warning, fontSize: 17, fontWeight: '600' },
  relayDot: { backgroundColor: color.warning, width: 8, height: 8, borderRadius: 4 },
  ring: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: color.primary, borderTopColor: 'transparent' },
  badge: { position: 'absolute', zIndex: 1, top: 2, end: 4, width: 24, height: 24, borderRadius: 12,
    backgroundColor: color.background, alignItems: 'center', justifyContent: 'center' },
  offline: { color: color.error, fontWeight: '700', fontSize: 16 },
}));
