import React, { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react';
import { NativeModules, Pressable, requireNativeComponent, StyleSheet, Text, View, type ViewProps } from 'react-native';

import { DownloadProgress } from '../../../mobile/TransferProgress';
import { useChat } from '../../../mobile/chatContext';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { useVideoDuration } from '../../../mobile/useVideoDuration';
import { cachedClip } from './receivedVideo';
import { Glyph } from './ui';

export const ClipSurface = requireNativeComponent<ViewProps & {
  gallery?: string; photoKey?: string; posterAccount?: string; loading?: boolean; deferred?: boolean;
  uri?: string; playing: boolean; loop: boolean; hdrSize?: number; onDecodeError?: () => void;
  muted?: boolean; onPlaybackEnd?: () => void;
  onReplayDuration?: (event: { nativeEvent: { seconds: number; key: string } }) => void;
}>('PepperClipSurface');

export function useClipSession(account: string) {
  const { loadImage } = useChat();
  // Media deletion invalidates the shared loader, including off-screen clips.
  useLayoutEffect(() => () => { NativeModules.MacWindow.clearClipPosters(account); }, [account, loadImage]);
}

type MessageClipProps = {
  item: Message; size: { width: number; height: number }; visible: boolean; reduce: boolean; gallery: string;
  sidePlay: boolean; tile?: boolean;
};

// Each mounted transcript cell owns its visibility. Profile tiles already
// supply their own viewport flag and have no wrapping cell.
export const MediaInView = React.createContext(true);

export function MessageClip(props: MessageClipProps) {
  const { account } = useChat();
  const inView = React.useContext(MediaInView);
  // A recycled cell must never hand another message's bytes to the cache.
  return <TranscriptClip key={account.id + ':' + galleryKey(props.item)} {...props} visible={inView && props.visible} />;
}

function TranscriptClip({ item, size, sidePlay, visible, reduce, gallery, tile }: MessageClipProps) {
  const gif = item.image?.kind === 'gif';
  const deferred = deferredVideo(item);
  const key = galleryKey(item);
  const { account, loadImage, loadVideo, loadVideoPreview, videoDurations } = useChat();
  const [uri, setUri] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  const fetch = useEffectEvent(async (live: () => boolean): Promise<{ uri?: string; release?: () => void }> => {
    if (!deferredVideo(item)) return { uri: await loadImage?.(item, live) };
    const cached = await cachedClip(item, loadVideo, live);
    if (cached) return cached;
    return { uri: live() ? await loadVideoPreview?.(item, live) : undefined };
  });
  // Keep the native poster in mounted rows even before FlatList reports
  // visibility. Only visible rows need the MP4 or a player.
  useEffect(() => {
    if (!visible) {
      setUri(undefined);
      return;
    }
    let live = true;
    let release: (() => void) | undefined;
    void fetch(() => live).then(result => {
      if (!live) return result.release?.();
      release = result.release;
      setUri(release || result.uri?.startsWith('data:video/mp4;base64,') ? result.uri : null);
    }).catch(() => { if (live) setUri(null); });
    return () => { live = false; release?.(); };
  }, [visible, deferred, attempt, key, loadImage, loadVideo, loadVideoPreview]);
  const interactive = deferred || uri !== undefined;
  const duration = useVideoDuration(item);
  const action = gif ? 'Open GIF' : deferred ? 'Play video' : 'Open video';
  const label = duration ? action + ', ' + duration : action;
  return <Pressable testID="message-photo" accessibilityRole="button" accessible={interactive} disabled={!interactive}
    accessibilityLabel={!deferred && uri === null ? 'Retry loading' : label}
    onPress={() => {
      if (deferred || uri) NativeModules.MacWindow.showPhoto(gallery, key);
      else { setUri(undefined); setAttempt(n => n + 1); }
    }} style={[styles.frame, size]}>
    <ClipSurface style={StyleSheet.absoluteFill} uri={visible && uri ? uri : undefined} deferred={deferred}
      loading={visible && !!uri} posterAccount={account.id} playing={visible && gif && !reduce} loop={gif}
      onReplayDuration={deferred && !duration ? ({ nativeEvent }) => {
        if (nativeEvent.key === key) videoDurations?.set(item, nativeEvent.seconds);
      } : undefined}
      gallery={gallery} photoKey={key} hdrSize={item.image?.hdrSize} onDecodeError={() => setUri(null)} />
    {visible && !interactive && <DownloadProgress message={item} width={tile ? undefined : size.width} />}
    {visible && interactive && (!gif || !uri) && <View style={[styles.action, sidePlay && styles.side]}>
      <Glyph name={deferred || uri ? 'play.fill' : 'arrow.clockwise'} color="white" size={16} />
    </View>}
    {duration && size.width >= 76 && (size.height >= 88 || sidePlay && size.width >= 128) &&
      <View style={styles.badge} pointerEvents="none">
        <Text numberOfLines={1} style={styles.duration}>{duration}</Text>
      </View>}
  </Pressable>;
}

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'black', cursor: 'pointer' },
  side: { alignSelf: 'flex-end', marginRight: 8 },
  badge: { position: 'absolute', top: 6, left: 6, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: '#000000CC' },
  duration: { fontSize: 11, lineHeight: 14, fontWeight: '600', fontVariant: ['tabular-nums'], color: 'white' },
  action: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#00000080',
    alignItems: 'center', justifyContent: 'center' },
});
