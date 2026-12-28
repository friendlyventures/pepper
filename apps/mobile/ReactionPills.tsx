import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { colorsById } from './appearance';
import { avatarSwatch } from './avatarTint';
import { avatarUri } from './avatarUri';
import type { ReactionPill } from './groups';
import type { Person } from './model';
import { photoBadgeWidth } from './photoGeometry';

type Colors = typeof colorsById.latte;
type Props = {
  pills: ReactionPill[];
  messageKey: string;
  media?: { width: number; height: number };
  photoBadge?: boolean;
  colors: Colors;
  reduceMotion: boolean;
  PillContainer?: React.ComponentType<{ children: ReactNode }>;
  trailing?: ReactNode;
  wrapRow?: (row: ReactNode) => ReactNode;
  onReact?: (emoji: string | null) => void;
};

const mac = String(Platform.OS) === 'macos';
const focus = mac ? { enableFocusRing: false } : {};
export const reactionPillHeight = 30;

// Only additions to an existing row or stack animate. A newly inserted pill
// carries its first avatars with it, so they don't scale twice.
function useMounted() {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return mounted;
}

const ParentMounted = React.createContext<React.RefObject<boolean> | null>(null);

function Pop({ children, avatar = false, stack = false, reduceMotion }: {
  children: ReactNode; avatar?: boolean; stack?: boolean; reduceMotion: boolean;
}) {
  const [progress] = useState(() => new Animated.Value(1));
  const parent = React.useContext(ParentMounted);
  const mounted = useMounted();
  const entered = useRef(false);
  useLayoutEffect(() => {
    const animate = parent?.current && !reduceMotion && !entered.current;
    entered.current = true;
    if (!animate) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1, easing: Easing.linear, duration: avatar ? 460 : 400,
      isInteraction: false, useNativeDriver: !mac,
    });
    animation.start();
    return () => animation.stop();
  }, [avatar, parent, progress, reduceMotion]);
  const opacity = progress.interpolate({ inputRange: [0, avatar ? 0.43 : 0.5, 1], outputRange: [0, 1, 1] });
  const scale = progress.interpolate({
    inputRange: [0, 0.12, 0.24, 0.36, 0.48, 0.62, 0.8, 1],
    outputRange: [avatar ? 0.38 : 0.55, 0.69, 0.9, 1.01, 1.045, 1.02, 0.998, 1],
  });
  return <Animated.View style={[stack && styles.overlap, { opacity, transform: [{ scale }] }]}>
    {avatar ? children : <ParentMounted.Provider value={mounted}>{children}</ParentMounted.Provider>}
  </Animated.View>;
}

function Face({ person, colors, ring }: { person: Person; colors: Colors; ring: string }) {
  const words = person.name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : '']
    .map(word => Array.from(word ?? '')[0]).join('').toUpperCase();
  const photo = !person.deleted && person.photo;
  const tint = person.deleted ? colors.surface : colors[avatarSwatch(person.id)];
  return <View style={[styles.face, { backgroundColor: photo ? ring : tint, borderColor: ring }]}>
    {photo
      ? <Image style={styles.photo} source={{ uri: avatarUri(photo) }} />
      : <Text allowFontScaling={false} style={[styles.initials, { color: colors.text }]}>{initials}</Text>}
  </View>;
}

// Keep the entire reaction surface out of layout. Wrap on normal photos
// and scroll only when the pills would cover the middle of a short clip.
function Overlay({ size, pills, children, photoBadge }: {
  size: NonNullable<Props['media']>; pills: ReactionPill[]; children: ReactNode; photoBadge: boolean;
}) {
  const width = Math.max(30, size.width - 16);
  // Leave the center clear for the play button and the media's own tap target.
  const rows = Math.max(1, Math.floor((size.height / 2 - 30) / 34));
  let lines = 1;
  let remaining = width;
  for (const pill of pills) {
    // A 24pt emoji, gaps, padding and the first portrait take 61pt.
    const faces = portraitCount(pill, width);
    const pillWidth = photoBadge ? photoBadgeWidth : width < 61 ? 30 : 61 + Math.max(0, faces - 1) * 17;
    if (pillWidth > remaining) {
      lines++;
      remaining = width;
    }
    remaining -= pillWidth + 4;
  }
  if (lines > rows) {
    return <ScrollView testID="media-reactions" horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
      style={[styles.strip, { width: size.width }]} contentContainerStyle={styles.stripContent}>{children}</ScrollView>;
  }
  // The iOS menu snapshots this strip over a live GIF. Keep the pills
  // inside its native view, otherwise Fabric hoists them into the bubble.
  return <View collapsable={false} testID="media-reactions" pointerEvents="box-none"
    style={[styles.row, styles.overlay, { width }]}>{children}</View>;
}

function portraitCount({ count, people }: ReactionPill, width: number) {
  return people.length === count && count <= 3 && 61 + (count - 1) * 17 <= width ? count : 0;
}

