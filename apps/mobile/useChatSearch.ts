import { useEffect, useMemo, useRef, useState } from 'react';

import { messagePreview, previewText } from './chatPreview';
import { groupAuthor, chatActivityAt, latestByChat, peerId } from './groups';
import { mediaLabel, type ChatsProps, type Message, type Person } from './model';
import { foldSearch, matchesSearch, searchText, type SearchFilter } from './searchIndex';

export type { SearchFilter };
export const searchFilters: readonly SearchFilter[] = ['all', 'chats', 'messages', 'media', 'files', 'links'];
export function searchLabel(filter: SearchFilter) {
  return filter[0].toUpperCase() + filter.slice(1);
}

export type SearchResult = {
  key: string;
  person: Person;
  message?: Message;
  title: string;
  snippet: string;
  match?: [number, number];
};

type Page = { results: SearchResult[]; more: boolean; loading: boolean; loadMore: () => void };
type Results = Page & { refreshing: boolean; showProgress: boolean };
const idle: Page = { results: [], loading: false, more: false, loadMore: () => {} };
const pageSize = 32;

function matchingChats(people: Map<string, Person>, messages: Message[], local: string, needle: string, all: boolean) {
  const latest = latestByChat(messages.filter(m => m.status !== 'failed' && m.status !== 'queued'), local);
  const matches = [];
  for (const person of people.values()) {
    const name = foldSearch(person.name);
    const position = name.indexOf(needle);
    const member = position < 0 && person.group?.members.find(m =>
      m.id !== local && !m.deleted && foldSearch(m.name).includes(needle));
    if (position < 0 && !member) continue;
    const rank = name === needle ? 0 : position === 0 ? 1 : member ? 3 : 2;
    const last = latest.get(person.id);
    matches.push({ person, rank, last, member });
  }
  matches.sort((a, b) => a.rank - b.rank || chatActivityAt(b.last) - chatActivityAt(a.last) ||
    a.person.name.localeCompare(b.person.name));
  return (all ? matches.slice(0, 5) : matches).map(({ person, last, member }) => {
    const snippet = member ? member.name : last ? messagePreview(last)
      : person.saved ? 'Private notes' : person.group ? 'Group' : 'Contact';
    return { key: 'chat:' + person.id, person, title: person.name, snippet,
      match: member ? matchRange(snippet, needle) : undefined };
  });
}

// The index is accent insensitive, but rendering slices the original UTF-16
// string. A decomposed accent or emoji before a match must not move its ink.
export function matchRange(text: string, needle: string): [number, number] | undefined {
  if (!needle) return;
  const folded = foldSearch(text);
  const at = folded.indexOf(needle);
  if (at < 0) return;
  const end = at + needle.length;
  if (folded.length === text.length && !/\p{M}/u.test(text)) return [at, end];
  let offset = 0, start = -1;
  for (const unit of text.matchAll(/\P{M}\p{M}*/gu)) {
    offset += foldSearch(unit[0]).length;
    if (start < 0 && offset > at) start = unit.index;
    if (offset >= end) return [start, unit.index + unit[0].length];
  }
}

function messageResult(person: Person, message: Message, local: string, needle: string): SearchResult {
  const key = JSON.stringify([person.id, message.sender, message.id]);
  const author = message.sender === local ? 'You' : person.group ? groupAuthor(person, message.sender).name : '';
  let text = searchText({ ...message, body: previewText(message) }) || mediaLabel(message.image, message.attachment);
  let range = matchRange(text, needle);
  // The index includes raw source. A hit inside a hidden link destination
  // must still show the searched text, with offsets in the displayed string.
  if (needle && !range) {
    text = searchText(message) || text;
    range = matchRange(text, needle);
  }
  const line = text.replace(/\s/g, ' ');
  // Keep short messages intact. For late hits, leave enough context to
  // recognize the sentence while keeping the match in the two-line preview.
  let from = 0;
  if (range && line.length > 40 && range[0] > 32) {
    from = range[0] - 18;
    const before = line.lastIndexOf(' ', from - 1) + 1;
    const after = line.indexOf(' ', from);
    if (from - before <= 10) from = before;
    else if (after >= 0 && after < range[0]) from = after + 1;
    else if (/[\uDC00-\uDFFF]/.test(line[from])) from--;
  }
  const prefix = (author ? author + ': ' : '') + (from ? '…' : '');
  let until = Math.max(from + 160, range?.[1] ?? 0);
  if (until < line.length) {
    const boundary = line.lastIndexOf(' ', until);
    if (boundary >= Math.max(until - 16, range?.[1] ?? 0)) until = boundary;
    else if (/[\uDC00-\uDFFF]/.test(line[until])) until++;
  }
  const snippet = prefix + line.slice(from, until) + (until < line.length ? '…' : '');
  const delta = prefix.length - from;
  return { key, person, message, title: person.name, snippet,
    match: range && [range[0] + delta, range[1] + delta] };
}

