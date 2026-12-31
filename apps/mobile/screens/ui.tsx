import { Image as Portrait } from 'expo-image';
import { useRouter } from 'expo-router';
import { SymbolView, type SFSymbol } from './symbols';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { AccessibilityInfo, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { type ComponentProps, type ReactNode, useSyncExternalStore } from 'react';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import type { Colors } from '../../../packages/brand/themes';
import { avatarSwatch } from '../avatarTint';
import { avatarUri } from '../avatarUri';
import { groupAvatarInitials, groupAvatarTiles } from '../groups';
import type { ChatsProps, Person } from '../model';
import { SendingClock as PendingClock } from '../SendingClock';
import { nodeConnectionLabel } from '../useConnectionTitle';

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
  return <PendingClock color={color.muted} actionColor={color.primary} reduced={useReducedMotion()} receipt={receipt} compact={compact} />;
}

const glassAvailable = Platform.OS === 'ios' && isGlassEffectAPIAvailable() && isLiquidGlassAvailable();

// A single native accessibility observer for all the mounted controls.
// An event during the initial async read wins over its older snapshot.
let enabled = glassAvailable;
const listeners = new Set<() => void>();
let stopObserving: (() => void) | undefined;

function subscribe(listener: () => void) {
  if (!glassAvailable) return () => {};
  listeners.add(listener);
  if (!stopObserving) {
    let reading = true;
    const update = (opaque: boolean) => {
      reading = false;
      enabled = !opaque;
      for (const notify of listeners) notify();
    };
    const sub = AccessibilityInfo.addEventListener('reduceTransparencyChanged', update);
    stopObserving = () => { reading = false; sub.remove(); };
    void AccessibilityInfo.isReduceTransparencyEnabled().then(opaque => { if (reading) update(opaque); });
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stopObserving?.();
      stopObserving = undefined;
    }
  };
}

export function useLiquidGlass() {
  return useSyncExternalStore(subscribe, () => enabled);
}

// Passive chrome must leave the controls (and gestures) above it alone.
export function ControlSurface({ radius, fallback, dark }: {
  radius: number; fallback: string; dark?: boolean;
}) {
  const style = [StyleSheet.absoluteFill, { borderRadius: radius }];
  return useLiquidGlass()
    ? <GlassView pointerEvents="none" style={style} colorScheme={dark ? 'dark' : 'auto'} />
    : <View pointerEvents="none" style={[style, { backgroundColor: fallback }]} />;
}

// Keep the Pressable as the single action and accessibility target. UIKit
// needs the touch inside the glass, with the glyph in its content view.
export function ButtonFace({ children, style, radius, fallback, tint, dark, disabled }: {
  children: ReactNode; style: ComponentProps<typeof View>['style']; radius: number;
  fallback: string; tint?: string; dark?: boolean; disabled?: boolean;
}) {
  const shape = [style, { borderRadius: radius }];
  return useLiquidGlass()
    ? <GlassView style={shape} isInteractive={!disabled} tintColor={tint}
        colorScheme={dark ? 'dark' : 'auto'}>{children}</GlassView>
    : <View collapsable={false} pointerEvents="none" style={[shape, { backgroundColor: fallback }]}>{children}</View>;
}

export function IconButton({ label, name, onPress, filled = false, disabled = false, testID, iconColor, iconStyle, hitSlop, compact }: {
  label: string; name: SFSymbol; onPress: () => void; filled?: boolean; disabled?: boolean; testID?: string;
  iconColor?: string;
  iconStyle?: ComponentProps<typeof Animated.View>['style'];
  hitSlop?: ComponentProps<typeof Pressable>['hitSlop'];
  compact?: boolean;
}) {
  const { base, color } = useStyles();
  const tint = disabled ? color.line : filled ? color.primary : undefined;
  const icon = disabled ? color.muted : filled ? color.onPrimary : iconColor ?? color.primary;
  const android = Platform.OS === 'android';
  const glass = useLiquidGlass();
  const symbol = <SymbolView name={name} weight={filled ? 'bold' : 'semibold'} tintColor={icon} size={22} />;
  const content = iconStyle ? <Animated.View pointerEvents="none" style={iconStyle}>{symbol}</Animated.View> : symbol;
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={hitSlop}
      disabled={disabled} accessibilityState={{ disabled }}
      android_ripple={{ foreground: true }}
      style={({ pressed }) => [base.action, android
        ? { overflow: 'hidden', borderRadius: pressed ? 10 : filled ? 16 : 24, backgroundColor: tint ?? color.selection }
        : !glass && pressed && base.pressed]}>
      {android ? content : <ButtonFace style={[base.action, compact && { width: 40, height: 40 }]}
        radius={compact ? 20 : 22} tint={disabled ? undefined : tint} disabled={disabled} fallback={tint ?? color.surface}>
        {content}
      </ButtonFace>}
    </Pressable>
  );
}

export function BackButton({ label = 'Back to chats', iconColor }: { label?: string; iconColor?: string }) {
  const router = useRouter();
  return <IconButton name="chevron.left" label={label} iconColor={iconColor}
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

export function Connection({ state, path }: { state: ChatsProps['connection']; path?: ChatsProps['nodePath'] }) {
  const { base, color, s } = useStyles();
  const label = nodeConnectionLabel(state, path);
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
