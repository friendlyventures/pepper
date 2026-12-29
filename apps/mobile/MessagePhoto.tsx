import React, { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import {
  Image, Pressable as NativePressable, StyleSheet, Text, type View, type PressableProps,
} from 'react-native';

import { DownloadProgress } from './TransferProgress';
import { galleryKey } from './mediaGallery';
import { colorsById, useAppearance } from './appearance';
import { mediaLabel, type Message } from './model';
import { deferredVideo } from './receivedVideo';
import { useMediaSource } from './useMediaSource';
import { photoJoinRadius, photoSize } from './photoGeometry';

export { photoJoinRadius, photoSize };

type Button = React.ComponentType<PressableProps>;

// Media controls stay individually focusable inside a transcript bubble.
export const MediaCopyActions = createContext<Pick<PressableProps,
  'accessibilityActions' | 'onAccessibilityAction' | 'accessibilityValue'>>({});

export function messageSummary(message: Message) {
  return message.body || mediaLabel(message.image, message.attachment);
}

export type MediaCorners = { top: number; left: number; right: number };
export type PhotoJoins = { joinTop?: boolean; joinBottom?: boolean };
// Only the transcript's media overlay travels with its thumbnail. Captions,
// quotes and profile tiles keep their own presentation.
export const MediaReactionOverlay = createContext<React.ReactNode>(null);
export type MediaAnchor = {
  thumbnail: React.RefObject<React.ComponentRef<typeof View> | null>;
  corners?: MediaCorners;
  reactions?: React.ReactNode;
};
export const photoQuoteCorners = { top: 7, left: 7, right: 7 };
export type PhotoReplyTarget = {
  peer: string;
  quotedKey?: string;
  thumbnail: MediaAnchor['thumbnail'];
  reply: (item: Message) => void;
};
export type PhotoRequest = MediaAnchor & {
  message: Message; uri?: string; startTime?: number;
  fromQuote?: boolean;
  // A profile grid and the transcript underneath can contain the same post.
  anchors?: ReadonlyMap<string, MediaAnchor>;
};
// Small hot set above the mailbox byte cache. Scope it to the signed-in
// session and keep native thumbnail references out of persistent storage.
export class PreviewCache<T> {
  private values = new Map<string, T>();
  constructor(private limit: number) {}
  get(key: string) { return this.values.get(key); }
  remove(key: string, value: T) {
    if (this.values.get(key) === value) this.values.delete(key);
  }
  put(key: string, value: T) {
    this.values.delete(key);
    this.values.set(key, value);
    if (this.values.size > this.limit) this.values.delete(this.values.keys().next().value!);
  }
}

export const PhotoPresentation = createContext<{
  photos: PreviewCache<string>;
  registerReply: (target: PhotoReplyTarget) => () => void;
  present: (photo: PhotoRequest) => void;
  register: (key: string, anchor: MediaAnchor) => () => void;
  origin?: MediaAnchor['thumbnail'];
  active?: string;
  viewing: boolean;
} | null>(null);

export function useMediaAnchor(message: Message, corners?: MediaCorners) {
  const viewer = useContext(PhotoPresentation);
  const reactions = useContext(MediaReactionOverlay);
  const thumbnail = useRef<React.ComponentRef<typeof View>>(null);
  const key = galleryKey(message);
  const register = message.notificationPreview ? undefined : viewer?.register;
  const { top = 0, left = 0, right = 0 } = corners ?? {};
  const anchor = useMemo(() => ({ thumbnail, corners: { top, left, right }, reactions }), [top, left, right, reactions]);
  useLayoutEffect(() => register?.(key, anchor), [register, key, anchor]);
  return { viewer, thumbnail, hidden: viewer?.active === key };
}

export function usePhotoSource(message: Message, ready?: string, enabled: boolean | 'cached' = true) {
  const cache = useContext(PhotoPresentation)?.photos;
  // Extended photos can be 8 MiB before base64. Let the byte-budgeted
  // mailbox cache own them instead of pinning another dozen in the viewer.
  return useMediaSource(message, deferredVideo(message) ? false : enabled, ready, message.image?.size ? undefined : cache);
}

// A notification thumbnail is only a transfer background. Never copy or save it.
export function PhotoLoading({ message, width, preview, pending }: {
  message: Message; width: number; preview?: string; pending?: boolean;
}) {
  return <>
    {!!preview && <Image accessible={false} source={{ uri: 'data:image/jpeg;base64,' + preview }}
      resizeMode="cover" style={StyleSheet.absoluteFill} />}
    <DownloadProgress message={message} width={width} immediate={!!(pending || message.notificationPreview || preview)} />
  </>;
}

export function MessagePhoto({ message, corners, joinTop, joinBottom, width, fillWidth, onOpen, renderImage, pressable: Pressable = NativePressable }: PhotoJoins & {
  message: Message; corners?: MediaCorners; width: number; fillWidth?: boolean; onOpen?: (uri: string) => void; pressable?: Button;
  renderImage: (uri: string, onError: () => void, thumbnail: MediaAnchor['thumbnail'], preview?: string) => React.ReactNode;
}) {
  const { source, retry, failed, notificationThumbnail } = usePhotoSource(message);
  const copyActions = useContext(MediaCopyActions);
  const c = colorsById[useAppearance().active];
  const { viewer, thumbnail, hidden } = useMediaAnchor(message, corners);
  const { image } = message;
  if (!image) return null;
  const size = photoSize(image, width, fillWidth);
  const loading = source === undefined;
  const label = loading ? 'Loading photo' : source ? image.motionSize ? 'Open Live Photo' : 'Open photo' : 'Retry loading photo';
  const activate = () => {
    if (!source) retry();
    else if (onOpen) onOpen(source);
    else viewer?.present({ uri: source, message, thumbnail, corners });
  };
  return (
    <Pressable testID="message-photo" accessible={!loading} accessibilityRole="button" accessibilityLabel={label} disabled={loading} {...copyActions}
      onPress={activate} onAccessibilityTap={loading ? undefined : activate}
      style={({ pressed }) => [s.photo, size, joinTop && s.topJoin, joinBottom && s.bottomJoin,
        { backgroundColor: source ? 'transparent' : c.panel, opacity: hidden ? 0 : !source && pressed ? 0.8 : 1 }]}>
      {source ? renderImage(source, failed, thumbnail, notificationThumbnail)
        : loading ? <PhotoLoading message={message} width={size.width} preview={notificationThumbnail} />
        : <Text style={{ color: c.primary, fontWeight: '600' }}>Retry</Text>}
    </Pressable>
  );
}

const s = StyleSheet.create({
  photo: { alignItems: 'center', justifyContent: 'center', cursor: 'pointer' },
  topJoin: { overflow: 'hidden', borderTopLeftRadius: photoJoinRadius, borderTopRightRadius: photoJoinRadius },
  bottomJoin: { overflow: 'hidden', borderBottomLeftRadius: photoJoinRadius, borderBottomRightRadius: photoJoinRadius },
});
