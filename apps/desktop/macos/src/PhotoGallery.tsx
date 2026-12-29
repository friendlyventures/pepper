import React, { useEffectEvent, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { DeviceEventEmitter, NativeModules, requireNativeComponent, StyleSheet, View, type ViewProps } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { canShowInChat, galleryKey, galleryWindow, inConversation } from '../../../mobile/mediaGallery';
import { photoQuote, photoReplyTarget } from '../../shared/photoReply';
import type { Message } from '../../../mobile/model';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { receiveClip } from './receivedVideo';
import { galleryPages } from '../../shared/galleryPages';
import { livePhotoURIs, stillPhotoURI } from '../../shared/livePhoto';
import { Glyph } from './ui';
import { transferKey } from '../../../mobile/transfers';
import { downloadState, transferDescription } from '../../../mobile/useUpload';

type Surface = { gallery: string; photoKey: string; uri: string; onDecodeError: () => void };
const PhotoSurface = requireNativeComponent<ViewProps & Pick<Surface, 'gallery' | 'onDecodeError'> & {
  source: { key: string; uri: string; thumbnail?: string };
}>('PepperPhotoSurface');

export function LivePhotoBadge() {
  return <View pointerEvents="none" accessible={false} style={badge.symbol}>
    <Glyph name="livephoto" color="white" size={20} />
  </View>;
}

const badge = StyleSheet.create({
  symbol: { position: 'absolute', left: 11, top: 11, shadowColor: 'black', shadowOpacity: 0.5,
    shadowRadius: 1, shadowOffset: { width: 0, height: 0 } },
});

export function renderPhoto(gallery: string, key: string, uri: string, onError: () => void, motionSize?: number, thumbnail?: string) {
  return <Preview gallery={gallery} photoKey={key} uri={uri} onDecodeError={onError} motionSize={motionSize} thumbnail={thumbnail} />;
}

function Preview({ uri, motionSize, photoKey, thumbnail, ...props }: Surface & { motionSize?: number; thumbnail?: string }) {
  const still = useMemo(() => {
    try { return stillPhotoURI(uri, motionSize); } catch { return ''; }
  }, [uri, motionSize]);
  const failed = useEffectEvent(props.onDecodeError);
  useLayoutEffect(() => { if (!still) failed(); }, [still, uri]);
  return <>
    <PhotoSurface {...props} source={{ key: photoKey, uri: still, ...(thumbnail && { thumbnail }) }} style={StyleSheet.absoluteFill} />
    {!!motionSize && !!still && <LivePhotoBadge />}
  </>;
}

type Request = { gallery: string; viewer: string; open?: string; deferred?: boolean; step?: number; closed?: boolean; reply?: string; showInChat?: string };
type Reader = { phase: 'cache' | 'downloading' | 'missed'; cachedOnly: boolean };
type Session = {
  viewer: string;
  key: string;
  pending: Map<string, Reader | null>; // null once handed to the panel
  items: Message[];
  unsubscribe?: () => void;
  priority?: { release: () => void; key: string; owner: NonNullable<ReturnType<typeof useChat>['prioritizeMedia']> };
  clips: Map<string, () => void>;
};

function close(current: Session | null) {
  current?.priority?.release();
  current?.unsubscribe?.();
  current?.clips.forEach(release => release());
}

// The native panel opens synchronously from the thumbnail. Track its cursor
// here, independent of the rows that FlatList happens to have mounted.
export function usePhotoGallery(peer: string, active: boolean, loadGallery: () => Message[],
  onShowInChat: (item: Message) => void, onReply?: (item: Message) => void) {
  const { account, loadImage, readCachedPhoto, loadVideo, transfers, prioritizeMedia, connection, nodePath } = useChat();
  const revoked = connection === 'revoked';
  const path = connection === 'online' ? nodePath : undefined;
  const gallery = useId();
  const session = useRef<Session | null>(null);

  const navigate = useEffectEvent((step?: number) => {
    const current = session.current;
    if (!current) return;
    const { viewer, pending, items } = current;
    let cursor = galleryWindow(items, current.key);
    if (!cursor.current) {
      close(current);
      session.current = null;
      NativeModules.MacWindow.dismissPhoto(gallery);
      return;
    }
    if (step) {
      const target = step < 0 ? cursor.previous : cursor.next;
      if (!target) return;
      current.unsubscribe?.();
      current.unsubscribe = undefined;
      current.key = galleryKey(target);
      cursor = galleryWindow(items, current.key);
    }
    // Keep the selection prioritized even when its bytes are already native.
    // The mailbox owns speculative work until navigation, route change or close.
    if (current.priority?.key !== current.key || current.priority.owner !== prioritizeMedia) {
      current.priority?.release();
      current.priority = prioritizeMedia && {
        key: current.key, owner: prioritizeMedia, release: prioritizeMedia(current.key, items),
      };
    }
    // The panel owns decoded bytes once handed off. Keep completed clips
    // adjacent, cancel partial transfers, and drop tokens on retry or eviction.
    const pages = galleryPages(cursor, path).filter(({ item, mode }) =>
      mode !== 'retain' || current.clips.has(galleryKey(item)));
    const keys = pages.map(({ item }) => galleryKey(item));
    for (const key of pending.keys()) {
      const mode = pages.find(page => galleryKey(page.item) === key)?.mode;
      const reader = pending.get(key);
      // A direct route can appear during or after a cache-only miss. Promote
      // the live lookup and retry only actual misses, never a failed prefetch.
      const cancel = (mode === 'cached' && reader?.phase === 'downloading') ||
        (reader?.phase === 'missed' && (mode === 'selected' || (mode === 'preload' && reader.cachedOnly)));
      if (reader && reader.phase === 'cache') reader.cachedOnly = mode === 'cached';
      if (mode && !cancel && !(step === 0 && key === current.key)) continue;
      current.clips.get(key)?.();
      current.clips.delete(key);
      pending.delete(key);
    }
    const canReply = !!onReply && !!photoQuote(cursor.current);
    if (NativeModules.MacWindow.galleryWindowWithActions) {
      NativeModules.MacWindow.galleryWindowWithActions(viewer, keys, canReply, canShowInChat(cursor.current));
    } else if (NativeModules.MacWindow.galleryWindowWithReply) {
      NativeModules.MacWindow.galleryWindowWithReply(viewer, keys, canReply);
    } else NativeModules.MacWindow.galleryWindow(viewer, keys);
    for (const { item, mode } of pages) {
      const key = galleryKey(item);
      if (pending.has(key)) continue;
      const token: Reader = { phase: 'cache', cachedOnly: mode === 'cached' };
      pending.set(key, token);
      const live = () => session.current === current && pending.get(key) === token;
      void (async () => {
        let uri: string | undefined;
        let motion: string | undefined;
        try {
          if (deferredVideo(item)) {
            const clip = await receiveClip(item, loadVideo, live);
            if (!live()) return clip.release();
            current.clips.set(key, clip.release);
            uri = clip.uri;
          } else {
            // A cache lookup can become the selected page in flight. Promote
            // that same request on a miss instead of launching a second reader.
            const cached = mode === 'cached' ? await readCachedPhoto?.(item, live).catch(() => undefined) : undefined;
            if (!live()) return;
            if (!cached && token.cachedOnly) {
              // Don't re-read absent files for every unrelated mailbox update.
              token.phase = 'missed';
              return;
            }
            if (!cached) token.phase = 'downloading';
            const source = cached ?? await loadImage?.(item, live);
            if (!live()) return;
            if (source && item.image?.motionSize) {
              const photo = livePhotoURIs(source, item.image.motionSize);
              uri = photo.still;
              motion = photo.motion;
            } else {
              uri = source && !item.image?.kind ? stillPhotoURI(source) : source;
            }
          }
        } catch { /* keep navigation available */ }
        if (!live()) return;
        if (!uri && current.key !== key) {
          token.phase = 'missed';
          return;
        }
        pending.set(key, null);
        if (current.key === key) {
          current.unsubscribe?.();
          current.unsubscribe = undefined;
        }
        if (uri && motion && NativeModules.MacWindow.galleryMotion) {
          NativeModules.MacWindow.galleryMotion(viewer, key, uri, motion);
          return;
        }
        NativeModules.MacWindow.galleryImage(viewer, key, uri ?? '', item.image?.kind ?? 'photo',
          item.image?.width ?? 0, item.image?.height ?? 0, item.image?.hdrSize ?? 0);
      })();
    }
    // A neighbor can already be mid-download when the user swipes to it.
    // Share its live counter and leave all offscreen prefetches silent.
    const key = current.key;
    if (transfers && pending.get(key) && !current.unsubscribe) {
      const download = transferKey('download', pages[0].item);
      const update = () => {
        const state = downloadState(transfers.get(download));
        if (state) NativeModules.MacWindow.galleryProgress(viewer, key, transferDescription(state), state.fraction ?? -1);
      };
      current.unsubscribe = transfers.subscribe(download, update);
      update();
    }
  });

  const showInChat = useEffectEvent((key: string) => {
    if (!active || session.current?.key !== key) return;
    const { current } = galleryWindow(session.current.items, key);
    if (current) onShowInChat(current);
  });
  const reply = useEffectEvent((key: string) => {
    if (!active || !onReply || session.current?.key !== key) return;
    const item = photoReplyTarget(loadGallery(), key);
    if (item && inConversation(item, peer, account.id)) onReply(item);
  });
  useLayoutEffect(() => {
    if (!active || revoked) return;
    const sub = DeviceEventEmitter.addListener('PepperPhotoGallery', (event: Request) => {
      if (event.gallery !== gallery) return;
      if (event.open) {
        // A Live Photo opens immediately with the still. Deliver its clip
        // only to the viewer, with the same lifetime as a deferred video.
        close(session.current);
        const items = currentGallery();
        const load = event.deferred || galleryWindow(items, event.open).current?.image?.motionSize;
        session.current = { clips: new Map(), viewer: event.viewer, key: event.open, pending: new Map(load ? [] : [[event.open, null]]), items };
      }
      if (session.current?.viewer !== event.viewer) return;
      if (event.showInChat) {
        showInChat(event.showInChat);
      } else if (event.reply) {
        reply(event.reply);
      } else if (event.closed) {
        close(session.current);
        session.current = null;
      } else navigate(event.step);
    });
    return () => {
      sub.remove();
      close(session.current);
      session.current = null;
      NativeModules.MacWindow.dismissPhoto(gallery);
    };
  }, [active, gallery, peer, account.id, revoked]);

  const currentGallery = useEffectEvent(loadGallery);
  useLayoutEffect(() => {
    if (!session.current) return;
    session.current.items = loadGallery();
    navigate();
  }, [loadGallery, !!onReply, path, prioritizeMedia]);
  return active && !revoked ? gallery : '';
}
