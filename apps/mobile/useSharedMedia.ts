import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ChatsProps } from './model';
import { demoSharedMedia, emptySharedCounts, type SharedCounts, type SharedItem, type SharedKind, type SharedPage } from './sharedMedia';

const empty = emptySharedCounts();
const noItems: SharedItem[] = [];
const pageSize = 40;

type Selection = SharedPage & {
  peer: string;
  kind?: SharedKind;
  counts: SharedCounts;
};

export function useSharedMedia(peer: string, { history, messages }: Pick<ChatsProps, 'history' | 'messages'>, kind?: SharedKind) {
  const demo = useMemo(() => !history && peer ? demoSharedMedia(messages, peer) : undefined, [history, messages, peer]);
  const [selection, setSelection] = useState<Selection>();
  // End-of-list callbacks can fire multiple times before React commits.
  const current = useRef<Selection | undefined>(undefined);
  const publish = useCallback((page: Selection) => {
    current.current = page;
    setSelection(page);
  }, []);

  useEffect(() => {
    if (!history || !peer) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      // The first visit to an upgraded archive builds the index in batches.
      // Yield between batches and never publish partial counts as totals.
      const counts = history.sharedCounts(peer);
      if (!counts) {
        timer = setTimeout(refresh, 0);
        return;
      }
      const previous = current.current;
      const same = previous?.peer === peer && previous.kind === kind;
      // The index preserves count object identity across unrelated snapshots.
      if (same && previous.counts === counts) return;

      const page: Selection = { peer, kind, counts, items: [] };
      if (kind && counts[kind]) {
        // Keep the reader's depth when an edit, deletion or new item changes
        // this conversation. Cursors belong to the old snapshot, so replace it.
        const depth = same ? previous.items.length : 0;
        do {
          const batch = history.sharedPage(peer, kind, page.next, pageSize);
          page.items.push(...batch.items);
          page.next = batch.next;
        } while (page.next && page.items.length < depth);
      }
      publish(page);
    };
    refresh();
    return () => clearTimeout(timer);
  }, [history, peer, kind, publish]);

  const loadMore = useCallback(() => {
    if (!history || !kind || !selection?.next || selection !== current.current ||
        selection.peer !== peer || selection.kind !== kind) return;
    const page = history.sharedPage(peer, kind, selection.next, pageSize);
    publish({ peer, kind, counts: selection.counts, items: selection.items.concat(page.items), next: page.next });
  }, [history, kind, peer, publish, selection]);

  const active = history && selection?.peer === peer ? selection : undefined;
  const page = active?.kind === kind ? active : undefined;
  return {
    counts: demo?.counts ?? active?.counts ?? empty,
    items: (kind && demo ? demo.items.get(kind) : page?.items) ?? noItems,
    more: !!page?.next,
    loadMore,
    loading: !!peer && !!history && !page,
  };
}
