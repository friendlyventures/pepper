import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BotConversation, BotView } from '../../mobile/botUi';
import type { ChatsProps, Person } from '../../mobile/model';
import { archiveLookup, botKey, selectedTab, type BotDestination } from './botSurfaces';

export function useBotApp(chat: ChatsProps, peer: Person, destination: BotDestination | undefined,
  searching: boolean, visible: boolean) {
  const focus = chat.botUI?.focus;
  useEffect(() => visible ? focus?.(peer.id) : undefined, [visible, focus, peer.id]);
  const app = peer.deleted || chat.connection === 'revoked' ? undefined : chat.botUI?.forPeer(peer.id);
  // A search result or an OS notification is one visit, not a preference.
  // Keep the navigation intent even if the server snapshot arrives later.
  const [dismissed, dismiss] = useState<BotDestination>();
  const [review, setReview] = useState<string>();
  const approval = !searching && app?.approvals.find(view => view.id === review) || undefined;
  const selected = searching || approval ? undefined : selectedTab(app, destination === dismissed ? undefined : destination);
  const loading = !!(peer.bot || peer.group) && (!chat.botUI || !!app?.loading);
  const panel = approval ?? selected;
  const tabs = !!app && !searching && !!(app.tabs.length || app.approvals.length);
  const choose = useCallback((tab?: BotView) => {
    if (!app || app.pending) return;
    if (tab && !tab.approved) {
      setReview(tab.id);
      return;
    }
    setReview(undefined);
    dismiss(destination);
    app.select(tab);
  }, [app, destination]);
  useEffect(() => { setReview(undefined); }, [destination, searching]);
  useMarkView(app, selected, visible);
  const key = useCallback((view: BotView) => botKey(chat.account.id, peer.id, view), [chat.account.id, peer.id]);
  const archive = useMemo(() => archiveLookup(peer.id, app?.messages), [peer.id, app?.messages]);
  return useMemo(() => ({ app, panel, tabs, key, archive, group: !!peer.group, choose, readable: !panel && !loading }),
    [app, panel, tabs, key, archive, peer.group, choose, loading]);
}

export type BotApp = ReturnType<typeof useBotApp>;

export function useMarkView(app: BotConversation | undefined, view: BotView | undefined, visible: boolean) {
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!visible || !view?.unread) { seen.current = undefined; return; }
    const key = view.id + ':' + view.revision;
    if (app && seen.current !== key) {
      seen.current = key;
      app.seen(view);
    }
  }, [app, visible, view]);
}

export function useBotKeyboard(bot: BotApp, empty: boolean, focused: boolean) {
  const [id, setId] = useState<string | null>(); // null is the multi-bot chooser.
  const views = bot.app?.keyboards;
  const available = empty && !bot.panel && !!views?.length;
  const keyboard = available ? views.find(v => v.id === id) : undefined;
  const consume = bot.app?.consume;
  useEffect(() => {
    if ((id !== undefined && !available) || (id && !keyboard)) setId(undefined);
    // Consume each live request once even when a draft, search or another
    // window owns focus. A delayed request must never interrupt later work.
    for (const view of views ?? []) {
      if (view.open && consume?.(view) && available && focused) setId(view.id);
    }
  }, [views, consume, available, id, keyboard, focused]);
  const chooser = available && id === null;
  const pending = !!keyboard && bot.app?.pending === keyboard.id;
  const open = chooser || !!keyboard;
  return { keyboard, chooser, open, available, pending, pick: setId, toggle: () => {
    if (!pending) setId(open ? undefined : views?.length === 1 ? views[0].id : null);
  } };
}

export type BotKeyboard = ReturnType<typeof useBotKeyboard>;
