import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { usePhotoSource } from '../../mobile/MessagePhoto';
import type { Message } from '../../mobile/model';

type Props = {
  first: Message;
  glyph: (name: 'photo' | 'play' | 'attachment' | 'forward') => React.ReactNode;
};

// Use the first item in the actual forward selection, even for a partial album.
// Never fetch a video or GIF just to populate the options button.
export function ForwardPreviewIcon({ first, glyph }: Props) {
  if (first.image && !first.image.kind) return <Photo first={first} glyph={glyph} />;
  return glyph(first.image ? 'play' : first.attachment ? 'attachment' : 'forward');
}

function Photo({ first, glyph }: Props) {
  const { source, failed } = usePhotoSource(first);
  return <View pointerEvents="none" style={s.thumbnail}>
    {source ? <Image accessible={false} source={{ uri: source }} resizeMode="cover"
      style={StyleSheet.absoluteFill} onError={failed} /> : glyph('photo')}
  </View>;
}

const s = StyleSheet.create({
  thumbnail: { width: 34, height: 34, borderRadius: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
});
