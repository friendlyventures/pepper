import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import type { ChatsProps } from '../model';
import type { PreparedPreview } from './composerPreview';

const inactive = () => () => {};

// AppKit, UIKit, Android and Chromium can deliver the platform-confirmed paste
// immediately before or after the corresponding controlled field change.
export function useComposerPreview({ composerPreviews: store, conservePrefetch }: Pick<ChatsProps, 'composerPreviews' | 'conservePrefetch'>,
  peer: string, text: string, enabled: boolean) {
  const [intent, setIntent] = useState<{ store: typeof store; peer: string; value: string }>();
  const paste = useCallback((value: string) => {
    if (!conservePrefetch && store && enabled && value && value.length <= 4000) setIntent({ store, peer, value });
  }, [store, peer, enabled, conservePrefetch]);
  const entry = useSyncExternalStore(store?.subscribe ?? inactive, () => store?.get(peer));
  const current = enabled && entry && store?.current(peer, text);
  useEffect(() => {
    if (entry && enabled && !current) store?.clear(peer);
  }, [entry, current, enabled, peer, store]);
  useEffect(() => {
    if (!intent) return;
    if (!enabled || conservePrefetch || !store || store !== intent.store || peer !== intent.peer || store.match(peer, text, intent.value)) {
      setIntent(undefined);
    }
  }, [intent, enabled, peer, text, store, conservePrefetch]);
  // Edits cannot extend the lifetime of an unmatched paste.
  useEffect(() => {
    if (!intent) return;
    const timer = setTimeout(() => setIntent(last => last === intent ? undefined : last), 350);
    return () => clearTimeout(timer);
  }, [intent]);
  return {
    card: current ? current.card : undefined,
    paste,
    dismiss() { store?.dismiss(peer, text); },
    clear() { setIntent(undefined); store?.clear(peer); },
    submission(body: string): PreparedPreview | undefined {
      return store?.current(peer, body);
    },
  };
}
