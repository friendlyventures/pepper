import React, { useEffectEvent, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { DeviceEventEmitter, NativeModules, requireNativeComponent, StyleSheet, View, type ViewProps } from 'react-native';

import { useChat } from '../../../mobile/chatContext';
import { galleryKey, galleryWindow } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';
import { deferredVideo } from '../../../mobile/receivedVideo';
import { receiveClip } from './receivedVideo';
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

type Request = { gallery: string; viewer: string; open?: string; deferred?: boolean; step?: number; closed?: boolean };
type Session = {
  viewer: string;
  key: string;
  pending: Map<string, object | null>; // null once handed to the panel
  items: Message[];
  unsubscribe?: () => void;
  release?: () => void;
};

function close(current: Session | null) {
  current?.unsubscribe?.();
  current?.release?.();
}

// The native panel opens synchronously from the thumbnail. Track its cursor
// here, independent of the rows that FlatList happens to have mounted.
export function usePhotoGallery(peer: string, active: boolean, loadGallery: () => Message[]) {
  const { account, loadImage, loadVideo, transfers, prioritizeMedia } = useChat();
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
      close(current);
      current.release = undefined;
      current.unsubscribe = undefined;
      current.key = galleryKey(target);
      cursor = galleryWindow(items, current.key);
    }
    // Preload inline neighbors only. Drop stale download tokens as soon as
    // the user switches away, even if the old message is still adjacent.
    const window = [cursor.current, cursor.previous, cursor.next].filter((item, i): item is Message =>
      !!item && (i === 0 || !item.image?.size));
    const keys = window.map(galleryKey);
    if (step === 0) {
      current.release?.();
      current.release = undefined;
      pending.delete(current.key);
    }
    for (const key of pending.keys()) if (!keys.includes(key)) pending.delete(key);
    NativeModules.MacWindow.galleryWindow(viewer, keys);
    for (const item of window) {
      const key = galleryKey(item);
      if (pending.has(key)) continue;
      const token = {};
      pending.set(key, token);
      const live = () => session.current === current && pending.get(key) === token;
      void (async () => {
        let uri: string | undefined;
        let motion: string | undefined;
        try {
          if (deferredVideo(item)) {
            const clip = await receiveClip(item, loadVideo, live);
            if (!live()) return clip.release();
            current.release = clip.release;
            uri = clip.uri;
          } else {
            const source = await loadImage?.(item, live);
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
      const download = transferKey('download', window[0]);
      const update = () => {
        const state = downloadState(transfers.get(download));
        if (state) NativeModules.MacWindow.galleryProgress(viewer, key, transferDescription(state), state.fraction ?? -1);
      };
      const release = prioritizeMedia?.(key);
      const unsubscribe = transfers.subscribe(download, update);
      current.unsubscribe = () => { release?.(); unsubscribe(); };
      update();
    }
  });

  useLayoutEffect(() => {
    if (!active) return;
    const sub = DeviceEventEmitter.addListener('PepperPhotoGallery', (event: Request) => {
      if (event.gallery !== gallery) return;
      if (event.open) {
        // A Live Photo opens immediately with the still. Deliver its clip
        // only to the viewer, with the same lifetime as a deferred video.
        close(session.current);
        const items = currentGallery();
        const load = event.deferred || galleryWindow(items, event.open).current?.image?.motionSize;
        session.current = { viewer: event.viewer, key: event.open, pending: new Map(load ? [] : [[event.open, null]]), items };
      }
      if (session.current?.viewer !== event.viewer) return;
      if (event.closed) {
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
  }, [active, gallery, peer, account.id]);

  const currentGallery = useEffectEvent(loadGallery);
  useLayoutEffect(() => {
    if (!session.current) return;
    session.current.items = loadGallery();
    navigate();
  }, [loadGallery]);
  return active ? gallery : '';
}
