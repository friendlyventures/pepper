import { useMemo, useState } from 'react';
import { initials } from './quickAddInitials';
import type { BotBlock, BotConversation, BotView } from './botUi';

type QuickAdd = Extract<BotBlock, { type: 'quickAdd' }>;
type Art = { mask?: string; image?: string; icon?: string };
type Suggestion = Art & {
  label: string; value: string; detail?: string; recent: boolean;
  amount?: string; custom?: boolean;
};

function normalized(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

// Keep the raw quantity in the submitted line, even when the title is a
// completion. A recent is already a full entry and can have its own amount.
const amount = /^\s*(?:\d+\s+\d+\/\d+|\d+(?:[.,/]\d+)?|\d*[¼½¾⅓⅔])\s*(?:(?:x|×|g|kg|lbs?|oz|ml|l|gal|pt|qt|fl oz|dozen|bunch(?:es)?|bags?|boxes|box|cartons?|packs?|bottles?|cans?|jars?|pieces?|rolls?)\s+|\s+)/i;

// A view is the whole boundary for artwork. Reuse a matching tile's
// illustration without copying its callback, edit fields, or checked state.
function illustrations(blocks: BotBlock[]) {
  const art = new Map<string, Art>();
  function visit(items: BotBlock[]) {
    for (const item of items) {
      if (item.type === 'button' && item.tile) {
        const { mask, image, icon } = item.tile;
        const name = normalized(item.label);
        if ((mask || image || icon) && !art.has(name)) art.set(name, { mask, image, icon });
      }
      if ('blocks' in item) visit(item.blocks);
    }
  }
  visit(blocks);
  return art;
}

function initial(label: string): Art {
  const char = label.match(/[\p{L}\p{N}]/u)?.[0] ?? '?';
  const letter = char.normalize('NFKD').toUpperCase()[0];
  return initials[letter] ? { mask: initials[letter] } : { icon: char };
}

export function quickSuggestions(block: QuickAdd, text: string, art = new Map<string, Art>()) {
  const prefix = text.match(amount)?.[0] ?? '';
  const query = normalized(text.slice(prefix.length));
  const rows: (Suggestion & { score: number })[] = [];
  function add(s: Suggestion, aliases: string[] = []) {
    const keys = [s.label, ...aliases].map(normalized);
    const score = !query || keys.includes(query) ? 0 : keys.some(k => k.startsWith(query)) ? 1 :
      keys.some(k => k.includes(' ' + query)) ? 2 : keys.some(k => k.includes(query)) ? 3 : -1;
    if (score >= 0) rows.push({ ...s, score });
  }
  if (!prefix) for (const value of block.recent) {
    const qty = value.match(amount)?.[0];
    add({ label: value.slice(qty?.length ?? 0), amount: qty?.trim(), value, recent: true }, [value]);
  }
  if (query || !rows.length) for (const { label, value, detail, aliases } of block.options) {
    add({ label, amount: prefix.trim(), value: prefix + (value ?? label), detail, recent: false }, aliases);
  }
  const seen = new Set<string>();
  const result: Suggestion[] = [];
  for (const row of rows.sort((a, b) => a.score - b.score)) {
    const key = normalized(row.value);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = normalized(row.label.split(':')[0]);
    const words = name.split(' ');
    // Exact matches can reuse any artwork. Never suggest a different
    // item's photo or custom icon just because one word overlaps.
    const mask = art.get(words.at(-1)!)?.mask ?? art.get(words[0])?.mask ?? art.get(words[0] + 's')?.mask;
    result.push({ ...row, ...(art.get(name) ?? (mask ? { mask } : initial(row.label))) });
    if (result.length === (query ? 11 : 6)) break;
  }
  if (query && !seen.has(normalized(text))) {
    const label = text.slice(prefix.length).trim();
    const name = label.split(':')[0];
    result.push({ ...(art.get(normalized(name)) ?? initial(name)), label, amount: prefix.trim(),
      value: text.trim(), custom: true, recent: false });
  }
  return result;
}

// The idle board already offers its own shortcuts. Search starts with
// other catalog entries, keeping history available for explicit queries.
function discovery(block: QuickAdd, blocks: BotBlock[], art: Map<string, Art>) {
  const occupied = new Set<string>();
  const name = (s: string) => normalized(s.replace(amount, '').split(':')[0]);
  for (const line of block.recent) occupied.add(name(line));
  for (const row of blocks) {
    if (row.type !== 'grid') continue;
    for (const cell of row.blocks) {
      if (cell.type === 'button' && cell.tile) occupied.add(name(cell.label));
    }
  }
  const options = block.options.filter(item => {
    const keys = [item.label, item.value ?? item.label, ...item.aliases ?? []].map(name);
    if (keys.some(k => occupied.has(k))) return false;
    keys.forEach(k => occupied.add(k));
    return true;
  });
  // Prefer entries the app illustrated. Keep its ordering within each set.
  const drawn = (item: typeof options[number]) => Number(art.has(normalized(item.label)));
  options.sort((a, b) => drawn(b) - drawn(a));
  return quickSuggestions({ ...block, options, recent: [] }, '', art);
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
  const art = useMemo(() => illustrations(view.blocks ?? []), [view.blocks]);
  const suggestions = useMemo(() => quickSuggestions(block, text, art), [block, text, art]);
  const ideas = useMemo(() => discovery(block, view.blocks ?? [], art), [block, view.blocks, art]);
  const pending = queue?.pending ?? 0;
  const disabled = !online || !queue || !view.approved || bot.loading || !!queue.error;
  return {
    text, setText, suggestions, ideas, disabled, pending, error: queue?.error ?? '',
    retry() { if (online) queue?.retry(); },
    discard() { queue?.discard(); },
    send(value = text) {
      if (disabled || !queue?.send(value.trim())) return false;
      setText('');
      return true;
    },
  };
}
