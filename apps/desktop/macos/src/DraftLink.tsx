import React, { useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Text, View } from 'react-native';
import type { ComposerCard } from '../../../mobile/links/composerPreview';
import { draftLink, pendingArtDelay } from '../../shared/draftLink';
import { Glyph, MacPressable, useColors } from './ui';

// A failure can arrive either before or after Send. Keep the previous
// footprint for the first commit, then ease to the natural content height.
// Never retain a copy of the old title, artwork or link hit target.
export function LinkSlot({ holding, reduce, children }: {
  holding: boolean; reduce: boolean; children: React.ReactNode;
}) {
  const [motion] = useState(() => ({
    height: new Animated.Value(0), alpha: new Animated.Value(1),
  }));
  const [settled, setSettled] = useState(!holding);
  const child = useRef<View>(null);
  const resizing = !holding && !settled && !reduce;
  useLayoutEffect(() => {
    if (holding) { setSettled(false); motion.alpha.setValue(1); return; }
    if (!resizing) { setSettled(true); return; }
    const toValue = child.current?.getBoundingClientRect().height ?? 0;
    const options = { duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false };
    motion.alpha.setValue(0);
    const animation = Animated.parallel([
      Animated.timing(motion.height, { ...options, toValue }),
      Animated.timing(motion.alpha, { ...options, toValue: 1 }),
    ]);
    animation.start(({ finished }) => { if (finished) setSettled(true); });
    return () => animation.stop();
  }, [holding, resizing, motion]);
  return <Animated.View style={resizing && { height: motion.height, opacity: motion.alpha }}>
    {/* Include the artwork margins, keeping the bottom
        clipped clear of the receipt until the row finishes growing. */}
    <View style={resizing && { flex: 1, overflow: 'hidden', marginHorizontal: -12, paddingHorizontal: 12,
        marginTop: -7, paddingTop: 7 }}>
      <View ref={child} collapsable={false} onLayout={holding ? e => motion.height.setValue(e.nativeEvent.layout.height) : undefined}>
        {children}
      </View>
    </View>
  </Animated.View>;
}

export function DraftLink({ cardRef, card, height, reply, reduce, dismiss }: {
  cardRef?: React.RefObject<View | null>; card: ComposerCard; reply: boolean; height: number; reduce: boolean; dismiss: () => void;
}) {
  const c = useColors();
  const [fieldWidth, setFieldWidth] = useState(324);
  const { title, host, address, compact, label, image, loading, width, artwork } = draftLink(card, height, fieldWidth, reply);
  const artHeight = useRef(new Animated.Value(loading && !reduce ? 0 : artwork)).current;
  useLayoutEffect(() => {
    if (reduce) { artHeight.setValue(artwork); return; }
    // Most text-only results arrive before we need the reserved image slot.
    const resize = Animated.timing(artHeight, {
      toValue: artwork, delay: loading ? pendingArtDelay : 0, duration: 220,
      easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    resize.start();
    return () => resize.stop();
  }, [artHeight, loading, artwork, reduce]);
  const progress = useRef(new Animated.Value(loading ? 0 : 1)).current;
  useLayoutEffect(() => {
    if (reduce) { progress.setValue(loading ? 0 : 1); return; }
    const animation = Animated.timing(progress, {
      toValue: loading ? 0 : 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, loading, reduce]);
  return <View onLayout={e => setFieldWidth(e.nativeEvent.layout.width)} style={{ paddingHorizontal: 8, paddingTop: 8 }}>
    <View ref={cardRef} collapsable={false} style={{ width, maxWidth: '100%', backgroundColor: c.surface,
      borderRadius: 14, overflow: 'hidden' }}>
      <View accessible accessibilityLabel={label}>
        <Animated.View style={{ height: artHeight,
          backgroundColor: c.panel, overflow: 'hidden' }}>
          {loading && !compact && <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <Glyph name="link" size={24} color={c.muted} />
          </View>}
          {image && <Animated.Image source={{ uri: image }} resizeMode="contain" style={{ width, height: artwork, opacity: progress }} />}
        </Animated.View>
        <View style={{ minHeight: 60, flexDirection: 'row', alignItems: 'center', paddingLeft: 10, paddingRight: image && artwork ? 10 : 38 }}>
          {compact && image && <Image source={{ uri: image }} resizeMode="contain" style={{ width: 44, height: 44, marginRight: 8 }} />}
          <View style={{ flex: 1, paddingVertical: 6 }}>
            <Text numberOfLines={1} ellipsizeMode="head" style={{ color: c.primaryHover, fontWeight: '600', fontSize: 11, lineHeight: 15 }}>{host}</Text>
            {loading && <View style={{ backgroundColor: c.muted, opacity: 0.16, width: '65%', height: 9, borderRadius: 5, marginTop: 7 }} />}
            {!!title && <Animated.Text numberOfLines={artwork ? 3 : 2} style={{ opacity: progress, fontSize: 13, fontWeight: '600', lineHeight: 16, color: c.text }}>{title}</Animated.Text>}
            {!!address && <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 15, color: c.text }}>{address}</Text>}
          </View>
        </View>
      </View>
      <MacPressable highlight={c.selection} focusable accessibilityRole="button" accessibilityLabel="Remove link preview" onPress={dismiss}
        style={{ position: 'absolute', right: 2, top: 2, height: 26, width: 26, borderRadius: 13,
          alignItems: 'center', justifyContent: 'center', cursor: 'pointer', backgroundColor: c.panel }}>
        <Glyph name="xmark" color={c.text} size={12} />
      </MacPressable>
    </View>
  </View>;
}
