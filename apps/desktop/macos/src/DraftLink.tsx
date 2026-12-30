import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Image, Text, View } from 'react-native';
import type { ComposerCard } from '../../../mobile/links/composerPreview';
import { draftLink } from '../../shared/draftLink';
import { Glyph, MacPressable, useColors } from './ui';

export function DraftLink({ card, height, reduce, dismiss }: {
  card: ComposerCard; height: number; reduce: boolean; dismiss: () => void;
}) {
  const c = useColors();
  const [fieldWidth, setFieldWidth] = useState(324);
  const { title, host, label, image, loading, width, artwork } = draftLink(card, height, fieldWidth);
  const progress = useRef(new Animated.Value(loading ? 0 : 1)).current;
  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: loading ? 0 : 1, duration: reduce ? 0 : 220, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    });
    animation.start();
    return () => animation.stop();
  }, [progress, loading, reduce]);
  const expand = (from: number, to: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [from, to] });
  return <View onLayout={e => setFieldWidth(e.nativeEvent.layout.width)} style={{ paddingHorizontal: 8, paddingTop: 8 }}>
    <Animated.View style={{ width: expand(156, width), maxWidth: '100%', backgroundColor: c.surface,
      borderRadius: 14, overflow: 'hidden' }}>
      <View accessible accessibilityLabel={label}>
        {image && <Animated.View style={{ height: expand(0, artwork), opacity: progress, overflow: 'hidden' }}>
          <Image source={{ uri: image }} resizeMode="contain" style={{ width, height: artwork }} />
        </Animated.View>}
        <View style={{ height: 60, justifyContent: 'center', paddingLeft: 10, paddingRight: image ? 10 : 38 }}>
          {loading ? <ActivityIndicator size="small" color={c.muted} style={{ alignSelf: 'flex-start', marginBottom: 4 }} />
            : <Text numberOfLines={2} style={{ fontSize: 13, fontWeight: '600', lineHeight: 16, color: c.text }}>{title}</Text>}
          <Text numberOfLines={1} style={{ color: c.muted, fontSize: 11, lineHeight: 15 }}>{host}</Text>
        </View>
      </View>
      <MacPressable highlight={c.selection} focusable accessibilityRole="button" accessibilityLabel="Remove link preview" onPress={dismiss}
        style={{ position: 'absolute', right: 5, top: 5, height: 26, width: 26, borderRadius: 13,
          alignItems: 'center', justifyContent: 'center', cursor: 'pointer', backgroundColor: c.panel }}>
        <Glyph name="xmark" color={c.text} size={12} />
      </MacPressable>
    </Animated.View>
  </View>;
}
