import { appOnlyOptions, type BotConversation, type BotView } from '../../mobile/botUi.ts';
import type { ChatsProps, Message, Person } from '../../mobile/model';
import type { CallRecord } from '../../mobile/calling';

export const tabHeight = 40;
export type BotDestination = { peer: string; view?: string };

// Resolve the route before mounting transcript effects (read, drop, shortcuts).
export function appRoute(chat: ChatsProps, peer: Person) {
  if (peer.deleted || !(peer.bot || peer.group) || chat.connection === 'revoked') return;
  const app = chat.botUI?.forPeer(peer.id);
  if (app?.appOnly) return app.appOnly;
  if (!peer.bot && !peer.group?.members.some(person => !!person.bot)) return;
  if ((chat.connection === 'online' || chat.connection === 'connecting') &&
      (!chat.botUI || (app?.loading && !app.error))) return 'loading';
}

export function managedApps(chat: ChatsProps, peer: Person) {
  if (!peer.group || peer.deleted || peer.group.creator !== chat.account.id) return [];
  const app = chat.botUI?.forPeer(peer.id);
  return app ? appOnlyOptions(app) : [];
}

export function selectedTab(app?: BotConversation, destination?: BotDestination) {
  if (app?.appOnly) return app.appOnly;
  return destination ? app?.tabs.find(tab => tab.id === destination.view) : app?.selected;
}

export function botKey(account: string, peer: string, view: BotView) {
  // Tab controls own their form schema reset. Keep local selections through
  // data refreshes, but never carry them across publications or identities.
  const identity = [account, peer, view.botId, view.surface, view.id];
  return JSON.stringify(view.surface === 'tab' ? identity : [...identity, view.contentVersion ?? view.revision]);
}

export function viewTitle(view: BotView, group: boolean) {
  return group && view.title !== view.botName ? view.botName + ' · ' + view.title : view.title;
}

// Only a server-authored direct message can lend its normal timeline slot.
// Removing a row must never resurrect it as a separate interactive card.
export function archiveLookup(peer: string, messages?: BotView[]) {
  const archive = new Map(messages?.filter(view => view.archive && view.approved && !view.private &&
    view.botId === peer).map(view => [view.id, view]));
  return (row: Message) => row.sender === peer && !row.notificationPreview && !row.botNotice &&
    !row.forwardedFrom && !row.image && !row.attachment ? archive.get(row.id) : undefined;
}

export type ChatEvent = CallRecord | BotView;
export type Timeline<T, E = ChatEvent> = { before: Map<T, E[]>; tail: E[] };

// Leave message ids, gallery order and read cursors untouched. Use the
// original publication time so a revision stays in place when edited.
export function withBotCards<T extends { createdAt: number }>(
  calls: Timeline<T, CallRecord>, messages: BotView[] | undefined,
  { rows, hasOlder, hasNewer }: { rows: readonly T[]; hasOlder: boolean; hasNewer: boolean },
): Timeline<T> {
  if (!messages?.length || (!rows.length && (hasOlder || hasNewer))) return calls;
  const before = new Map<T, ChatEvent[]>(calls.before);
  const tail: ChatEvent[] = calls.tail.slice();
  let index = 0;
  const time = (event: ChatEvent) => 'surface' in event ? event.createdMs ?? event.created * 1000 : event.startedAt;
  for (const card of messages) {
    if (card.archive) continue;
    const at = time(card);
    if (hasOlder && at < rows[0].createdAt) continue;
    while (index < rows.length && rows[index].createdAt <= at) index++;
    const row = rows[index];
    if (!row && hasNewer) continue;
    let bucket = tail;
    if (row) {
      const items = before.get(row);
      bucket = !items || items === calls.before.get(row) ? (items?.slice() ?? []) : items;
      before.set(row, bucket);
    }
    const next = bucket.findIndex(event => time(event) > at);
    bucket.splice(next < 0 ? bucket.length : next, 0, card);
  }
  return { before, tail };
}
