import { ActivityIndicator, Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import type { Colors } from '../../../packages/brand/themes';
import type { ComposerCard } from '../links/composerPreview';
import { isMapLink } from '../links/mapsPreview';
import { SymbolView } from './symbols';

const reveal = { duration: 260, easing: Easing.bezier(0.2, 0.8, 0.2, 1) };

// Measure the content independently of its animated viewport. The caret stays
// anchored above the keyboard while the artwork unfolds into the conversation.
export function ComposerLinkPreview({ card, dismiss, color, compact, reduceMotion }: {
  card: ComposerCard; dismiss: () => void; color: Colors; compact: boolean; reduceMotion: boolean;
}) {
  const { height, width, fontScale } = useWindowDimensions();
  const { page, host, loading } = card;
  const image = page?.image;
  const place = page && isMapLink(card.href);
  const wide = !!image && !compact && height >= 730 && width < height && fontScale < 1.35;
  const extent = useSharedValue(0);
  const viewport = useAnimatedStyle(() => ({ height: extent.value }));
  return (
    <Animated.View style={[styles.frame, { backgroundColor: color.panel }, viewport]}>
      <View style={styles.content} onLayout={({ nativeEvent: { layout } }) => {
        extent.set(reduceMotion ? layout.height : withTiming(layout.height, reveal));
      }}>
        <Animated.View key={loading ? 'pending' : 'ready'} accessible accessibilityLiveRegion="polite"
          accessibilityLabel={[loading && 'Loading preview', page?.title, place && page.description, host].filter(Boolean).join(', ')}
          entering={reduceMotion ? undefined : FadeIn.duration(180)} style={!wide && styles.row}>
          {image ? <Image accessible={false} source={{ uri: 'data:image/jpeg;base64,' + image.jpeg }}
            fadeDuration={0} style={wide ? { width: '100%', aspectRatio: Math.max(1.9, image.width / image.height),
              maxHeight: 202 } : styles.thumb} />
            : loading && !reduceMotion ? <ActivityIndicator color={color.muted} />
            : <SymbolView name={place ? 'mappin.and.ellipse' : 'link'} size={20} tintColor={color.primary} />}
          <View style={wide ? styles.caption : styles.details}>
            {page && <Text numberOfLines={wide ? 3 : 2} maxFontSizeMultiplier={1.6}
              style={[styles.title, { color: color.text }]}>{page.title}</Text>}
            {place && page.description && <Text numberOfLines={2} maxFontSizeMultiplier={1.6}
              style={[styles.note, { color: color.text }]}>{page.description}</Text>}
            <Text numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={1.6}
              style={[styles.note, { color: color.muted }]}>{host}</Text>
          </View>
        </Animated.View>
        <Pressable accessibilityRole="button" accessibilityLabel="Remove link preview"
          accessibilityHint="Keeps the link in your message" testID="dismiss-link-preview"
          onPress={dismiss} style={styles.close}>
          {({ pressed }) => <View style={[styles.circle, wide && styles.corner, { backgroundColor: pressed ? color.line : color.surface }]}>
            <SymbolView name="xmark" weight="bold" size={12} tintColor={color.text} />
          </View>}
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  frame: { marginHorizontal: 6, marginTop: 6, borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden' },
  content: { position: 'absolute', top: 0, left: 0, right: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingLeft: 10, paddingRight: 46, paddingVertical: 8 },
  thumb: { width: 44, height: 44, borderRadius: 8 },
  details: { flex: 1, gap: 2 },
  caption: { paddingHorizontal: 11, paddingVertical: 9, gap: 3 },
  title: { fontWeight: '600', fontSize: 15, letterSpacing: -0.2 },
  note: { fontSize: 13 },
  close: { position: 'absolute', top: 0, right: 0, width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  corner: { marginLeft: 12, marginBottom: 12 },
  circle: { height: 26, width: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
});
