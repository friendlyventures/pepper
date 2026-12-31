import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import type { ChatsProps } from '../model';
import type { PreparedPreview } from './composerPreview';

const inactive = () => () => {};

// AppKit, UIKit, Android and Chromium can deliver the platform-confirmed paste
// immediately before or after the corresponding controlled field change.
export function useComposerPreview({ composerPreviews: store, conservePrefetch }: Pick<ChatsProps, 'composerPreviews' | 'conservePrefetch'>,
  peer: string, text: string, enabled: boolean) {
  const pending = useRef<{ store: typeof store; peer: string; value: string } | undefined>(undefined);
  const [sequence, signalPaste] = useState(0);
  const paste = useCallback((value: string) => {
    if (conservePrefetch || !store || !enabled || !value || value.length > 4000) return;
    pending.current = { store, peer, value };
    signalPaste(n => n + 1);
  }, [store, peer, enabled, conservePrefetch]);
  const entry = useSyncExternalStore(store?.subscribe ?? inactive, () => store?.get(peer));
  const current = enabled && entry && store?.current(peer, text);
  useEffect(() => {
    // Typing just before a pasted URL can temporarily join it to a word.
    // Keep the authorized result while its original token remains. Only a
    // matching current() can display or send it, even after a dismissal.
    if (entry && enabled && !current && !text.includes(entry.token)) store?.clear(peer);
  }, [entry, current, enabled, peer, store, text]);
  useEffect(() => {
    const intent = pending.current;
    if (!intent) return;
    if (!enabled || conservePrefetch || !store || store !== intent.store || peer !== intent.peer || store.match(peer, text, intent.value)) {
      pending.current = undefined;
    }
  }, [sequence, enabled, peer, text, store, conservePrefetch]);
  // Edits cannot extend the lifetime of an unmatched paste.
  useEffect(() => {
    const intent = pending.current;
    if (!intent) return;
    const timer = setTimeout(() => {
      if (pending.current === intent) pending.current = undefined;
    }, 350);
    return () => clearTimeout(timer);
  }, [sequence]);
  return {
    // Keep the same sizing host through dismissal or a failed lookup. A
    // different draft or a send clears the key and drops the frame at once.
    href: current ? current.href : undefined,
    card: current ? current.card : undefined,
    paste,
    dismiss() { store?.dismiss(peer, text); },
    clear() { pending.current = undefined; store?.clear(peer); },
    submission(body: string): PreparedPreview | undefined {
      return store?.current(peer, body);
    },
  };
}
