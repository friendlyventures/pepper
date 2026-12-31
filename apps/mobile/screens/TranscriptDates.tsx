import { createContext, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { type FlatListProps, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing, ReduceMotion, type SharedValue, useAnimatedReaction, useAnimatedStyle, useDerivedValue,
  useReducedMotion, useSharedValue, withDelay, withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { albumKey, type AlbumRow } from '../albums';
import { dateChip, dayTitle, landingDate, pinnedDate, startsNewDay } from '../transcriptDates';
import { conversationHeaderTop } from './ConversationHeader';
import { GroupCell, PortraitLimit } from './GroupPortrait';
import type { Insertion } from './MessageMotion';
import { useScreen } from './Screen';
import { actionSize, useTheme } from './theme';
import { ControlSurface } from './ui';

const inset = dateChip.gap / 2;
type Marker = { top: number; stamp: number };
type Geometry = { days: Marker[]; tops: Record<number, number> };

// Reuse FlatList's layout events. In an inverted list the visual top of a
// cell is -(y + height), relative to the bottom of the scrollable content.
// Only publish day boundaries, and only once per batch of layout changes.
function dateRegistry(geometry: SharedValue<Geometry>) {
  const heights = new Map<string, number>();
  const cells = new Map<string, number>();
  let rows = new Map<string, { stamp: number; separator: boolean }>();
  let frame: number | undefined;
  function flush() {
    frame = undefined;
    const days: Marker[] = [];
    const tops: Record<number, number> = {};
    let first: Marker | undefined;
    for (const [key, top] of cells) {
      const row = rows.get(key);
      if (!row) continue;
      const cell = { top, stamp: row.stamp };
      if (!first || cell.top < first.top) first = cell;
      if (row.separator) {
        days.push(cell);
        tops[cell.stamp] = cell.top;
      }
    }
    days.sort((a, b) => a.top - b.top);
    // The mounted window may start partway through an earlier day.
    if (first && first !== days[0]) days.unshift({ stamp: first.stamp, top: -Infinity });
    geometry.set({ days, tops });
  }
  function schedule() { frame ??= requestAnimationFrame(flush); }
  return {
    update(items: AlbumRow[], starts: boolean[]) {
      rows = new Map(items.map((row, i) => [albumKey(row), { stamp: row.createdAt, separator: starts[i] }]));
      schedule();
    },
    heights,
    place(key: string, top: number, height: number) { heights.set(key, height); cells.set(key, top); schedule(); },
    remove(key: string) { heights.delete(key); cells.delete(key); schedule(); },
    dispose() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}

export function useTranscriptDates(rows: AlbumRow[], preceding: number | undefined, offset: SharedValue<number>,
  headerProgress: SharedValue<number>, vertical: boolean, fixed: boolean, insertions: Insertion[], separateHeader = false) {
  const alpha = useSharedValue(0);
  const height = useSharedValue(0);
  const geometry = useSharedValue<Geometry>({ days: [], tops: {} });
  const reduced = useReducedMotion();
  const registry = useMemo(() => dateRegistry(geometry), [geometry]);
  const starts = useMemo(() => rows.map((row, i) => startsNewDay(rows[i + 1]?.createdAt ?? preceding, row.createdAt)),
    [rows, preceding]);
  const landing = useMemo(() => {
    if (!insertions.length) return;
    for (const item of insertions) {
      if (!item.flight) continue;
      const row = rows.find((row, i) => starts[i] && albumKey(row) === item.flight?.firstKey);
      if (row) return { stamp: row.createdAt, layout: item.layout };
    }
  }, [insertions, rows, starts]);
  useLayoutEffect(() => {
    registry.update(rows, starts);
    return registry.dispose;
  }, [registry, rows, starts]);
  const { chatBar } = useScreen();
  const expanded = separateHeader ? 8 : conversationHeaderTop(vertical) + (chatBar?.marginTop ?? 0) + actionSize + 8;
  const pin = useDerivedValue(() => fixed ? expanded : expanded - (expanded - 8) * headerProgress.value);
  const line = useDerivedValue(() => pin.value - height.value - offset.value);
  const context = useMemo(() => ({ geometry, line, registry, landing }), [geometry, line, registry, landing]);
  return {
    context, starts, height, pin, alpha,
    begin() {
      alpha.set(withTiming(1, { duration: reduced ? 0 : dateChip.fadeInMs, easing: Easing.out(Easing.quad) }));
    },
    end() {
      alpha.set(withDelay(dateChip.lingerMs, withTiming(0, {
        duration: reduced ? 0 : dateChip.fadeOutMs, easing: Easing.inOut(Easing.quad),
      }), ReduceMotion.Never));
    },
  };
}

type Dates = ReturnType<typeof useTranscriptDates>;
export const DateGeometry = createContext<Dates['context'] | null>(null);
type Renderer = NonNullable<FlatListProps<AlbumRow>['CellRendererComponent']>;

export const DateCell: Renderer = function DateCell(props) {
  const { registry } = useContext(DateGeometry)!;
  const grouped = useContext(PortraitLimit) !== null;
  const { cellKey, style, children, onLayout, onFocusCapture } = props;
  useLayoutEffect(() => () => registry.remove(cellKey), [registry, cellKey]);
  const layout: NonNullable<typeof onLayout> = event => {
    const { y, height } = event.nativeEvent.layout;
    registry.place(cellKey, inset - y - height, height);
    onLayout?.(event);
  };
  return grouped ? <GroupCell {...props} onLayout={layout} /> :
    <View style={style} {...{ onFocusCapture }} onLayout={layout}>{children}</View>;
};

export function Chip({ stamp }: { stamp: number }) {
  const { color } = useTheme();
  return <View style={styles.chip}>
    <ControlSurface radius={dateChip.height / 2}
      fallback={Platform.OS === 'ios' ? color.panel : color.panel + 'F2'} />
    <Text maxFontSizeMultiplier={1.2} numberOfLines={1} adjustsFontSizeToFit
      style={[styles.text, { color: color.text }]}>{dayTitle(stamp)}</Text>
  </View>;
}

function LandingChip({ stamp, layout }: { stamp: number; layout?: Insertion['layout'] }) {
  const alpha = useSharedValue(0);
  const frame = useDerivedValue(() => {
    if (!layout) return { translateY: 0, ready: true };
    const end = layout.destination.value;
    return landingDate(end.row, end.dock - layout.dock, layout.progress.value, layout.elapsed.value);
  });
  useAnimatedReaction(() => frame.value.ready, (ready, before) => {
    if (ready && !before) alpha.set(withTiming(1, { duration: 135, reduceMotion: ReduceMotion.System }));
  });
  const style = useAnimatedStyle(() => ({
    opacity: alpha.value, transform: [{ translateY: frame.value.translateY }],
  }));
  return <Animated.View style={style}><Chip stamp={stamp} /></Animated.View>;
}

export function DaySeparator({ stamp }: { stamp: number }) {
  const { geometry, line, landing } = useContext(DateGeometry)!;
  // Keep the same opacity through handoff to normal layout. Scrolling an
  // existing day into view never starts a new animation.
  const [sent] = useState(stamp === landing?.stamp);
  const inline = useAnimatedStyle(() => ({ opacity: geometry.value.tops[stamp] < line.value ? 0 : 1 }));
  return <Animated.View pointerEvents="none" style={[styles.inline, inline]}>
    {sent ? <LandingChip stamp={stamp} layout={stamp === landing?.stamp ? landing.layout : undefined} /> : <Chip stamp={stamp} />}
  </Animated.View>;
}

export function FloatingDate({ dates: { context: { geometry, line, landing }, pin, alpha } }: { dates: Dates }) {
  const pending = landing?.stamp;
  const [stamp, setStamp] = useState<number>();
  const current = useDerivedValue(() => pinnedDate(geometry.value.days, line.value));
  useAnimatedReaction(() => current.value?.stamp, (value, previous) => {
    if (value !== undefined && value !== previous) scheduleOnRN(setStamp, value);
  });
  const anchor = useAnimatedStyle(() => ({ transform: [{ translateY: pin.value }] }));
  const presentation = useAnimatedStyle(() => {
    const day = current.value;
    return {
      opacity: !day || day.stamp !== stamp || stamp === pending ? 0 : day.distance < dateChip.fadeThreshold ? 1 : alpha.value,
      transform: [{ translateY: day?.offset ?? 0 }],
    };
  });
  if (stamp === undefined) return null;
  return <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={[styles.anchor, anchor]}>
    <Animated.View style={presentation}><Chip stamp={stamp} /></Animated.View>
  </Animated.View>;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', top: 0, left: 0, right: 0, alignItems: 'center', overflow: 'hidden' },
  inline: { height: dateChip.slot, alignItems: 'center', justifyContent: 'center' },
  chip: { alignSelf: 'center', height: dateChip.height, justifyContent: 'center', paddingHorizontal: 6 },
  text: { fontSize: 13, fontWeight: '500', includeFontPadding: false },
});
