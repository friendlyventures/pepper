import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { useChat } from './chatContext';
import { galleryKey } from './mediaGallery';
import { matchesMediaUri, mayConvertPhoto, pngPrefix, type Message } from './model';

type Cache = {
  get(key: string): string | undefined;
  put(key: string, uri: string): void;
  remove(key: string, uri: string): void;
};

// The mailbox owns transport retries. A mounted reader gets one extra attempt
// per recovery, even if the interrupted request rejects after we came online.
export function loadPreview(
  read: (active: () => boolean) => Promise<string | null>,
  publish: (source: string | null | undefined, done: boolean) => void,
) {
  let active = true;
  let recovered = false;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (!active || !waiting || !recovered || timer !== undefined) return;
    // Spread a gallery's retries across the mailbox's bounded download queue.
    timer = setTimeout(() => {
      timer = undefined;
      recovered = waiting = false;
      publish(undefined, false);
      void attempt();
    }, 80 + Math.random() * 420);
  }
  async function attempt() {
    let source;
    try {
      source = await read(() => active);
    } catch (error) {
      if (!active) return;
      if (error && typeof error === 'object' && 'retryable' in error && error.retryable === true) {
        waiting = true;
        if (!recovered) publish(null, false);
        schedule();
        return;
      }
      source = null;
    }
    if (active) publish(source, true);
  }
  function pause() {
    recovered = false;
    if (active && timer !== undefined) publish(null, false);
    clearTimeout(timer);
    timer = undefined;
  }
  void attempt();
  return {
    resume() { recovered = true; schedule(); },
    pause,
    cancel() { active = false; pause(); },
  };
}

export function useMediaSource(message: Message, requested: boolean | 'cached', ready?: string, cache?: Cache) {
  const { loadImage, readCachedPhoto, connection } = useChat();
  const cachedOnly = requested === 'cached';
  const enabled = !!requested && !message.notificationPreview;
  const key = galleryKey(message);
  const local = (message.status === 'queued' || message.status === 'failed') && mayConvertPhoto(message);
  const request = useMemo(() => ({ key, enabled, loadImage, ready, cache, local, cachedOnly }),
    [key, enabled, loadImage, ready, cache, local, cachedOnly]);
  type State = {
    request: typeof request;
    thumbnail?: string;
    source: string | null | undefined;
    pending?: { refresh: boolean };
    refresh: boolean;
  };
  const initial = (): State => {
    const source = enabled ? ready ?? cache?.get(key) : undefined;
    return { request, source, thumbnail: message.notificationThumbnail,
      refresh: false, pending: enabled && !source ? { refresh: false } : undefined };
  };
  const [state, setState] = useState(initial);
  if (state.request !== request) {
    // The lightbox can release its initial URI. Keep the decoded frame only
    // for the same session and loader (deletions invalidate the loader).
    const old = state.request;
    const same = enabled && old.key === key && old.loadImage === loadImage && old.cache === cache;
    if (same && old.local && !local && state.source?.startsWith(pngPrefix)) {
      // Keep the draft frame visible while fetching the node's canonical photo.
      setState({ ...state, request, pending: { refresh: false } });
    } else {
      setState(same && !ready && state.source ? { ...state, request } : initial());
    }
  }

  // Receipts and reactions replace the message object without changing its
  // media. Use the latest message, including a pending send's permanent ID.
  const fetch = useEffectEvent(async (active: () => boolean, refresh: boolean) => {
    if (message.notificationPreview) return null;
    const data = cachedOnly ? await readCachedPhoto?.(message, active) : await loadImage?.(message, active, refresh);
    return message.image && data && matchesMediaUri(message.image, data) ? data : null;
  });
  const download = useRef<ReturnType<typeof loadPreview> | undefined>(undefined);
  const canLoad = connection !== 'revoked';
  useEffect(() => {
    if (connection === 'online' && AppState.currentState !== 'background') download.current?.resume();
    else download.current?.pause();
  }, [connection]);
  const pending = state.pending;
  useEffect(() => {
    if (!pending || !canLoad) return;
    const reader = loadPreview(active => fetch(active, pending.refresh), (source, done) => {
      if (source && !(local && source.startsWith(pngPrefix))) cache?.put(key, source);
      setState(current => current.pending === pending
        ? { ...current, source, pending: done ? undefined : pending } : current);
    });
    download.current = reader;
    let foreground = AppState.currentState === 'active';
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active' && !foreground) reader.resume();
      if (next !== 'active') reader.pause();
      foreground = next === 'active';
    });
    return () => {
      download.current = undefined;
      subscription.remove();
      reader.cancel();
    };
  }, [pending, cache, key, canLoad, local]);

  return {
    source: state.source,
    notificationThumbnail: canLoad && requested ? message.notificationThumbnail ?? state.thumbnail : undefined,
    retry: () => setState(current => current === state && enabled
      ? { ...state, source: undefined, pending: { refresh: state.refresh } } : current),
    failed: () => {
      if (!state.source) return;
      cache?.remove(key, state.source);
      // Ignore late or duplicate decoder callbacks. Never replace a queued
      // original or automatically re-download a video for a player error.
      const refresh = !message.image?.kind && message.status !== 'queued' && message.status !== 'failed';
      const pending = refresh && !cachedOnly && !state.refresh ? { refresh } : undefined;
      setState(current => current !== state ? current : {
        ...state, source: pending ? undefined : null, pending, refresh,
      });
    },
  };
}
