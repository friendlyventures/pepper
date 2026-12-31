import { type ComponentRef, type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import type { Colors } from '../../../packages/brand/themes';
import type { ComposerCard } from '../links/composerPreview';
import { loadingLinkAspect, loadingLinkWidth, pendingArtDelay } from '../links/linkCard';
import { isMapLink } from '../links/mapsPreview';
import { SymbolView } from './symbols';

const reveal = { duration: 260, easing: Easing.bezier(0.2, 0.8, 0.2, 1) };
const dissolve = FadeIn.duration(180);

// Only mounted for sends whose paste was still resolving. Keep intrinsic
// layout for the first measurement, then animate the actual space in the
// inverted list, including a lookup that fails and leaves only the URL.
export function ResolvingLink({ pending, captionAfter, children }: { pending: boolean; captionAfter: boolean; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  const extent = useSharedValue(-1);
  const target = useRef(-1);
  const viewport = useAnimatedStyle(() => ({
    height: extent.value < 0 ? undefined : extent.value,
  }));
  if (reduceMotion) return children;
  // Keep the same text mounted through success and failure. Fading the
  // entire row in again would briefly leave an empty bubble. Pin a trailing
  // caption to the lower edge so taller artwork never pushes it out of view.
  return <Animated.View style={[styles.clip, captionAfter && styles.pinBottom, viewport]}>
    <View style={{ flexShrink: 0 }} onLayout={({ nativeEvent: { layout } }) => {
      if (target.current === layout.height) return;
      target.current = layout.height;
      extent.set(pending || extent.get() < 0 ? layout.height : withTiming(layout.height, reveal));
    }}>
      {children}
    </View>
  </Animated.View>;
}

// Measure the content independently of its animated viewport. The caret stays
// anchored above the keyboard while the artwork unfolds into the conversation.
export function ComposerLinkPreview({ card, dismiss, color, compact, reduceMotion, ref }: {
  ref?: Ref<ComponentRef<typeof View>>;
  card?: ComposerCard; dismiss: () => void; color: Colors; compact: boolean; reduceMotion: boolean;
}) {
  const { height, width, fontScale } = useWindowDimensions();
  const extent = useSharedValue(0);
  const viewport = useAnimatedStyle(() => ({ height: extent.value, marginTop: Math.min(6, extent.value) }));
  const [reserveArt, setReserveArt] = useState(false);
  const place = !!card && isMapLink(card.href);
  const wide = !place && !compact && height >= 730 && width < height && fontScale < 1.35;
  // Fast metadata-only responses should never open and immediately retract
  // an empty artwork pane. A real result never waits for this timer.
  const waiting = wide && card?.loading;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setReserveArt(true), pendingArtDelay);
    return () => clearTimeout(timer);
  }, [waiting]);
  useLayoutEffect(() => {
    if (!card) extent.set(reduceMotion ? 0 : withTiming(0, reveal));
  }, [card, extent, reduceMotion]);
  if (!card) return <Animated.View pointerEvents="none" style={viewport} />;
  const { page, host, loading } = card;
  const image = page?.image;
  const artwork = !place && (image || (loading && (!wide || reserveArt)));
  return (
    <Animated.View ref={ref} collapsable={false} style={[styles.frame, { backgroundColor: color.panel }, viewport]}>
      <View style={styles.content} onLayout={({ nativeEvent: { layout } }) => {
        extent.set(reduceMotion ? layout.height : withTiming(layout.height, reveal));
      }}>
        <View accessible accessibilityLiveRegion="polite"
          accessibilityLabel={[loading && 'Loading preview', page?.title, place && page?.description, host].filter(Boolean).join(', ')}
          style={!wide && styles.row}>
          {artwork ? <View style={[wide ? { width: '100%', aspectRatio: image
            ? Math.max(loadingLinkAspect, image.width / image.height) : loadingLinkAspect } : styles.thumb,
            { backgroundColor: color.line, overflow: 'hidden' }]}>
            {image && <Animated.Image entering={reduceMotion ? undefined : dissolve} accessible={false} source={{ uri: 'data:image/jpeg;base64,' + image.jpeg }}
              fadeDuration={0} style={StyleSheet.absoluteFill} />}
          </View>
            : !wide && <SymbolView name={place ? 'mappin.and.ellipse' : 'link'} size={20} tintColor={color.primary} />}
          <View style={wide ? [styles.caption, !artwork && styles.clearClose] : styles.details}>
            {!place && <Text numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={1.6}
              style={[styles.note, { color: color.primaryHover }]}>{host}</Text>}
            {loading && <View style={[styles.placeholder, { backgroundColor: color.line }]} />}
            {page && <Animated.Text entering={reduceMotion ? undefined : dissolve} numberOfLines={wide ? 3 : 2} maxFontSizeMultiplier={1.6}
              style={[styles.title, { color: color.text }]}>{page.title}</Animated.Text>}
            {place && page?.description && <Text numberOfLines={2} maxFontSizeMultiplier={1.6}
              style={[styles.note, { color: color.text }]}>{page.description}</Text>}
            {place && <Text numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={1.6}
              style={[styles.note, { color: color.muted }]}>{host}</Text>}
          </View>
        </View>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Remove link preview"
        accessibilityHint="Keeps the link in your message" testID="dismiss-link-preview"
        onPress={dismiss} style={styles.close}>
        {({ pressed }) => <View style={[styles.circle, wide && styles.corner, { backgroundColor: pressed ? color.line : color.surface }]}>
          <SymbolView name="xmark" weight="bold" size={12} tintColor={color.text} />
        </View>}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  pinBottom: { justifyContent: 'flex-end' },
  frame: { marginHorizontal: 6, maxWidth: loadingLinkWidth + 26, borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden' },
  placeholder: { width: '72%', height: 10, borderRadius: 5, marginVertical: 4 },
  content: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  clearClose: { paddingRight: 46 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 10, paddingRight: 46, paddingVertical: 8 },
  thumb: { width: 44, height: 44, borderRadius: 8 },
  details: { flex: 1, gap: 2 },
  caption: { paddingHorizontal: 13, paddingTop: 8, paddingBottom: 7, gap: 3 },
  title: { fontWeight: '600', fontSize: 15, letterSpacing: -0.2 },
  note: { fontWeight: '600', fontSize: 13 },
  close: { position: 'absolute', top: 0, right: 0, width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  corner: { marginLeft: 12, marginBottom: 12 },
  circle: { height: 26, width: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