export function useChatSearch(
  { contacts, account, history, messages }: Pick<ChatsProps, 'contacts' | 'account' | 'history' | 'messages'>,
  query: string, filter: SearchFilter = 'all', peer?: string,
): Results {
  const local = account.id;
  const text = query.trim();
  const needle = foldSearch(text);
  const people = useMemo(() => new Map(contacts.filter(p => !p.deleted).map(p => [p.id, p])), [contacts]);
  const chats = useMemo(() => (!peer && needle && (filter === 'all' || filter === 'chats'))
    ? matchingChats(people, messages, local, needle, filter === 'all') : idle.results,
  [filter, local, messages, needle, peer, people]);

  // Only changes to the search text may keep the previous snapshot. Never
  // carry a hit across accounts, filters, chats or a mailbox update (deletes).
  const source = useMemo(() => ({ people, local, history, messages, filter, peer }),
    [people, local, history, messages, filter, peer]);
  const request = useMemo(() => {
    const { filter, peer, people } = source;
    if (filter === 'chats' || (peer && !people.has(peer)) ||
        (!needle && (text || filter === 'all' || filter === 'messages'))) return;
    return { source, text, needle, chats };
  }, [source, text, needle, chats]);
  const [page, setPage] = useState<Page & { request: NonNullable<typeof request> }>();
  const depth = useRef({ key: '', count: 0 });
  // The sidebar can stay mounted for the entire session. Release old
  // message pages and their contact snapshots when search is cleared.
  if (page && page.request.source !== request?.source) setPage(undefined);

  useEffect(() => {
    if (!request) {
      depth.current = { key: '', count: 0 };
      return;
    }
    const current = request;
    const { text, needle, source: { people, local, history, messages, filter, peer } } = current;
    const key = JSON.stringify([local, peer, filter, needle]);
    let goal = depth.current.key === key ? Math.max(pageSize, depth.current.count) : pageSize;
    const hits = new Map<string, SearchResult>();
    let cursor: string | undefined;
    let index = messages.length;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;

    function append(message: Message) {
      const id = peerId(message, local);
      const person = people.get(id);
      if (!person || (peer && peer !== id)) return;
      const result = messageResult(person, message, local, needle);
      hits.set(result.key, result);
    }

    // Rare matches can be separated by many empty index slices. Make
    // progress through those without a timer or render per slice.
    function scan() {
      if (cancelled) return;
      const previous = hits.size;
      const deadline = performance.now() + 4;
      let more: boolean;
      do {
        if (history) {
          const batch = history.searchPage(text, filter, peer, cursor);
          cursor = batch.next;
          batch.messages.forEach(append);
          more = !!cursor;
        } else {
          // Only the demo keeps the complete history in memory, oldest first.
          if (!index) { more = false; break; }
          const message = messages[--index];
          if (matchesSearch(message, text, filter)) append(message);
          more = index > 0;
        }
      } while (more && hits.size < goal && performance.now() < deadline);
      const loading = more && hits.size < goal;
      timer = loading ? setTimeout(scan, 0) : undefined;
      if (!loading || hits.size !== previous) {
        depth.current = { key, count: hits.size };
        setPage({ request: current, results: [...hits.values()], more, loading, loadMore });
      }
    }

    function loadMore() {
      if (cancelled || timer !== undefined || !(history ? cursor : index)) return;
      goal = hits.size + pageSize;
      setPage({ request: current, results: [...hits.values()], more: true, loading: true, loadMore });
      timer = setTimeout(scan, 0);
    }
    timer = setTimeout(scan, 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [request]);

  // Swap chat and message hits together. Clearing the rows for even one
  // render unmounts every result's avatar between consecutive keystrokes.
  const visible = page?.request.source === request?.source ? page : undefined;
  const names = visible?.request.chats ?? chats;
  const hits = visible?.results ?? idle.results;
  const results = useMemo(() => names.concat(hits), [names, hits]);
  const refreshing = !!visible && visible.request !== request;
  const active = !refreshing && visible ? visible : idle;
  const loading = !!request && (!visible || refreshing || active.loading);

  // Delay only the indicator. Searches start immediately and cancelled
  // requests never keep their pagination cursor active.
  const [showProgress, setShowProgress] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setShowProgress(true), 150);
    return () => { clearTimeout(timer); setShowProgress(false); };
  }, [loading]);
  return { results, loading, refreshing, showProgress: loading && showProgress,
    more: active.more, loadMore: active.more && !active.loading ? active.loadMore : idle.loadMore };
}
