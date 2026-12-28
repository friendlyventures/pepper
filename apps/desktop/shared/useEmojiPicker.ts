import { useMemo, useState } from 'react';
import { isEmoticon } from '../../mobile/emoticons';
import type { MentionSelection } from '../../mobile/mentions';
import { emojiKey, emojiMenu } from './emoji';

export function useEmojiPicker(text: string, peerId: string, enabled: boolean, quick?: readonly string[]) {
  const [caret, setCaret] = useState<number>();
  const [navigation, setNavigation] = useState<{ peerId: string; query: string; start: number; index?: number }>();
  const current = useMemo(() => enabled && caret !== undefined
    ? emojiMenu(text, { start: caret, end: caret }, quick) : undefined, [enabled, caret, text, quick]);
  const active = current && navigation?.peerId === peerId &&
    navigation.start === current.start && navigation.query === current.query;
  if (navigation && !active) setNavigation(undefined);
  const menu = active && navigation.index === undefined ? null : current ?? null;
  const index = active ? navigation.index ?? 0 : 0;
  const selected = menu?.choices[index] ? index : 0;

  function setIndex(next?: number) {
    if (menu) setNavigation({ peerId, start: menu.start, query: menu.query, index: next });
  }
  return {
    menu, selected, setIndex,
    selection(range?: MentionSelection) {
      setCaret(range && range.start === range.end ? range.start : undefined);
    },
    key(key: string) {
      if (!menu) return;
      // :p can still be a standalone face. Return sends it unless the user
      // navigated the suggestions. Tab always accepts the highlighted choice.
      if (key === 'Enter' && !active && isEmoticon(text.slice(menu.start, menu.end))) return;
      const result = emojiKey(key, selected, menu.choices.length);
      if (result === 'dismiss') setIndex();
      if (typeof result === 'number') setIndex(result);
      return result;
    },
  };
}
