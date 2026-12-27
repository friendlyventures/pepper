import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type ChatImage, maxVideoBytes } from './model';

const base = 'https://media.peppermessenger.com/gifs';
export const gifHoldMs = 350;
export const gifFadeMs = 120;
export type GifItem = {
  id: string; width: number; height: number; description: string; preview: string;
};
type Page = { items: GifItem[]; next: number | null };
const empty: Page = { items: [], next: null };

// Process-local, shared between chats. Keep only catalog metadata. Native
// image loaders and the HTTP cache handle public, ID-only media URLs.
const pages = new Map<string, { page: Page; expires: number }>();
const maxPages = 32;
const lifetime = 10 * 60_000;
let session = 0;

export function clearGifCache() {
  pages.clear();
  session++;
}

function cachedPage(query: string, pos: number) {
  const key = pos + ':' + query;
  const entry = pages.get(key);
  if (!entry) return;
  pages.delete(key);
  if (entry.expires <= Date.now()) return;
  pages.set(key, entry); // Refresh recency, never extend freshness.
  return entry.page;
}

// Only an explicit command followed by a space can send text to search.
export function gifQuery(text: string): string | null {
  return /^@gif /i.test(text) ? text.slice(5).trim() : null;
}

// Justify rows at their natural aspect ratio, cropping extreme panoramas and
// portraits. Leave a short final row at its normal height.
export function gifRows(items: GifItem[], width: number, targetHeight: number, gap = 2) {
  const rows: { item: GifItem; width: number; height: number }[][] = [];
  if (width <= 0 || targetHeight <= 0) return rows;
  let start = 0;
  let sum = 0;
  const aspect = (item: GifItem) => Math.max(0.55, Math.min(2, item.width / item.height));
  for (let i = 0; i < items.length; i++) {
    sum += aspect(items[i]);
    const available = width - (i - start) * gap;
    if (i + 1 < items.length && (sum + aspect(items[i + 1]) / 2) * targetHeight < available) continue;
    const scale = Math.min(available / sum, targetHeight * 1.35);
    const height = Math.max(1, Math.round(scale));
    let used = 0;
    rows.push(items.slice(start, i + 1).map(item => {
      const left = Math.round(used);
      used += scale * aspect(item);
      return { item, width: Math.round(used) - left, height };
    }));
    start = i + 1;
    sum = 0;
  }
  return rows;
}

let resumeAt = 0;
const waitMessage = 'Too many requests. Try again shortly.';
async function request(url: string, signal: AbortSignal, search = false) {
  if (Date.now() < resumeAt) throw Error(waitMessage);
  // The React Native fetch polyfill implements cache:'no-store' by adding
  // an extra query parameter, which the catalog correctly rejects.
  const privacy = !search ? {} : navigator.product === 'ReactNative'
    ? { headers: { 'Cache-Control': 'no-store' } } : { cache: 'no-store' as const };
  const response = await fetch(url, { signal, credentials: 'omit', ...privacy });
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after')) || 15;
    resumeAt = Date.now() + Math.min(3600, Math.max(seconds, 1)) * 1000;
    throw Error(waitMessage);
  }
  if (!response.ok) throw Error('GIFs are unavailable. Try again.');
  return response;
}

export async function gifPage(query: string, pos: number, signal: AbortSignal): Promise<Page> {
  if (signal.aborted) throw Error('GIF search cancelled.');
  if (query.length > 128) throw Error('Try a shorter GIF search.');
  const hit = cachedPage(query, pos);
  if (hit) return hit;
  const started = session;
  const response = await request(base + '?q=' + encodeURIComponent(query) + '&pos=' + pos, signal, true);
  const { results, next } = await response.json();
  if (signal.aborted || session !== started) throw Error('GIF search cancelled.');
  if (!Array.isArray(results) || results.length > 20) throw Error('Couldn’t load GIFs.');
  const items = results.flatMap(result => {
    if (!result) return [];
    const { id, width, height, description } = result;
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id) ||
        ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 1920)) return [];
    return [{ id, width, height, description: typeof description === 'string' ? description.slice(0, 200) : '',
      preview: base + '/' + id + '/preview' }];
  });
  if (results.length && !items.length) throw Error('Couldn’t load GIFs.');
  const page = { items, next: Number.isInteger(next) && next > pos && next <= 1_000_000 ? next : null };
  pages.set(pos + ':' + query, { page, expires: Date.now() + lifetime });
  if (pages.size > maxPages) pages.delete(pages.keys().next().value!);
  return page;
}

