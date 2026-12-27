import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { albumGallery, albumRows } from './albums';
import type { messageWindow, WindowRequest } from './mailbox';
import { galleryItems, inConversation } from './mediaGallery';
import type { ChatsProps, Message, MessageRef } from './model';

const pageSize = 50;
const limit = 200;
const tail: WindowRequest = { before: pageSize, after: 0 };

export function useGallery({ history, messages, account }: ChatsProps, peer: string) {
  return useCallback(() => history ? history.gallery(peer) : albumGallery(galleryItems(messages, peer, account.id)),
    [history, messages, peer, account.id]);
}

export function useMediaGallery(chat: ChatsProps, peer: string) {
  const gallery = useGallery(chat, peer);
  return useMemo(() => gallery(), [gallery]);
}

function key({ sender, id }: MessageRef) {
  return sender + ':' + id;
}

function around(peer: string, anchor: NonNullable<WindowRequest['anchor']>) {
  return { peer, request: { anchor, before: pageSize / 2, after: pageSize / 2 } };
}

export function useConversationHistory(chat: ChatsProps, peer: string, initial?: MessageRef, stablePageOnRelease = false) {
  const { history, messages: inbox, account } = chat;
  // A newly mounted search destination should render its own page from
  // frame one. Later jumps reuse the mounted chat and go through jumpTo.
  const [selection, select] = useState<{ peer: string; request: WindowRequest } | undefined>(() => {
    const anchor = initial && history?.locate(peer, initial);
    return anchor ? around(peer, anchor) : undefined;
  });
  if (selection && selection.peer !== peer) select(undefined);
  const request = selection?.peer === peer ? selection.request : tail;
  // Crossing the live edge changes the query for the *next* sync, not
  // the current rows. Carry the committed page only to that exact request.
  // A new mailbox snapshot invalidates it, even if a sync races the scroll.
  const source = useMemo(() => {
    const carried = new WeakMap<WindowRequest, ReturnType<typeof messageWindow>>();
    return {
      carried,
      read: (next: WindowRequest) => carried.get(next) ?? history?.messageWindow(peer, next) ?? {
        messages: inbox.filter(m => inConversation(m, peer, account.id)),
        before: undefined, after: undefined,
        positions: [], quotes: [], siblings: [], hasOlder: false, hasNewer: false,
      },
    };
  }, [history, inbox, peer, account.id]);
  const page = useMemo(() => source.read(request), [source, request]);
  // Enabling reply gestures can remount the photo at confirmation. Retain
  // only the preceding visible previews for that handoff, never in SQLite.
  const previews = useMemo(() => page.hasNewer ? [] : history?.previews?.filter(message =>
    inConversation(message, peer, account.id) && !history.locate(peer, message)) ?? [], [page, history, peer, account.id]);
  const [handoff, remember] = useState<{
    account: string; peer: string; pending: Message[]; confirmed: Message[];
  }>();
  const sameChat = handoff?.account === account.id && handoff.peer === peer && !page.hasNewer;
  if (handoff?.pending !== previews) {
    const confirmed = sameChat ? handoff.pending.filter(m => m.notificationThumbnail) : [];
    if (confirmed.length || previews.some(m => m.notificationThumbnail)) {
      remember({ account: account.id, peer, pending: previews, confirmed });
    } else if (handoff?.pending) remember(undefined);
  }
  const rows = useMemo(() => {
    const messages = page.messages.concat(page.siblings);
    if (sameChat) {
      for (const preview of handoff.confirmed) {
        const index = messages.findIndex(m => m.sender === preview.sender && m.id === preview.id &&
          m.recipient === preview.recipient && m.image && !m.image.kind);
        if (index >= 0) messages[index] = { ...messages[index], notificationThumbnail: preview.notificationThumbnail };
      }
    }
    // Group the live tail only after adding previews. Keep page positions,
    // quoted originals and scroll anchors strictly archive-backed.
    if (!previews.length) return albumRows(messages);
    return albumRows(messages.concat(previews)).sort((a, b) => a.createdAt - b.createdAt);
  }, [page, previews, sameChat, handoff]);
  // Deleting the last row in a frozen window must not strand the reader
  // above newer arrivals with no visible rows to trigger pagination.
  if (request.anchor && !page.messages.length) select(undefined);

  const resolve = useMemo(() => {
    const originals = new Map<string, Message>();
    for (const m of page.quotes) originals.set(key(m), m);
    for (const m of page.siblings) originals.set(key(m), m);
    for (const m of page.messages) originals.set(key(m), m);
    return (ref: MessageRef) => originals.get(key(ref));
  }, [page]);

  // Scroll handlers can fire more than once before the next commit. Always
  // move relative to the rows actually on screen. Never move by SQL offset.
  const current = useRef({ page, request, source });
  useLayoutEffect(() => { current.current = { page, request, source }; }, [page, request, source]);
  const latest = useCallback(() => select(undefined), []);
  const loadOlder = useCallback(() => {
    const { positions, hasOlder } = current.current.page;
    if (!hasOlder) return;
    select({ peer, request: {
      anchor: positions[0], before: pageSize, after: Math.min(positions.length, limit - pageSize),
    } });
  }, [peer]);
  const loadNewer = useCallback(() => {
    const { positions, hasNewer } = current.current.page;
    if (!hasNewer) return;
    select({ peer, request: {
      anchor: positions.at(-1), before: Math.min(positions.length, limit - pageSize) - 1, after: pageSize + 1,
    } });
  }, [peer]);

  const setReadingBack = useCallback((reading: boolean) => {
    const { request, page, source } = current.current;
    const { positions, hasNewer } = page;
    if (!positions.length || hasNewer) return;
    if (reading && !request.anchor) {
      // Freeze just past the last row. When a draft is acknowledged its
      // server timestamp sorts earlier, still inside this upper bound.
      const { stamp, sequence } = positions[positions.length - 1];
      const next = { anchor: { stamp, sequence: sequence + 1 }, before: positions.length, after: 0 };
      source.carried.set(next, page);
      select({ peer, request: next });
    } else if (!reading && request.anchor) {
      // AppKit releases the row anchor in this commit. Prepending older
      // messages at the same time would move the measured unread row.
      // Let loadOlder fill above it instead, even if sync races this render.
      const before = stablePageOnRelease && page.hasOlder ? positions.length : Math.max(pageSize, positions.length);
      const next = { before, after: 0 };
      if (!page.hasOlder || before === positions.length) source.carried.set(next, page);
      select({ peer, request: next });
    }
  }, [peer, stablePageOnRelease]);

  const locate = history?.locate;
  const jumpTo = useCallback((ref: MessageRef) => {
    if (current.current.page.messages.some(m => m.sender === ref.sender && m.id === ref.id)) return true;
    const anchor = locate?.(peer, ref);
    if (!anchor) return false;
    select(around(peer, anchor));
    return true;
  }, [locate, peer]);

  const gallery = useGallery(chat, peer);
  return {
    messages: page.messages, rows, before: page.before, after: page.after, pendingReadIds: history?.pendingReadIds,
    hasOlder: page.hasOlder, hasNewer: page.hasNewer,
    loadOlder, loadNewer, latest, setReadingBack, resolve, jumpTo, gallery,
  };
}
