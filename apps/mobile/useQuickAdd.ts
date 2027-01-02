import { useMemo, useState } from 'react';
import { quickAddIndex } from './quickAddSearch';
import type { BotBlock, BotConversation, BotView } from './botUi';

export { quickSuggestions } from './quickAddSearch';

type QuickAdd = Extract<BotBlock, { type: 'quickAdd' }>;

export function useQuickAdd(bot: BotConversation, view: BotView, block: QuickAdd, online: boolean) {
  // Drafts are strictly local to this input. A revision repaint, as opposed
  // to replacing the instance or its control, leaves the keyboard intact.
  const key = JSON.stringify([view.botId, view.id, view.viewId, view.groupAppRevision, block.id, block.actionId, block.field]);
  const queue = bot.quickAdd?.(view);
  const pending = queue?.pending ?? 0;
  const initial = { key, text: queue?.draft ?? '', queued: [] as string[] };
  const [draft, setDraft] = useState(initial);
  // The queue acknowledges submissions in order. Hide just the outstanding
  // local picks while adding more, without blocking manual submissions.
  const current = draft.key === key ? draft : initial;
  const { text, queued } = current;
  if (draft.key !== key) setDraft(initial);
  else if (queued.length > pending) setDraft({ key, text, queued: queued.slice(queued.length - pending) });
  const setText = (value: string) => {
    queue?.setDraft(value);
    setDraft({ ...current, text: value });
  };
  const pack = block.collection?.pack ? view.packs?.get(block.collection.pack) : undefined;
  const index = useMemo(() => quickAddIndex(block, view.blocks, undefined, pack), [block, view.blocks, pack]);
  const { suggestions, blocked, target } = useMemo(() => index.search(text, false, queued), [index, text, queued]);
  const ideas = useMemo(() => index.match('', true, queued), [index, queued]);
  const disabled = !online || !queue || !view.approved || bot.loading || !!queue.error;
  return {
    text, setText, suggestions, ideas, activeLabel: index.activeLabel, activeItem: index.activeItem, quantityChoices: index.quantityChoices,
    related(label: string) { return index.match('', true, queued, label); },
    disabled, pending, blocked, target, pack, error: queue?.error ?? '',
    retry() { if (online) queue?.retry(); },
    discard() { queue?.discard(); },
    send(value = text) {
      const line = value.trim();
      if (disabled || !queue?.send(line)) return false;
      queue.setDraft('');
      setDraft({ key, text: '', queued: [...queued, line] });
      return true;
    },
  };
}
