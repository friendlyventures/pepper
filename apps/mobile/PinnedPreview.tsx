import React, { useState } from 'react';
import { Animated, Easing, Image, Platform, StyleSheet, Text, View } from 'react-native';

import { colorsById, isDarkTheme, useAppearance } from './appearance';
import { galleryKey } from './mediaGallery';
import type { Message } from './model';
import { pinnedPhotoLayout, type PinPreview } from './pins';
import { PinnedTypingDots } from './TypingBubble';
import { useMediaSource } from './useMediaSource';

type Props = { preview: PinPreview; size: number; stride?: number; frame: string; reduced: boolean };

export function pinnedPreviewLabel(preview: PinPreview) {
  return preview.kind === 'photo' ? 'Photo' : preview.kind === 'typing' ? 'Typing' : preview.text;
}

export function PinnedPreview({ preview, size, stride, frame, reduced }: Props) {
  const theme = useAppearance().active;
  if (preview.kind === 'photo') {
    return <PinnedPhoto key={galleryKey(preview.message)} message={preview.message}
      size={size} frame={frame} reduced={reduced} />;
  }
  const { text, surface } = colorsById[theme];
  const fill = isDarkTheme(theme) ? surface : '#fff';
  const compact = stride === undefined;
  // Right-align short previews. Even at two lines leave a gutter inside
  // the tile so two adjacent pins can both show their full bubbles.
  const width = compact ? 24 : Math.floor((stride + size) / 2) + 3;
  return <View pointerEvents="none" aria-hidden style={{ position: 'absolute',
    top: -Math.round(size * 0.08), end: -6, width, alignItems: 'flex-end' }}>
    {/* Fabric on Windows clips overflowing children to their rounded parent.
        Keep the tail outside that mask and omit its rectangular drop shadow. */}
    {Platform.OS === 'windows' && <View style={[styles.tail, compact && styles.smallTail, { backgroundColor: fill }]} />}
    <View style={[styles.bubble, Platform.OS !== 'windows' && styles.shadow, compact && styles.compact, { backgroundColor: fill }]}>
      {Platform.OS !== 'windows' && <View style={[styles.tail, compact && styles.smallTail, { backgroundColor: fill }]} />}
      {preview.kind === 'typing'
        ? <PinnedTypingDots size={compact ? 4 : 5.5} dotColor={text} reduceMotion={reduced} />
        : compact ? <View style={{ gap: 2 }}>
          <View style={{ backgroundColor: text, borderRadius: 1, width: 12, height: 2 }} />
          <View style={{ backgroundColor: text, borderRadius: 1, width: 8, height: 2 }} />
        </View>
          : <Text style={[styles.text, { color: text }]} numberOfLines={2} maxFontSizeMultiplier={1.25}
            ellipsizeMode="tail">{preview.text}</Text>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  bubble: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3,
    maxWidth: '100%', minWidth: 30, minHeight: 26, paddingHorizontal: 8, paddingVertical: 4,
    borderRadius: 12 },
  shadow: { shadowColor: 'black', shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2, shadowRadius: 4, elevation: 4 },
  compact: { minWidth: 24, minHeight: 18, paddingHorizontal: 3, paddingVertical: 2, gap: 2, borderRadius: 8 },
  tail: { position: 'absolute', bottom: -2, end: 12, width: 8, height: 8, borderRadius: 1, transform: [{ rotate: '45deg' }] },
  smallTail: { width: 6, height: 6, end: 8, bottom: -1 },
  text: { flexShrink: 1, textAlign: 'center', fontSize: 12, lineHeight: 14, includeFontPadding: false },
});

// Only mounted for an unread incoming photo. The thumbnail shares the
// transcript's cache and retries, but never intercepts the pin's gestures.
function PinnedPhoto({ message, size, frame, reduced }: {
  message: Message; size: number; frame: string; reduced: boolean;
}) {
  const { source, failed } = useMediaSource(message, true);
  const [opacity] = useState(() => new Animated.Value(0));
  if (!source) return null;
  const { width, height, radius, corner, inset, top, right } = pinnedPhotoLayout(size);
  function reveal() {
    if (reduced) return opacity.setValue(1);
    Animated.timing(opacity, {
      toValue: 1, duration: 180, easing: Easing.out(Easing.quad), isInteraction: false,
      useNativeDriver: Platform.OS === 'ios' || Platform.OS === 'android',
    }).start();
  }
  return (
    <Animated.View pointerEvents="none" style={{
      position: 'absolute', top, right, width, height, padding: inset, backgroundColor: frame,
      borderRadius: radius, borderBottomLeftRadius: corner, opacity,
      transform: [{ scale: opacity.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }) }],
      ...(Platform.OS !== 'windows' && { ...styles.shadow, shadowOpacity: 0.22 }),
    }}>
      {/* Clip the photo once, leaving the incoming bubble's frame and shadow outside the mask. */}
      <View style={{ flex: 1, overflow: 'hidden', borderRadius: radius - inset, borderBottomLeftRadius: corner - inset }}>
        <Image accessible={false} source={{ uri: source }} resizeMode="cover" fadeDuration={0}
          onError={failed} onLoad={reveal} style={StyleSheet.absoluteFill} />
      </View>
    </Animated.View>
  );
}
