import React, { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react';
import { NativeModules, requireNativeComponent, StyleSheet, Text, View, type ViewProps } from 'react-native';

import { DownloadProgress } from '../../../mobile/TransferProgress';
import { useChat } from '../../../mobile/chatContext';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { mediaBytesLabel } from '../../../mobile/mediaQuality';
import { Glyph, MacPressable } from './ui';

export const ClipSurface = requireNativeComponent<ViewProps & {
  gallery?: string; photoKey?: string; posterAccount?: string; loading?: boolean; deferred?: boolean;
  uri?: string; playing: boolean; loop: boolean; hdrSize?: number; onDecodeError?: () => void;
  muted?: boolean; onPlaybackEnd?: () => void;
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
  const { account, loadImage } = useChat();
  const fetch = useEffectEvent((live: () => boolean) => loadImage?.(item, live));
  const [uri, setUri] = useState<string | null>();
  const [attempt, setAttempt] = useState(0);
  // Keep the native poster in mounted rows even before FlatList reports
  // visibility. Only visible rows need the MP4 or a player.
  useEffect(() => {
    if (!visible || deferred) {
      setUri(undefined);
      return;
    }
    let live = true;
    void (async () => {
      const value = await fetch(() => live);
      if (live) setUri(value?.startsWith('data:video/mp4;base64,') ? value : null);
    })().catch(() => { if (live) setUri(null); });
    return () => { live = false; };
  }, [visible, deferred, attempt, key, loadImage]);
  const interactive = deferred || uri !== undefined;
  const action = deferred ? `Play video, ${mediaBytesLabel(item.image.size)}` : gif ? 'Open GIF' : 'Open video';
  return <MacPressable testID="message-photo" accessibilityRole="button" accessible={interactive} disabled={!interactive}
    accessibilityLabel={uri === null ? 'Retry loading' : action}
    onPress={() => {
      if (deferred || uri) NativeModules.MacWindow.showPhoto(gallery, key);
      else { setUri(undefined); setAttempt(n => n + 1); }
    }} style={[styles.frame, size]}>
    <ClipSurface style={StyleSheet.absoluteFill} uri={visible && uri ? uri : undefined} deferred={deferred}
      loading={visible && !!uri} posterAccount={account.id} playing={visible && gif && !reduce} loop={gif}
      gallery={gallery} photoKey={key} hdrSize={item.image?.hdrSize} onDecodeError={() => setUri(null)} />
    {visible && !interactive && <DownloadProgress message={item} width={tile ? undefined : size.width} />}
    {visible && interactive && (!gif || !uri) && <View style={[styles.action, sidePlay && styles.side]}>
      <Glyph name={deferred || uri ? 'play.fill' : 'arrow.clockwise'} color="white" size={16} />
    </View>}
    {deferred && !tile && !sidePlay && size.height >= 96 && size.width >= 100 &&
      <Text style={styles.bytes}>{mediaBytesLabel(item.image.size)}</Text>}
  </MacPressable>;
}

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'black', cursor: 'pointer' },
  side: { alignSelf: 'flex-end', marginRight: 8 },
  bytes: { fontSize: 12, color: 'white', marginTop: 6 },
  action: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#00000080',
    alignItems: 'center', justifyContent: 'center' },
});
