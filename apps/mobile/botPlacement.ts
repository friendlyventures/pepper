import type { BotConversation, BotView } from './botUi';
import type { ChatsProps, Message } from './model';

// A fresh pairing cannot safely assume Chat. Older nodes publish an
// empty directory once sync completes. Cached app-only pages win offline.
export function applicationMode(chat: Pick<ChatsProps, 'connection' | 'botUI'>, bot?: BotConversation) {
  if (chat.connection === 'revoked') return false;
  return !!bot?.appOnly || ((chat.connection === 'online' || chat.connection === 'connecting') &&
    (!chat.botUI || (!!bot?.loading && !bot.error)));
}

export function privateUpdates(messages: readonly BotView[] = [], target?: string) {
  return messages.filter(v => v.surface === 'message' && v.private && !v.archive)
    .sort((a, b) => Number(b.id === target) - Number(a.id === target) || b.created - a.created);
}

// UI messages are a separate, recipient-scoped stream. Never manufacture a
// Message for a card: that would let it enter search, forwarding or receipts.
export function botTimeline<T extends Pick<Message, 'createdAt'>>(
  views: readonly BotView[] | undefined, rows: readonly T[], older: boolean, newer: boolean,
) {
  const before = new Map<T, BotView[]>();
  const tail: BotView[] = [];
  const archived = new Map<string, BotView>();
  if (!views?.length || (!rows.length && (older || newer))) return { before, tail, archived };
  let next = 0;
  for (const view of views) {
    if (view.archive) {
      archived.set(view.id, view);
      continue;
    }
    const at = view.created * 1000;
    if (older && at < rows[0].createdAt) continue;
    while (next < rows.length && rows[next].createdAt <= at) next++;
    const anchor = rows[next];
    if (anchor) {
      const group = before.get(anchor);
      if (group) group.push(view);
      else before.set(anchor, [view]);
    } else if (!newer) tail.push(view);
  }
  return { before, tail, archived };
}

export function archiveCard(cards: Map<string, BotView>, message: Pick<Message, 'id' | 'sender'>) {
  const card = cards.get(message.id);
  return card?.botId === message.sender ? card : undefined;
}

export type Override = { visit?: string; mode: 'chat' | 'preference' };

// The override belongs to this route visit only. Neither a deep link nor a
// delayed snapshot may become an explicit user preference.
export function botDestination(override: Override | undefined, visit: string | undefined, target: string | undefined,
  selected: BotView | undefined, tabs: readonly BotView[], messages: readonly BotView[]) {
  if (override && override.visit === visit) return override.mode === 'chat' ? undefined : selected;
  if (!visit) return selected;
  return target ? tabs.find(view => view.id === target) ?? messages.find(view => !view.archive && view.id === target) : undefined;
}
