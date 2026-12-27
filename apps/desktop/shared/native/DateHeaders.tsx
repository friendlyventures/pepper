import React, { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { albumKey, type AlbumRow } from '../../../mobile/albums';
import type { Message } from '../../../mobile/model';
import { dateChip, dayTitle, pinnedDate, startsNewDay } from '../../../mobile/transcriptDates';

const inset = (dateChip.slot - dateChip.height) / 2;
type Material = {
  Glass?: React.ComponentType<{ radius: number; children: React.ReactNode }>;
  colors: { surface: string; text: string };
};
type Day = { stamp: number; top: number; inline?: Animated.Value };
export type DateHandle = { layout: () => void; scroll: (y: number, moved: boolean) => void };
const Dates = React.createContext<(Material & { labels: Map<number, Animated.Value> }) | null>(null);

function Chip({ stamp }: { stamp: number }) {
  const { Glass, colors } = React.useContext(Dates)!;
  const chip = <View style={[styles.chip, !Glass && { backgroundColor: colors.surface + 'EB' }]}>
    <Text numberOfLines={1} maxFontSizeMultiplier={1.3}
      style={{ fontSize: 12, textAlign: 'center', color: colors.text, fontWeight: '500' }}>{dayTitle(stamp)}</Text>
  </View>;
  // AppKit provides NSGlassEffectView and a reduced-transparency fallback.
  return Glass ? <Glass radius={dateChip.height / 2}>{chip}</Glass> : chip;
}

export function DaySeparator({ createdAt }: { createdAt: number }) {
  const { labels } = React.useContext(Dates)!;
  const [opacity] = useState(() => new Animated.Value(1));
  useLayoutEffect(() => {
    labels.set(createdAt, opacity);
    return () => { labels.delete(createdAt); };
  }, [labels, createdAt, opacity]);
  return <Animated.View pointerEvents="none" style={[styles.slot, { opacity }]}>
    <Chip stamp={createdAt} />
  </Animated.View>;
}

type Props = Material & {
  ref: React.Ref<DateHandle>;
  children: React.ReactNode;
  rows: readonly AlbumRow[];
  before?: Message;
  frames: React.RefObject<ReadonlyMap<string, { y: number; height: number }>>;
  top: number;
  reduce: boolean;
};

// The scroll view already measures its cells for read tracking. Rebuild the
// date index once per layout batch, never measure a second copy of a bubble.
export function DateHeaders({ ref, children, rows, before, frames, top, reduce, Glass, colors }: Props) {
  const pinTop = top + inset;
  const [labels] = useState(() => new Map<number, Animated.Value>());
  const material = useMemo(() => ({ Glass, colors, labels }), [Glass, colors, labels]);
  const [opacity] = useState(() => new Animated.Value(0));
  const [lift] = useState(() => new Animated.Value(0));
  const [stamp, setStamp] = useState<number>();
  const info = useMemo(() => new Map(rows.map((row, i) =>
    [albumKey(row), { stamp: row.createdAt, separator: startsNewDay((rows[i - 1] ?? before)?.createdAt, row.createdAt) }])),
  [rows, before]);
  const state = useRef({
    y: 0, days: [] as Day[], crossed: 0, shown: false, moving: false, offset: 0, stamp: undefined as number | undefined,
    frame: undefined as number | undefined, timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const controller = useMemo(() => {
    const s = state.current;
    function update() {
      const line = s.y + pinTop;
      // Only touch labels that crossed the header. An inline separator keeps
      // its layout slot while the floating copy owns the same pixels.
      while (s.crossed < s.days.length && s.days[s.crossed].top < line) s.days[s.crossed++].inline?.setValue(0);
      while (s.crossed && s.days[s.crossed - 1].top >= line) s.days[--s.crossed].inline?.setValue(1);
      const day = pinnedDate(s.days, line);
      if (s.stamp !== day?.stamp) setStamp(s.stamp = day?.stamp);
      if (day && day.offset !== s.offset) lift.setValue(s.offset = day.offset);
      const handoff = !!day && day.distance < dateChip.fadeThreshold;
      const shown = !!day && (handoff || s.moving);
      if (shown === s.shown) return;
      s.shown = shown;
      if (reduce || handoff || !day) opacity.setValue(shown ? 1 : 0);
      else Animated.timing(opacity, {
        toValue: shown ? 1 : 0, duration: shown ? dateChip.fadeInMs : dateChip.fadeOutMs,
        useNativeDriver: false, isInteraction: false,
      }).start();
    }
    function layout() {
      if (s.frame !== undefined) return;
      s.frame = requestAnimationFrame(() => {
        s.frame = undefined;
        let first: { top: number; stamp: number; separator: boolean } | undefined;
        const days: Day[] = [];
        for (const [id, frame] of frames.current) {
          const row = info.get(id);
          if (!row || !frame.height) continue;
          const top = frame.y + inset;
          if (!first || top < first.top) first = { ...row, top };
          if (row.separator) days.push({ stamp: row.stamp, top, inline: labels.get(row.stamp) });
        }
        // FlatList can recycle the first separator of a long day.
        if (first && !first.separator) days.push({ stamp: first.stamp, top: -Infinity });
        days.sort((a, b) => a.top - b.top);
        s.days = days;
        s.crossed = days.findIndex(day => day.top >= s.y + pinTop);
        if (s.crossed < 0) s.crossed = days.length;
        days.forEach((day, i) => day.inline?.setValue(i < s.crossed ? 0 : 1));
        update();
      });
    }
    function scroll(y: number, moved: boolean) {
      s.y = y;
      if (moved) {
        s.moving = true;
        clearTimeout(s.timer);
        s.timer = setTimeout(() => { s.moving = false; update(); }, dateChip.lingerMs);
      }
      update();
    }
    return { layout, scroll };
  }, [info, frames, labels, lift, opacity, pinTop, reduce]);
  useImperativeHandle(ref, () => controller, [controller]);
  useLayoutEffect(() => {
    const s = state.current;
    controller.layout();
    return () => {
      if (s.frame !== undefined) cancelAnimationFrame(s.frame);
      s.frame = undefined;
    };
  }, [controller]);
  useLayoutEffect(() => {
    const s = state.current;
    return () => { clearTimeout(s.timer); opacity.stopAnimation(); };
  }, [opacity]);
  return <Dates.Provider value={material}>
    {children}
    {stamp !== undefined && <View pointerEvents="none" accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" style={[styles.clip, { top: pinTop }]}>
      <Animated.View style={{ opacity, transform: [{ translateY: lift }] }}>
        <Chip stamp={stamp} />
      </Animated.View>
    </View>}
  </Dates.Provider>;
}

const styles = StyleSheet.create({
  slot: { height: dateChip.slot, alignItems: 'center', justifyContent: 'center' },
  clip: { position: 'absolute', left: 0, right: 0,
    height: dateChip.height, overflow: 'hidden', alignItems: 'center' },
  chip: { height: dateChip.height, borderRadius: dateChip.height / 2, justifyContent: 'center', paddingHorizontal: 6 },
});
