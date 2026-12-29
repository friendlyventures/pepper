import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colorsById } from '../appearance';
import { useChat } from '../chatContext';
import { hasCachedClip } from '../clipReplay';
import { mediaBytesLabel } from '../mediaQuality';
import type { Message } from '../model';
import { deferredVideo } from '../receivedVideo';
import { useVideoDuration } from '../useVideoDuration';
import { cameraControl } from './theme';

export function useVideoBadge(message: Message, visible: boolean) {
  const { loadVideo, conserveMobileData } = useChat();
  const duration = useVideoDuration(message);
  const [missing, setMissing] = useState(false);
  // A poster is not evidence that the full movie is on this device. Recheck
  // on return from the viewer, even when the cover never unmounted.
  const warn = conserveMobileData && deferredVideo(message) && !message.notificationPreview &&
    message.status !== 'queued' && message.status !== 'failed';
  useFocusEffect(useCallback(() => {
    if (visible && warn) setMissing(!hasCachedClip(message, loadVideo));
  }, [visible, warn, message, loadVideo]));

  if (message.image?.kind !== 'video') return '';
  const size = warn && missing ? mediaBytesLabel(message.image.size) : undefined;
  return [duration, size].filter(Boolean).join(' · ');
}

export function VideoBadge({ label, compact, tile }: { label: string; compact?: boolean; tile?: boolean }) {
  if (!label) return null;
  return <View pointerEvents="none" style={[styles.corner, tile && styles.tile, compact && styles.compact]}>
    <Text accessible={false} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}
      style={[styles.label, tile && styles.small]}>{label}</Text>
  </View>;
}

const styles = StyleSheet.create({
  corner: { position: 'absolute', left: 8, top: 8, right: 8, alignItems: 'flex-start' },
  tile: { left: 5, top: 5, right: 5 },
  compact: { left: 5, top: 4, right: 42 },
  label: { overflow: 'hidden', color: cameraControl.ink, backgroundColor: colorsById.mocha.panel + 'CC',
    fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'], paddingHorizontal: 6, paddingVertical: 3,
    borderRadius: 10, includeFontPadding: false },
  small: { fontSize: 11, paddingHorizontal: 5 },
});
