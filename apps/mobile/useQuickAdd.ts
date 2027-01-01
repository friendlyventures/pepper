import { useMemo, useState } from 'react';
import type { BotBlock, BotConversation, BotView } from './botUi';

type QuickAdd = Extract<BotBlock, { type: 'quickAdd' }>;
type Suggestion = { label: string; value: string; detail?: string; recent: boolean };

function normalized(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// Keep the quantity while completing an item. A recent is already a full
// entry, so never combine two amounts or silently drop its details.
export function quickSuggestions(block: QuickAdd, text: string) {
  const prefix = text.match(/^\s*(?:\d+(?:[.,/]\d+)?|[¼½¾])\s*(?:(?:x|×|g|kg|lb|lbs|oz|ml|l|dozen)\s+|\s+)/i)?.[0] ?? '';
  const query = normalized(text.slice(prefix.length));
  const rows: (Suggestion & { score: number })[] = [];
  function add(s: Suggestion, aliases: string[] = []) {
    const keys = [s.label, ...aliases].map(normalized);
    const score = !query || keys.includes(query) ? 0 : keys.some(k => k.startsWith(query)) ? 1 :
      keys.some(k => k.includes(' ' + query)) ? 2 : keys.some(k => k.includes(query)) ? 3 : -1;
    if (score >= 0) rows.push({ ...s, score });
  }
  if (!prefix) for (const value of block.recent) add({ label: value, value, recent: true });
  if (query) for (const { label, value, detail, aliases } of block.options) {
    add({ label: prefix + label, value: prefix + (value ?? label), detail, recent: false }, [label, ...aliases ?? []]);
  }
  const seen = new Set<string>();
  const result: Suggestion[] = [];
  for (const row of rows.sort((a, b) => a.score - b.score)) {
    const key = normalized(row.value);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(row);
    if (result.length === 8) break;
  }
  return result;
}

export function useQuickAdd(bot: BotConversation, view: BotView, block: QuickAdd, online: boolean) {
  // Drafts are strictly local to this input. A revision repaint, as opposed
  // to replacing the instance or its control, leaves the keyboard intact.
  const key = JSON.stringify([view.botId, view.id, view.groupAppRevision, block.id, block.actionId, block.field]);
  const queue = bot.quickAdd?.(view);
  const [draft, setDraft] = useState({ key, text: queue?.draft ?? '' });
  if (draft.key !== key) setDraft({ key, text: queue?.draft ?? '' });
  const text = draft.key === key ? draft.text : queue?.draft ?? '';
  const setText = (value: string) => {
    queue?.setDraft(value);
    setDraft({ key, text: value });
  };
  const suggestions = useMemo(() => quickSuggestions(block, text), [block, text]);
  const pending = queue?.pending ?? 0;
  const disabled = !online || !queue || !view.approved || bot.loading || !!queue.error;
  return {
    text, setText, suggestions, disabled, pending, error: queue?.error ?? '',
    retry() { if (online) queue?.retry(); },
    discard() { queue?.discard(); },
    send(value = text) {
      if (disabled || !queue?.send(value.trim())) return false;
      setText('');
      return true;
    },
  };
}
