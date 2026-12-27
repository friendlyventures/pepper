import { useEffect, useRef, useState } from 'react';

import type { ChatsProps } from './model';
import { useChatSearch, type SearchFilter, type SearchResult } from './useChatSearch';

type Source = Pick<ChatsProps, 'account' | 'contacts' | 'history' | 'messages'>;
type State = {
  account: string;
  peer?: string;
  query: string;
  filter: SearchFilter;
  list: boolean;
  selected?: { key: string; stamp: number; index: number };
  awaitingOlder?: boolean;
};
const empty: SearchResult[] = [];

// Search belongs to the open conversation. Switching between its transcript
// and its list of matches must not start a second scan or discard its cursor.
export function useConversationSearch(chat: Source, peer: string | undefined, onJump: (hit: SearchResult) => void) {
  const initial: State = { account: chat.account.id, peer, query: '', filter: 'messages', list: false };
  const [saved, save] = useState<State>(initial);
  const state = saved.peer === peer && saved.account === initial.account ? saved : initial;
  if (state !== saved) save(state);
  const { query, filter, list, selected, awaitingOlder } = state;
  const page = useChatSearch(chat, query, filter, peer);
  const { loading, more, loadMore } = page;
  // Global search intentionally retains old rows between keystrokes. Never
  // land on one of those rows when automatically revealing a scoped match.
  const results = page.refreshing ? empty : page.results;
  const found = selected ? results.findIndex(hit => hit.key === selected.key) : -1;
  // New arrivals can push the selected row beyond the previous page boundary.
  // Seek only as far as its timestamp. If deleted, use the nearest remaining
  // ordinal instead of throwing the reader all the way back to the newest hit.
  const seek = !!selected && found < 0 && more &&
    (results.at(-1)?.message?.createdAt ?? Infinity) >= selected.stamp;
  let index = found;
  if (found >= 0 && awaitingOlder && results[found + 1]) index++;
  if (found < 0 && !seek && !(selected && loading)) index = Math.min(selected?.index ?? 0, results.length - 1);
  const current = index >= 0 ? results[index] : undefined;
  const next = results[index + 1];
  const canOlder = !!current && !awaitingOlder && (!!next || more);
  const canNewer = index > 0;
  const hasQuery = !!query.trim() || filter !== 'messages';
  const countLabel = !hasQuery ? '' : current ? `${index + 1} of ${results.length}${more ? '+' : ''}` :
    loading || seek ? '' : 'No results';

  useEffect(() => {
    if (!more || loading) return;
    if (seek || (index >= 0 && index >= results.length - 3)) loadMore();
  }, [seek, index, results.length, more, loading, loadMore]);

  // A selection is also a one-shot jump request. A mailbox refresh or a
  // freshly rendered callback must not scroll the transcript a second time.
  if (!list && current?.message && current.key !== selected?.key) {
    save({ ...state, awaitingOlder: false, selected: { key: current.key, stamp: current.message.createdAt, index } });
  } else if (awaitingOlder && !more && !loading) {
    save({ ...state, awaitingOlder: false });
  }
  const delivered = useRef<State['selected']>(undefined);
  useEffect(() => {
    if (!list && selected && current && current.key === selected.key && selected !== delivered.current) {
      delivered.current = selected;
      onJump(current);
    }
  }, [list, current, selected, onJump]);

  function choose(hit: SearchResult) {
    const position = results.findIndex(row => row.key === hit.key);
    const row = results[position];
    if (!row?.message) return;
    save({ ...state, list: false, awaitingOlder: false,
      selected: { key: row.key, stamp: row.message.createdAt, index: position } });
  }

  return {
    ...page, query, filter, list, results, selectedKey: current?.key, current, index, countLabel, canOlder, canNewer,
    type(text: string) {
      if (peer && text !== query) save({ ...initial, list, query: text, filter });
    },
    filterBy(value: SearchFilter) {
      if (peer && value !== filter && value !== 'chats' && value !== 'all') save({ ...initial, list, query, filter: value });
    },
    setList(value: boolean) {
      if (peer && value !== list) save({ ...state, list: value, awaitingOlder: false });
    },
    choose,
    older() {
      if (!canOlder) return;
      if (next) choose(next);
      else save({ ...state, list: false, awaitingOlder: true });
    },
    newer() { if (canNewer) choose(results[index - 1]); },
  };
}

export type ConversationSearchSession = ReturnType<typeof useConversationSearch>;