async function download(item: GifItem, signal: AbortSignal): Promise<ChatImage> {
  const response = await request(base + '/' + item.id + '/video', signal);
  const file = await response.blob();
  if (!file.size || file.size > maxVideoBytes || !file.type.startsWith('video/mp4')) {
    throw Error('This GIF is unavailable. Try another.');
  }
  // Use the native base64 path rather than copying MB of bytes in a JS loop.
  const jpeg = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(Error('Couldn’t load this GIF.'));
    reader.readAsDataURL(file);
  });
  return { kind: 'gif', width: item.width, height: item.height, jpeg };
}

type Results = Page & { peer?: string; query: string | null; loading: boolean; error: string | null };
const initial: Results = { ...empty, query: null, loading: false, error: null };

function mergePage(prev: Results, query: string, pos: number, page: Page, peer?: string): Results {
  const items = new Map((pos ? prev.items : []).map(item => [item.id, item]));
  for (const item of page.items) items.set(item.id, item);
  return { peer, query, items: [...items.values()], next: items.size < 120 ? page.next : null,
    loading: false, error: null };
}

export function useInlineGif(text: string, enabled: boolean, peer?: string, foreground = true) {
  const [sending, setSending] = useState(false);
  const query = enabled && (foreground || sending) ? gifQuery(text) : null;
  const [state, setResult] = useState(initial);
  const result = state.peer === peer && query !== null ? state : initial;
  if (state !== result) setResult(initial);
  if (query !== null && query.length > 128 && result.query !== query) {
    setResult({ ...initial, peer, query, error: 'Try a shorter GIF search.' });
  }
  const stale = result.query !== query;
  // Press and pagination events can be queued on a previous render. Invalidate
  // those callbacks even if the user later types the same query again.
  const live = useRef<Results | null>(null);
  useLayoutEffect(() => {
    live.current = stale || query === null ? null : result;
    return () => { live.current = null; };
  }, [query, result, stale]);
  const pending = useRef<AbortController | null>(null);
  const selection = useRef<AbortController | null>(null);

  const search = useCallback(async (q: string, pos: number) => {
    if (pending.current || selection.current) return;
    const hit = cachedPage(q, pos);
    if (hit) {
      setResult(prev => mergePage(prev, q, pos, hit, peer));
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    setResult(prev => ({ ...prev, peer, loading: true, error: null }));
    try {
      const page = await gifPage(q, pos, controller.signal);
      if (pending.current !== controller) return;
      setResult(prev => mergePage(prev, q, pos, page, peer));
    } catch (e) {
      if (pending.current === controller) {
        const error = e instanceof Error && e.message === waitMessage ? waitMessage : 'Couldn’t load GIFs. Try again.';
        setResult(prev => ({ ...(pos ? prev : initial), peer, query: q, loading: false, error }));
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }, [peer]);

  // Cancel synchronously on dismissal, edits and conversation switches. A late
  // download must never submit a message to a chat the user has left.
  useLayoutEffect(() => {
    return () => {
      if (selection.current) setSending(false);
      selection.current?.abort();
      selection.current = null;
      pending.current?.abort();
      pending.current = null;
    };
  }, [query, peer]);

  // Resolve warm results in this turn, before the debounce or a network call.
  useLayoutEffect(() => {
    if (query === null || query.length > 128) return;
    const started = session;
    const hit = cachedPage(query, 0);
    if (hit) {
      let active = true;
      queueMicrotask(() => {
        if (active && session === started) setResult(mergePage(initial, query, 0, hit, peer));
      });
      return () => { active = false; };
    }
    const timer = setTimeout(() => {
      if (session === started) void search(query, 0);
    }, query ? 240 : 0);
    return () => clearTimeout(timer);
  }, [query, peer, search]);

  const choose = useCallback(async (item: GifItem, submit: (file: ChatImage) => void) => {
    if (selection.current || live.current !== result || !result.items.includes(item)) return;
    const controller = new AbortController();
    selection.current = controller;
    const started = session;
    setSending(true);
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const file = await download(item, controller.signal);
      if (controller.signal.aborted) throw Error('GIF download cancelled.');
      if (selection.current === controller && session === started) submit(file);
    } catch (e) {
      if (selection.current === controller) {
        const error = e instanceof Error && e.message === waitMessage ? waitMessage : 'Couldn’t send this GIF. Try again.';
        setResult(prev => ({ ...prev, error }));
      }
    } finally {
      clearTimeout(timer);
      if (selection.current === controller) {
        selection.current = null;
        setSending(false);
      }
    }
  }, [result]);

  const more = useCallback(() => {
    if (live.current === result && query !== null && !result.loading && !result.error && result.next !== null) {
      void search(query, result.next);
    }
  }, [query, result, search]);
  const retry = useCallback(() => {
    if (live.current === result && query !== null && query.length <= 128) void search(query, result.next ?? 0);
  }, [query, result, search]);
  const previewTimeout = useCallback(() => {
    if (live.current === result) setResult({ ...initial, peer, query, error: 'Couldn’t load GIFs. Try again.' });
  }, [peer, query, result]);

  return { active: query !== null, query: query ?? '', items: result.items, resultQuery: result.query, peer, stale,
    loading: result.loading || stale, error: stale ? null : result.error, more, retry, choose, sending, previewTimeout };
}

type GifGrid = {
  key: string;
  rows: ReturnType<typeof gifRows>;
  hidden: boolean;
  disabled: boolean;
  ready?: (id: string) => void;
};

// Readiness belongs to this batch of previews, not the current dimensions.
// A resize can reflow already loaded tiles without firing onLoad again.
export function gifHandoff(promote: () => void, fail: () => void) {
  const settled = new Set<string>();
  let rows: GifGrid['rows'] = [];
  let allowPartial = false;
  let done = false;
  const partial = setTimeout(() => { allowPartial = true; check(); }, 750);
  const timeout = setTimeout(() => { cancel(); fail(); }, 12000);
  function cancel() {
    done = true;
    clearTimeout(partial);
    clearTimeout(timeout);
  }
  function check() {
    if (done || !rows.length) return;
    const loaded = (tile: GifGrid['rows'][number][number]) => settled.has(tile.item.id);
    if (rows.every(row => row.every(loaded)) || (allowPartial && rows[0].some(loaded))) {
      cancel();
      promote();
    }
  }
  return {
    layout(next: GifGrid['rows']) { rows = next.slice(0, 3); check(); },
    ready(id: string) { settled.add(id); check(); },
    cancel,
  };
}

// Keep the live, scrolled grid mounted while typing. Once a replacement
// arrives, load its actual tiles behind it, then promote that same list in
// place. No snapshots or second fetch/decode of each preview are needed.
export function useGifGrids(search: ReturnType<typeof useInlineGif>, width: number, targetHeight: number, gap = 2): GifGrid[] {
  const { items, peer, resultQuery, stale, sending, previewTimeout } = search;
  const page = useMemo(() => ({
    key: JSON.stringify([peer, resultQuery]), peer, items,
  }), [items, peer, resultQuery]);
  const [shown, setShown] = useState(page);
  const retain = shown.peer === peer && shown.items.length > 0 && shown.key !== page.key;
  const staging = retain && !stale && items.length > 0;
  const front = retain && (stale || staging) ? shown : page;
  if (front === page && shown !== page) setShown(page);
  const rows = useMemo(() => gifRows(front.items, width, targetHeight, gap), [front, width, targetHeight, gap]);
  const incoming = useMemo(() => staging ? gifRows(items, width, targetHeight, gap) : [],
    [staging, items, width, targetHeight, gap]);
  const pending = useRef<{ page: typeof page; handoff: ReturnType<typeof gifHandoff> } | null>(null);
  useLayoutEffect(() => {
    if (!staging) return;
    const handoff = gifHandoff(() => setShown(page), previewTimeout);
    pending.current = { page, handoff };
    return () => { handoff.cancel(); pending.current = null; };
  }, [staging, page, previewTimeout]);
  useLayoutEffect(() => { pending.current?.handoff.layout(incoming); }, [incoming, page, previewTimeout]);

  const ready = useCallback((id: string) => {
    if (pending.current?.page === page) pending.current.handoff.ready(id);
  }, [page]);
  const visible = { key: front.key, rows, hidden: false, disabled: sending || stale || staging };
  return staging ? [visible, { key: page.key, rows: incoming, hidden: true, disabled: true, ready }] : [visible];
}