function Row({ pills, colors, onReact, reduceMotion, media, photoBadge: still, PillContainer = React.Fragment, wrapRow, trailing }: Props) {
  const mounted = useMounted();
  if (!pills.length && !wrapRow) return null;
  const width = media ? media.width - 16 : Infinity;
  const photoBadge = !!still && !!media && width >= photoBadgeWidth;
  const compact = width < 61 && !photoBadge;
  const buttons = pills.map((pill, i) => {
    const { emoji, people, count, mine } = pill;
    const label = count === people.length ? people.map(p => p.name).join(', ') : String(count);
    const tint = mine ? colors.primary : media ? colors.surface : colors.primary + '26';
    const button = <PillContainer key={emoji}><Pop reduceMotion={reduceMotion}>
      <Pressable {...focus} disabled={!onReact} accessibilityRole="button"
        testID={photoBadge && onReact ? 'photo-reaction-' + emoji : undefined}
        hitSlop={photoBadge ? { top: 7, bottom: 7, left: 2, right: 2 } : undefined}
        accessibilityLabel={photoBadge && onReact ? (mine ? 'Remove ' + emoji + ' reaction' : 'React with ' + emoji) : emoji + ', ' + label}
        accessibilityValue={photoBadge && onReact ? { text: count === people.length ? count + ', ' + label : label } : undefined}
        accessibilityState={{ selected: mine, disabled: !onReact }}
        onPress={event => { event.stopPropagation(); onReact?.(mine ? null : emoji); }}
        style={({ pressed }) => [compact ? styles.compact : styles.pill, { backgroundColor: tint, opacity: pressed ? 0.72 : 1 },
          photoBadge && styles.badge, photoBadge && { backgroundColor: colors.background, borderColor: colors.line }]}>
        {/* Only the active album card receives onReact. The native menu
            follows this glyph as the footer wraps and the transcript moves. */}
        <Text testID={mine && onReact && (Platform.OS === 'ios' || Platform.OS === 'android') ? 'reaction-emoji-' + emoji : undefined}
          allowFontScaling={false} style={[styles.emoji, media && styles.mediaEmoji, compact && styles.center, photoBadge && styles.badgeEmoji]}>{emoji}</Text>
        {!compact && (photoBadge ? <Text allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit
          style={[styles.badgeCount, { color: mine ? colors.primary : colors.text }]}>{count}</Text> : portraitCount(pill, width) ? people.map((person, i) =>
          <Pop avatar key={person.id} stack={i > 0} reduceMotion={reduceMotion}>
            <Face person={person} colors={colors} ring={mine ? colors.primary : colors.surface} />
          </Pop>
        ) : <Text allowFontScaling={!media} style={[styles.count, { color: mine ? colors.onPrimary : colors.text }]}>{count}</Text>)}
      </Pressable>
    </Pop></PillContainer>;
    if (media || !trailing) return button;
    // Keep the same keyed parent as pills arrive and leave. Only the last
    // pill reserves space for the clock, and they wrap as one unit.
    const last = i === pills.length - 1;
    return <View key={emoji} style={last && styles.pair}>
      {button}
      {last && <View style={styles.trailing} pointerEvents="none">{trailing}</View>}
    </View>;
  });
  const row = !pills.length ? null : media ? <Overlay size={media} pills={pills} photoBadge={photoBadge}>{buttons}</Overlay> :
    <View style={styles.row}>{buttons}</View>;
  return <ParentMounted.Provider value={mounted}>{wrapRow ? wrapRow(row) : row}</ParentMounted.Provider>;
}

export function ReactionPills(props: Props) {
  return <Row key={props.messageKey} {...props} />;
}

const styles = StyleSheet.create({
  badge: { width: photoBadgeWidth, paddingLeft: 0, paddingRight: 0, justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#1A1011', shadowOpacity: 0.19, shadowOffset: { width: 0, height: 1 }, shadowRadius: 3 },
  badgeEmoji: { fontSize: 18, marginRight: 1 },
  badgeCount: { fontSize: 14, fontWeight: '600', maxWidth: 17, fontVariant: ['tabular-nums'] },
  overlay: { position: 'absolute', bottom: 8, left: 8 },
  strip: { position: 'absolute', left: 0, bottom: 4, flexGrow: 0 },
  stripContent: { gap: 4, paddingHorizontal: 8, paddingVertical: 4 },
  compact: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: 15 },
  center: { marginRight: 0 },
  mediaEmoji: { width: 24, textAlign: 'center' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  pair: { flexDirection: 'row', alignItems: 'center', flexGrow: 1, flexWrap: 'wrap', columnGap: 6 },
  trailing: { marginStart: 'auto' },
  pill: { flexDirection: 'row', alignItems: 'center', minHeight: reactionPillHeight, paddingLeft: 6, paddingRight: 3, borderRadius: 15 },
  emoji: { fontSize: 20, marginRight: 4, includeFontPadding: false },
  count: { fontSize: 13, fontWeight: '600', marginHorizontal: 4 },
  face: { height: 24, width: 24, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photo: { height: 22, width: 22, borderRadius: 11 },
  overlap: { marginLeft: -7 },
  initials: { fontWeight: '700', fontSize: 10, includeFontPadding: false },
});
