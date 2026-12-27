import { useMemo } from 'react';
import { albumContains, type AlbumRow } from './albums';
import type { MessageRef } from './model';

// Display only. A push can draw a row before the archive has a position
// or a receipt for it. Never use that preview to navigate or mark a read.
export function useArrivalDivider(enabled: boolean, peer: string, rows: readonly AlbumRow[],
  count: number | undefined, firstUnread?: (peer: string) => MessageRef | undefined, arriving?: MessageRef) {
  const candidate = useMemo(() => {
    if (!enabled) return;
    const first = (count ? firstUnread?.(peer) : undefined) ?? arriving;
    if (first) return rows.some(row => albumContains(row, first)) ? first : undefined;
    // Rows are chronological. A confirmed album cover can have a sibling
    // that's still only a notification preview.
    for (const row of rows) {
      if (row.notificationPreview) return row;
      const preview = row.album?.find(photo => photo.notificationPreview);
      if (preview) return preview;
    }
  }, [enabled, peer, rows, count, firstUnread, arriving]);
  const sender = candidate?.sender, id = candidate?.id;
  return useMemo(() => sender && id ? { sender, id } : undefined, [sender, id]);
}
