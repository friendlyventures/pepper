import { Image as Portrait } from 'expo-image';
import { useRouter } from 'expo-router';
import { SymbolView, type SFSymbol } from './symbols';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { AccessibilityInfo, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { type ComponentProps, useEffect, useState } from 'react';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import type { Colors } from '../../../packages/brand/themes';
import { avatarSwatch } from '../avatarTint';
import { avatarUri } from '../avatarUri';
import { groupAvatarInitials, groupAvatarTiles } from '../groups';
import type { ChatsProps, Person } from '../model';
import { SendingClock as PendingClock } from '../SendingClock';

import { themedStyles } from './theme';

export const noScrollIndicators = {
  showsHorizontalScrollIndicator: false,
  showsVerticalScrollIndicator: false,
} as const;

export { NewsAvatar } from '../NewsAvatar';

export function Mark() {
  const { s, navigation } = useStyles();
  return <Image accessible={false} source={navigation.dark
    ? require('../assets/splash-icon-dark.png') : require('../assets/splash-icon.png')} style={s.mark} />;
}

export function SendingClock({ receipt = false, compact = false }: { receipt?: boolean; compact?: boolean }) {
  const { color } = useStyles();
  return <PendingClock color={color.muted} reduced={useReducedMotion()} receipt={receipt} compact={compact} />;
}

const glassAvailable = Platform.OS === 'ios' && isGlassEffectAPIAvailable() && isLiquidGlassAvailable();

export function useLiquidGlass() {
  const [opaque, setOpaque] = useState(!glassAvailable);
  useEffect(() => {
    if (!glassAvailable) return;
    const sub = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setOpaque);
    void AccessibilityInfo.isReduceTransparencyEnabled().then(setOpaque);
    return () => sub.remove();
  }, []);
  return !opaque;
}

export function ControlSurface({ radius, tint, fallback }: {
  radius: number; tint?: string; fallback: string;
}) {
  const style = [StyleSheet.absoluteFill, { borderRadius: radius }];
  return useLiquidGlass()
    ? <GlassView pointerEvents="none" style={style} tintColor={tint} glassEffectStyle="regular" />
    : <View pointerEvents="none" style={[style, { backgroundColor: fallback }]} />;
}

export function IconButton({ label, name, onPress, filled = false, disabled = false, testID, iconStyle, hitSlop, compact }: {
  label: string; name: SFSymbol; onPress: () => void; filled?: boolean; disabled?: boolean; testID?: string;
  iconStyle?: ComponentProps<typeof Animated.View>['style'];
  hitSlop?: ComponentProps<typeof Pressable>['hitSlop'];
  compact?: boolean;
}) {
  const { base, color } = useStyles();
  const tint = disabled ? color.line : filled ? color.primary : undefined;
  const icon = disabled ? color.muted : filled ? color.onPrimary : color.primary;
  const android = Platform.OS === 'android';
  const symbol = <SymbolView name={name} weight={filled ? 'bold' : 'semibold'} tintColor={icon} size={22} />;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={hitSlop}
      disabled={disabled} accessibilityState={{ disabled }}
      android_ripple={{ foreground: true }}
      style={({ pressed }) => [base.action, android
        ? { overflow: 'hidden', borderRadius: pressed ? 10 : filled ? 16 : 24, backgroundColor: tint ?? color.selection }
        : pressed && base.pressed]}>
      {!android && (compact ? <View pointerEvents="none" style={{ position: 'absolute', width: 40, height: 40 }}>
        <ControlSurface radius={20} tint={tint} fallback={tint ?? color.surface} />
      </View> : <ControlSurface radius={22} tint={tint} fallback={tint ?? color.surface} />)}
      {iconStyle ? <Animated.View pointerEvents="none" style={iconStyle}>{symbol}</Animated.View> : symbol}
    </Pressable>
  );
}

export function BackButton({ label = 'Back to chats' }: { label?: string }) {
  const router = useRouter();
  return <IconButton name="chevron.left" label={label}
    onPress={() => router.canGoBack() ? router.back() : router.replace('/')} />;
}

export function avatarTint(person: Person, color: Colors) {
  if (person.saved) return color.primary;
  if (person.deleted) return color.surface;
  if (person.photo) return undefined;
  if (person.group) return color.selection;
  return color[avatarSwatch(person.id)];
}

export function Avatar({ person, size = 52 }: { person: Person; size?: number }) {
  const { base, color } = useStyles();
  const tone = avatarTint(person, color);
  if (person.saved) return (
    <View style={[base.center, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone }]}>
      <SymbolView name="bookmark.fill" size={size * 0.5} tintColor={color.onPrimary} />
    </View>
  );
  if (person.deleted) return (
    <View style={[base.center, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone }]}>
      <SymbolView name="person.crop.circle" size={size * 0.68} tintColor={color.muted} />
    </View>
  );
  if (person.photo) {
    const uri = avatarUri(person.photo);
    const style = { width: size, height: size, borderRadius: size / 2 };
    // Reuse the decoded portrait immediately when a row becomes a pin.
    // Expo Image on Android defers even memory cache hits to the next tick.
    return Platform.OS === 'android'
      ? <Image source={{ uri }} style={style} fadeDuration={0} resizeMethod="scale" />
      : <Portrait cachePolicy="memory" source={uri} style={style} />;
  }
  if (person.group) {
    const tiles = groupAvatarTiles(person);
    const initials = tiles.length ? '' : groupAvatarInitials(person);
    return (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        style={[base.center, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone, overflow: 'hidden' }]}>
        {tiles.length ? tiles.map(tile => (
          <View key={tile.person.id} style={{ position: 'absolute', left: tile.x * size, top: tile.y * size }}>
            <Avatar person={tile.person} size={tile.size * size} />
          </View>
        )) : initials ? (
          <Text style={{ color: color.primary, fontSize: size * 0.38, fontWeight: '700' }}
            numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>{initials}</Text>
        ) : <SymbolView name="person.2.fill" size={size * 0.58} tintColor={color.primary} />}
      </View>
    );
  }
  const initials = person.name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('');
  return (
    <View style={[base.center, { width: size, height: size, borderRadius: size / 2, backgroundColor: tone }]}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={{ color: color.text, fontSize: size * 0.38, fontWeight: '700' }}
        numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>{initials.toUpperCase()}</Text>
    </View>
  );
}

export function Connection({ state }: { state: ChatsProps['connection'] }) {
  const { base, color, s } = useStyles();
  const label = {
    demo: 'Local demo',
    online: 'Connected to node', offline: 'Node offline', revoked: 'Pairing revoked', connecting: 'Connecting…',
  }[state];
  return (
    <View style={s.status}>
      <View style={[s.dot, state === 'online' && s.online, { backgroundColor: state === 'demo' ? color.primary : state === 'online' ? color.online : color.warning }]} />
      <Text numberOfLines={1} style={base.note}>{label}</Text>
    </View>
  );
}

export function dayLabel(timestamp: number) {
  const date = new Date(timestamp);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  now.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export { localTime as timeLabel } from '../localClock';

const useStyles = themedStyles(({ color }) => StyleSheet.create({
  mark: { width: 98, height: 98, alignSelf: 'center', marginVertical: 14 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  online: { borderWidth: 1.5, borderColor: color.onlineRing },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6 },
}));
