import { inCode, isEmoticon } from './emoticons';
import { defaultQuickReactions } from './model';
import { searchReactions } from './reactionCatalog';

export type EmojiMenu = { start: number; end: number; query: string; choices: string[] };

const maxChoices = 24;

export function emojiMenu(text: string, selection: { start: number; end: number },
  quick: readonly string[] = defaultQuickReactions): EmojiMenu | undefined {
  const { end } = selection;
  if (end !== selection.start || !Number.isInteger(end) || end < 1 || end > text.length || /^@gif /i.test(text)) return;
  // Bound the hot path to a short suffix even when editing a long message.
  const match = /:(?:([a-zA-Z0-9][\w-]*|[+-]1?):?)?$/.exec(text.slice(Math.max(0, end - 66), end));
  if (!match || isEmoticon(match[0])) return;
  const start = end - match[0].length;
  if (start && !/[\s([{"'“‘]/.test(text[start - 1])) return;
  if (/[\w+-]/.test(text[end] ?? '') || inCode(text, start)) return;
  const query = match[1] ?? '';
  const choices = query
    ? searchReactions(query === '-' ? '-1' : query, quick, maxChoices).map(entry => entry.emoji)
    : (quick.length ? quick : defaultQuickReactions).slice(0, maxChoices);
  // When editing immediately before a closing colon, include it in the
  // replacement range so mention offsets describe the same edit.
  const close = query && !match[0].endsWith(':') && text[end] === ':';
  if (choices.length) return { start, end: close ? end + 1 : end, query, choices };
}

export function insertEmoji(text: string, menu: EmojiMenu, emoji: string) {
  const { start, end, query } = menu;
  const token = text.slice(start, end);
  // A tap may arrive after another keystroke. Never overwrite a changed token.
  if (!menu.choices.includes(emoji) || (token !== ':' + query && token !== ':' + query + ':') ||
      /[\w+-]/.test(text[end] ?? '')) return { text, caret: Math.min(end, text.length) };
  return { text: text.slice(0, start) + emoji + text.slice(end), caret: start + emoji.length };
}
