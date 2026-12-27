import { useLayoutEffect, useMemo } from 'react';
import { AppState } from 'react-native';
import type { ChatsProps, ComposerDraft } from './model';

// Only explicit edits are dirty. A hydrated draft must never be written back
// on exit, or merely viewing it could overwrite an edit on another device.
export function useDraftWriter(peer: string, save: ChatsProps['saveComposerDraft']) {
  const writer = useMemo(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsaved: ComposerDraft | undefined;
    function flush() {
      clearTimeout(timer);
      if (!unsaved) return;
      save?.(peer, unsaved);
      unsaved = undefined;
    }
    return {
      edit(draft: ComposerDraft) {
        unsaved = draft;
        clearTimeout(timer);
        timer = setTimeout(flush, 350);
      },
      commit(draft: ComposerDraft) {
        unsaved = draft;
        flush();
      },
      pending: () => !!unsaved,
      flush,
    };
  }, [peer, save]);
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') writer.flush();
    });
    return () => {
      subscription.remove();
      writer.flush();
    };
  }, [writer]);
  return writer;
}
