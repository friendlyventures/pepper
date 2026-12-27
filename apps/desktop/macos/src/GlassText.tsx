import React, { useMemo } from 'react';
import { Animated } from 'react-native';

import { MessageText, type useMessageContent } from '../../../mobile/links/MessageText';
import { glassDuration, glassFrame, glassLiftDelay, receiptOpacity } from '../../../mobile/screens/glassFlight';
import { bubbleInsets, composerHeight, textMetrics } from '../../shared/transcript';
import { BubbleTime } from './BubbleTime';
import { useColors } from './ui';

// RN macOS uses Animated in place of Reanimated worklets. Sample the same
// trajectory at 120 Hz once per destination, then interpolate on the send clock.
const steps = Math.ceil(glassDuration * 120 / 1000);
const ticks = Array.from({ length: steps + 1 }, (_, i) => i * glassDuration / steps);
export const glassEditorHeight = 6 * textMetrics.lineHeight + 16;

export function makeGlassFlight(progress: Animated.Value, height: number) {
  const elapsed = new Animated.Value(0);
  return {
    elapsed,
    backdropTop: height > composerHeight
      ? progress.interpolate({ inputRange: [0, 1], outputRange: [composerHeight - height, 0] }) : undefined,
    // The send control is outside the editor on macOS. Fade it out
    // before the rising text crosses its slot, keeping the row geometry.
    sendOpacity: elapsed.interpolate({
      inputRange: [0, glassLiftDelay, glassDuration * 0.58, glassDuration * 0.84],
      outputRange: [1, 0, 0, 1],
    }),
    receipt: elapsed.interpolate({ inputRange: ticks, outputRange: ticks.map(receiptOpacity) }),
  };
}

export function GlassText({ elapsed, progress, from, to, offset, draftGrowth, content, time }: {
  elapsed: Animated.Value;
  progress: Animated.Value;
  from: { x: number; y: number; width: number; height: number };
  to: { left: number; top: number; width: number; height: number; caption: number };
  offset: number;
  draftGrowth?: number;
  content: ReturnType<typeof useMessageContent>;
  time?: number;
}) {
  const c = useColors();
  const { x, y, width, height } = from;
  const { paddingHorizontal, paddingVertical } = bubbleInsets;
  const styles = useMemo(() => {
    const insetDelta = 8 - paddingVertical;
    const body = to.caption + 2 * paddingVertical;
    const scroll = Math.min(Math.max(0, offset), Math.max(0, to.caption - height + 16));
    const frames = ticks.map(ms => glassFrame(ms, { x, y: y + insetDelta, width, height },
      { x: to.left, y: to.top, width: to.width, height: body, footerHeight: to.height - body },
      { space: 0, leading: false, insetDelta, pivotHeight: 3 * textMetrics.lineHeight + 16 }));
    const curve = (read: (frame: ReturnType<typeof glassFrame>) => number) =>
      elapsed.interpolate({ inputRange: ticks, outputRange: frames.map(read) });
    const transform = [{ scale: curve(f => f.scale) }];
    // When a new draft is already being typed the list has risen by its
    // extra height. Keep both layers with it and behind the new editor.
    const layer = { marginTop: -(draftGrowth ?? 0), position: 'absolute', transformOrigin: 'left top', transform } as const;
    return {
      shell: { ...layer, zIndex: 1, left: curve(f => f.x), top: curve(f => f.y),
        width: curve(f => f.width), height: curve(f => f.height),
        borderRadius: curve(f => 18 - 3 * f.gather), borderBottomRightRadius: curve(f => 18 - 13 * f.gather) },
      text: { ...layer, zIndex: draftGrowth === undefined ? 3 : 1, left: curve(f => f.textX), top: curve(f => f.textY),
        width: to.width, height: curve(f => f.textHeight), overflow: 'hidden' as const },
      glyphs: { paddingHorizontal, paddingTop: paddingVertical, top: curve(f => -scroll * (1 - f.lift)) },
      clock: { position: 'absolute' as const, bottom: paddingVertical, right: paddingHorizontal,
        opacity: progress.interpolate({ inputRange: [0.75, 1], outputRange: [0, 1], extrapolate: 'clamp' }) },
    };
  }, [elapsed, progress, x, y, width, height, offset, draftGrowth, to, paddingHorizontal, paddingVertical]);

  // The fill passes behind the real glass. Keep the glyphs above it at
  // the landed line width so refraction cannot blur them or change wraps.
  return <>
    <Animated.View pointerEvents="none" accessibilityElementsHidden style={[styles.shell, { backgroundColor: c.outgoing }]}>
      {time !== undefined && <Animated.View style={styles.clock}><BubbleTime createdAt={time} mine /></Animated.View>}
    </Animated.View>
    <Animated.View pointerEvents="none" accessibilityElementsHidden style={styles.text}>
      <Animated.View style={styles.glyphs}>
        <MessageText content={content} colors={c} desktop moving style={[textMetrics, { color: c.onOutgoing }]} />
      </Animated.View>
    </Animated.View>
  </>;
}
