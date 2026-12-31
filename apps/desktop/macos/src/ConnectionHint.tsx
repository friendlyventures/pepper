import React, { useEffect, useLayoutEffect, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { AnimationVisible } from '../../../mobile/animationVisibility';
import { statusMotion as motion, type useSidebarStatus } from '../../shared/sidebarStatus';
import { useColors } from './ui';

function Ring({ size, reduced, busy }: { size: number; reduced: boolean; busy: boolean }) {
  const c = useColors();
  const [turn] = useState(() => new Animated.Value(0));
  const visible = React.useContext(AnimationVisible);
  useEffect(() => {
    if (!visible || !busy) return;
    if (reduced) return turn.setValue(0);
    const spin = Animated.loop(Animated.timing(turn, {
      toValue: 1, duration: motion.turn, easing: Easing.linear, isInteraction: false, useNativeDriver: false,
    }));
    spin.start();
    return () => spin.stop();
  }, [turn, reduced, visible, busy]);
  const [opacity] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    if (busy || reduced) return opacity.setValue(busy ? 1 : 0);
    const fade = Animated.timing(opacity, { toValue: 0, duration: motion.fade,
      easing: Easing.out(Easing.quad), useNativeDriver: false, isInteraction: false });
    fade.start();
    return () => fade.stop();
  }, [busy, reduced, opacity]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return <Animated.View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 1.5,
    borderColor: c.primary, borderRightColor: 'transparent', opacity, transform: [{ rotate }] }} />;
}

function useStatusReveal(title: string | undefined, reduced: boolean) {
  const [progress] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    if (reduced || !title) return progress.setValue(1);
    progress.setValue(0);
    const fade = Animated.timing(progress, { toValue: 1, duration: motion.label,
      easing: Easing.out(Easing.quad), useNativeDriver: false, isInteraction: false });
    fade.start();
    return () => fade.stop();
  }, [title, reduced, progress]);
  return progress;
}

export function ConversationStatus({ title, reduced }: { title: string; reduced: boolean }) {
  const c = useColors();
  const opacity = useStatusReveal(title, reduced);
  return <Animated.Text numberOfLines={1} style={{ color: c.muted, maxWidth: '100%', fontSize: 11, lineHeight: 12, opacity }}>
    {title}
  </Animated.Text>;
}

export function ConnectionHint({ status, rail, reduced }: {
  status: NonNullable<ReturnType<typeof useSidebarStatus>>; rail?: boolean; reduced: boolean;
}) {
  const c = useColors();
  const progress = useStatusReveal(status.title, reduced || !!rail);
  return <Animated.View pointerEvents="none" accessible={!rail && !!status.title} accessibilityLabel={status.title}
    style={[{ position: 'absolute', flexDirection: 'row', gap: 4, alignItems: 'center' },
      rail ? { left: 4, top: 4, width: motion.railSize, height: motion.railSize, justifyContent: 'center' } :
        { left: 29, right: 8, top: 0, bottom: 0 }]}>
    {!rail && <Animated.Text numberOfLines={1} style={{ flex: 1, fontSize: 12, fontWeight: '500',
      color: status.relayed ? c.warning : c.text, opacity: progress, transform: [{ scale: progress.interpolate({
        inputRange: [0, 1], outputRange: [0.94, 1],
      }) }] }}>{status.title}</Animated.Text>}
    {status.busy || !status.title ? <Ring busy={status.busy} size={rail ? motion.railSize : motion.size} reduced={reduced} /> :
      rail && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: status.relayed ? c.warning : c.muted,
        position: 'absolute', right: 0, bottom: 0 }} />}
  </Animated.View>;
}
