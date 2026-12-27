import { useState } from 'react';

import { maxMentions, mentionMenu, type MentionSelection } from '../../mobile/mentions';
import type { Mention, Person } from '../../mobile/model';
import { mentionKey } from './mentions';

// Navigation belongs to one query, not to the entire conversation. In
// particular Escape dismisses this query, without cancelling an edit.
export function useMentionPicker(text: string, mentions: readonly Mention[] | undefined, peer: Person,
  account: Person, enabled: boolean, allowGif: boolean) {
  const [caret, setCaret] = useState<number>();
  const [navigation, setNavigation] = useState<{ peer: string; query: string; start: number; index?: number }>();
  const current = enabled && caret !== undefined && (mentions?.length ?? 0) < maxMentions
    ? mentionMenu(text, caret, peer, account, allowGif) : null;
  const active = current && navigation?.peer === peer.id && current.start === navigation.start && current.query === navigation.query;
  // Forget a dismissal as soon as the trigger is erased or the peer changes.
  if (navigation && !active) setNavigation(undefined);
  const menu = active && navigation.index === undefined ? null : current;
  const index = active ? navigation.index ?? 0 : 0;
  const selected = menu?.choices[index] ? index : 0;

  function setIndex(next?: number) {
    if (menu) setNavigation({ peer: peer.id, query: menu.query, start: menu.start, index: next });
  }
  return {
    menu, selected, setIndex,
    selection(range?: MentionSelection) {
      setCaret(range && range.start === range.end ? range.start : undefined);
    },
    key(key: string) {
      if (!menu) return;
      const result = mentionKey(key, selected, menu.choices.length);
      if (result === 'dismiss') setIndex();
      if (typeof result === 'number') setIndex(result);
      return result;
    },
  };
}
