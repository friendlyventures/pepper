import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { jumpToLatestLabel } from '../jumpToLatest';
import { useScreen } from './Screen';
import { actionSize, useTheme } from './theme';
import { IconButton } from './ui';

type Props = { unread?: number; onPress: () => void };
const badgeInset = 12;
export const composerPadding = 6;

export function JumpButton({ unread, onPress }: Props) {
  const { color, base } = useTheme();
  const { label, badge } = jumpToLatestLabel(unread);
  return <View style={styles.control} pointerEvents="box-none" collapsable={false}>
    <IconButton compact testID="jump-to-latest" label={label} name="chevron.down" onPress={onPress}
      hitSlop={badge ? { top: badgeInset } : undefined} />
    {badge && <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[base.center, styles.badge, { backgroundColor: color.primary }]}>
      <Text style={[styles.count, { color: color.onPrimary }]} maxFontSizeMultiplier={1.15}>{badge}</Text>
    </View>}
  </View>;
}

// The system toolbar has its own bottom spacing. Put this control on the
// composer's resizing stage instead, so it follows interactive keyboard
// drags and the photo tray without measuring either one independently.
export function DuoJump({ fallback, ...props }: Props & { fallback: { bottom: number; right: number } }) {
  const { rail, bottom, paddingTop } = useScreen();
  const { height } = useWindowDimensions();
  const stageHeight = useRef(0);
  const [fits, setFits] = useState<boolean>();
  const inset = bottom + composerPadding;
  const checkSpace = useCallback(() => {
    if (!rail || !stageHeight.current) return;
    // Keep clear of Back and reserved regions at either end. Count the
    // badge above the target, never as part of the button's center.
    const end = paddingTop + stageHeight.current - inset;
    setFits(end - actionSize - badgeInset >= rail.top + rail.width + 8 && end <= height - rail.bottom);
  }, [height, inset, paddingTop, rail]);
  // A Live Activity can grow without changing the transcript's bounds.
  useLayoutEffect(checkSpace, [checkSpace]);
  if (!rail) return null;
  const edge = 'left' in rail ? { left: rail.left } : { right: rail.right };
  return <View pointerEvents="box-none" style={styles.stage} onLayout={({ nativeEvent }) => {
    stageHeight.current = nativeEvent.layout.height;
    checkSpace();
  }}>
    {fits !== undefined && <Animated.View pointerEvents="box-none" entering={FadeIn.duration(155)} exiting={FadeOut.duration(155)}
      style={[styles.position, fits ? { bottom: inset, width: rail.width, ...edge } : fallback]}>
      <JumpButton {...props} />
    </Animated.View>}
  </View>;
}

const styles = StyleSheet.create({
  stage: { ...StyleSheet.absoluteFill, zIndex: 3 },
  position: { position: 'absolute', alignItems: 'center' },
  control: { width: actionSize, height: actionSize + badgeInset, alignItems: 'center', justifyContent: 'flex-end' },
  badge: { position: 'absolute', top: 0, minHeight: 20, minWidth: 20, borderRadius: 12, paddingHorizontal: 5 },
  count: { fontWeight: '600', fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
});
