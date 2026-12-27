import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react';

import { createMessageSelection } from './messageSelection';
import type { ChatsProps, Person } from './model';

export function useMessageSelection(chat: ChatsProps | undefined, peer: Person) {
  const local = chat?.account.id;
  const selection = useMemo(() => createMessageSelection(local, peer.id), [local, peer.id]);
  useLayoutEffect(() => {
    selection.update(chat, peer);
  }, [selection, chat, peer]);
  useLayoutEffect(() => () => selection.detach(), [selection]);
  return useSyncExternalStore(selection.subscribe, selection.getSnapshot);
}

export type MessageSelection = ReturnType<typeof useMessageSelection>;
