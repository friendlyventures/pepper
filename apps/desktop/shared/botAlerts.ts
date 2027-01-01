import type { BotConversation, BotView } from '../../mobile/botUi';
import type { ChatsProps, NotificationMode } from '../../mobile/model';

type Inbox = Pick<ChatsProps, 'contacts' | 'botUI' | 'mutedUntil'>;
type Active = { peer: string; view: string; handle: string; notice?: { id: string; revision: number } };

function available(page: BotConversation) {
  return [...page.tabs, ...page.messages, ...(page.notices ?? [])];
}

// The notice controls delivery and read state. The notification opens the
// approved live tab, never a worker-selected URL, message or recipient.
function destination(views: BotView[], view: BotView) {
  if (view.approved !== true || view.alerts !== true || view.unread !== true ||
      (view.surface !== 'message' && view.surface !== 'tab')) return;
  const target = view.noticeFor === undefined ? view : views.find(tab =>
    view.surface === 'message' && tab?.surface === 'tab' && tab.private === false &&
    tab.botId === view.botId && tab.viewId === view.noticeFor && view.viewId === 'notice:' + tab.id &&
    tab.approved === true && tab.alerts === true);
  if (!target || (!target.appOnly && views.some(v => v?.appOnly === true))) return;
  return target.id;
}

// A suspended desktop can be several revisions behind, even if the tab
// itself hasn't changed. Verify the notice and its exact target on click.
export function authorizedUpdate(snapshot: unknown, id: string, notice?: Active['notice']) {
  const page = snapshot as { ok?: boolean; views?: BotView[] } | undefined;
  if (page?.ok !== true || !Array.isArray(page.views)) return false;
  return matches(page.views, id, notice);
}

function matches(views: BotView[], id: string, notice?: Active['notice']) {
  const view = views.find(v => v?.id === (notice?.id ?? id));
  return !!view && (notice ? view.revision === notice.revision && view.noticeFor !== undefined
    : view.noticeFor === undefined) && destination(views, view) === id;
}

function previewText(view: BotView, peer: string) {
  const direct = view.direct === true && view.botId === peer && view.surface === 'message' &&
    view.private === false && !view.archive;
  if (view.noticeFor === undefined && !direct) {
    return view.private ? 'Private update' : view.surface === 'tab' ? 'Updated a tab' : 'New update';
  }
  const body = view.fallback.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ').trim();
  if (!body || body.length > 256 || (direct && new TextEncoder().encode(body).length > 256)) return 'New update';
  return body.startsWith('📍 Location') ? 'Location' : body;
}

export type UpdateState = {
  preference: NotificationMode;
  revisions: Map<string, Map<string, number>>;
  live: Active[];
};

export function resolveUpdate(chat: Inbox, state: UpdateState | undefined, handle: string) {
  const target = state?.live.find(t => t.handle === handle);
  if (!target || chat.mutedUntil?.[target.peer] || !chat.contacts.some(p => !p.deleted && p.id === target.peer)) return;
  const conversation = chat.botUI?.forPeer(target.peer);
  if (!conversation || conversation.loading) return;
  return matches(available(conversation), target.view, target.notice) ? target : undefined;
}

// First authenticated snapshots silently baseline each conversation. A
// quiet repaint keeps the original toast until its event is seen or muted.
export function reconcileUpdates(chat: Inbox, preference: NotificationMode,
  before: UpdateState | undefined, handle: () => string) {
  const prior = before?.preference === preference ? before : undefined;
  const revisions: UpdateState['revisions'] = new Map();
  const live = prior?.live.filter(item => resolveUpdate(chat, prior, item.handle)) ?? [];
  const arrivals: { id: string; title?: string; body?: string }[] = [];
  for (const person of chat.contacts) {
    if (person.deleted) continue;
    const page = chat.botUI?.forPeer(person.id);
    if (!page || page.loading) continue;
    const old = prior?.revisions.get(person.id);
    const next = new Map<string, number>();
    revisions.set(person.id, next);
    const views = available(page);
    for (const view of views) {
      next.set(view.id, view.revision);
      // Consume muted revisions too, so unmuting can't replay them.
      if (!old || !view.notify || chat.mutedUntil?.[person.id] || preference === 'off' || (old.get(view.id) ?? 0) >= view.revision) continue;
      const target = destination(views, view);
      if (!target) continue;
      const replacing = live.findIndex(t => t.peer === person.id && (t.notice?.id ?? t.view) === view.id);
      if (replacing >= 0) live.splice(replacing, 1);
      const id = handle();
      const notice = view.noticeFor === undefined ? undefined : { id: view.id, revision: view.revision };
      live.push({ handle: id, peer: person.id, view: target, notice });
      const title = view.botName.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 128);
      arrivals.push(preference === 'preview' ? { id, title: title || 'Pepper', body: previewText(view, person.id) } : { id });
    }
  }
  return { next: { preference, revisions, live: live.slice(-16) }, arrivals: arrivals.slice(-16) };
}
