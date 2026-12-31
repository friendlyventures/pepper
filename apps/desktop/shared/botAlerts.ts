import type { ChatsProps, NotificationMode } from '../../mobile/model';

type Inbox = Pick<ChatsProps, 'contacts' | 'botUI'>;
type Target = { peer: string; view: string };
type Active = Target & { handle: string };

// Re-read on a toast click in case a suspended desktop hasn't seen the
// removal yet. The server can only authorize the already-matched target.
export function authorizedUpdate(snapshot: unknown, id: string) {
  const page = snapshot as { ok?: boolean; views?: { appOnly?: boolean }[] } | undefined;
  const appOnly = Array.isArray(page?.views) && page.views.some(v => v?.appOnly === true);
  return page?.ok === true && Array.isArray(page.views) && page.views.some(value => {
    const view = value as Record<string, unknown> | null;
    return view?.id === id &&
      (!appOnly || view.appOnly === true || (view.private === true && view.surface === 'message')) &&
      (view.surface === 'message' || view.surface === 'tab') &&
      view.approved === true && view.alerts === true && view.unread === true;
  });
}
export type UpdateState = {
  preference: NotificationMode;
  revisions: Map<string, Map<string, number>>;
  live: Active[];
};

export function resolveUpdate(chat: Inbox, state: UpdateState | undefined, handle: string) {
  const target = state?.live.find(t => t.handle === handle);
  if (!target || !chat.contacts.some(p => !p.deleted && p.id === target.peer)) return;
  const conversation = chat.botUI?.forPeer(target.peer);
  if (!conversation || conversation.loading) return;
  return [...conversation.tabs, ...conversation.messages].some(v =>
    (!conversation.appOnly || v.appOnly || v.private) && v.id === target.view && v.approved && v.unread && v.alerts) ? target : undefined;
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
    for (const view of [...page.tabs, ...page.messages]) {
      next.set(view.id, view.revision);
      if ((page.appOnly && !view.appOnly && !view.private) || !old || !view.notify || !view.approved || !view.unread || !view.alerts ||
          preference === 'off' || (old.get(view.id) ?? 0) >= view.revision) continue;
      const replacing = live.findIndex(t => t.peer === person.id && t.view === view.id);
      if (replacing >= 0) live.splice(replacing, 1);
      const id = handle();
      live.push({ handle: id, peer: person.id, view: view.id });
      const title = view.botName.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 128);
      const body = view.private ? 'Private update' : view.surface === 'tab' ? 'Updated a tab' : 'New update';
      arrivals.push(preference === 'preview' ? { id, title: title || 'Pepper', body } : { id });
    }
  }
  return { next: { preference, revisions, live: live.slice(-16) }, arrivals: arrivals.slice(-16) };
}
