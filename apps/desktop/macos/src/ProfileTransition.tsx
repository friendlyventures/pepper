import React, { useContext, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';
import { useChat } from '../../../mobile/chatContext';
import { contactOnline, type Person } from '../../../mobile/model';
import { profileClearance, profileCurve, profileDot, profileDuration } from '../../shared/chatSlide';
import { avatarSize, chatToolbar } from '../../shared/transcript';
import { Avatar, s, TitleBarHeight, useColors } from './ui';

type Anchor = { id: string; left: number; labelWidth: number; labelCenter: number };
export const ProfileTransition = React.createContext<{
  header: React.RefObject<Anchor | undefined>; moving?: string;
} | null>(null);

// Keep one progress value for both directions so Back can reverse a push
// without replaying its first frame. No focus or pointer targets in the copy.
export function useProfileTransition(peer: Person | undefined, pop: boolean, settle: () => void) {
  const header = useRef<Anchor | undefined>(undefined);
  const [progress] = useState(() => new Animated.Value(0));
  const anchor = peer && header.current?.id === peer.id ? header.current : undefined;
  const moving = anchor?.id;
  const last = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (moving) {
      // Begin a fresh transition at its source. An interrupted one continues
      // from the value already on screen.
      if (last.current !== moving) progress.setValue(pop ? 1 : 0);
      last.current = moving;
      const motion = Animated.timing(progress, {
        toValue: pop ? 0 : 1, duration: profileDuration, easing: Easing.bezier(...profileCurve),
        isInteraction: false, useNativeDriver: false,
      });
      motion.start(({ finished }) => { if (finished) settle(); });
      return () => motion.stop();
    }
    last.current = undefined;
  }, [moving, pop, progress, settle]);
  return { header, moving, progress, anchor };
}

export function MovingProfile({ peer, anchor, progress, width, rail }: {
  peer: Person; anchor?: Anchor; progress: Animated.Value; width: number; rail: number;
}) {
  const c = useColors();
  const online = contactOnline(peer, useChat());
  const top = useContext(TitleBarHeight) + chatToolbar.top;
  const size = chatToolbar.profilePhoto;
  const center = (width + rail) / 2;
  const x = rail + (anchor?.left ?? 0);
  const interpolate = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  const small = profileDot(avatarSize);
  const large = profileDot(size);
  const inset = (size - avatarSize) / 2;
  const diameter = interpolate(small.width, large.width);
  // Follow the right edge until the outgoing text has cleared the pill.
  const titleTop = progress.interpolate({
    inputRange: [0, 0.12, 0.26, 1],
    outputRange: [(anchor?.labelCenter ?? chatToolbar.size / 2) - 19 / 2, 12, profileClearance + 25, size + 6],
  });
  const drift = progress.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 15, 0] });
  const label = Math.min(width - rail - 30, chatToolbar.contentWidth);
  // Keep just the portrait decoded across the handoff. A newly mounted
  // native Image would fade in partway through both directions.
  return <View pointerEvents="none" accessibilityElementsHidden style={{ position: 'absolute', top, left: 0, width, height: size + 34, opacity: anchor ? 1 : 0 }}>
    <Animated.View style={{ position: 'absolute', left: center - size / 2, transform: [
      { translateX: interpolate(x + avatarSize / 2 - center, 0) },
      { translateY: interpolate((chatToolbar.size - size) / 2, 0) },
    ] }}>
      <Animated.View style={{ transform: [{ scale: interpolate(avatarSize / size, 1) }] }}>
        <Avatar person={peer} size={size}/>
      </Animated.View>
      {online && <Animated.View style={{
        position: 'absolute', backgroundColor: c.online, borderWidth: large.borderWidth,
        borderColor: progress.interpolate({ inputRange: [0, 1], outputRange: [c.surface, c.background] }),
        right: interpolate(inset + small.right, large.right),
        bottom: interpolate(inset + small.bottom, large.bottom),
        width: diameter, height: diameter, borderRadius: Animated.divide(diameter, 2),
      }} />}
    </Animated.View>
    {anchor && <Animated.Text numberOfLines={1} style={[s.name, {
      position: 'absolute', color: c.text, textAlign: 'center',
      top: titleTop, lineHeight: 19,
      left: Animated.add(interpolate(x + avatarSize + 7, center - label / 2), drift),
      width: interpolate(anchor.labelWidth + 1, label),
      fontSize: interpolate(14, 16),
    }]}>{peer.name}</Animated.Text>}
  </View>;
}
