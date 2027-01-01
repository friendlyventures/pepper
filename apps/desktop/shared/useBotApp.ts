import { useBotAppKit } from '../../mobile/botAppKit';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BotConversation, BotView } from '../../mobile/botUi';
import type { ChatsProps, Person } from '../../mobile/model';
import { archiveLookup, botKey, managedApps, selectedTab, viewTitle, type BotDestination } from './botSurfaces';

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
  const selected = app?.appOnly ?? (searching || approval ? undefined : selectedTab(app, destination === dismissed ? undefined : destination));
  const loading = !!(peer.bot || peer.group) && (!chat.botUI || !!app?.loading);
  const panel = app?.appOnly ?? approval ?? selected;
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
  const kit = useBotAppKit(app, panel?.approved ? panel : undefined, {
    scope: JSON.stringify([chat.account.id, peer.id]), active: visible, online: chat.connection === 'online',
  });
  return useMemo(() => ({ app, panel, tabs, key, archive, group: !!peer.group, choose, readable: !panel && !loading, kit }),
    [app, panel, tabs, key, archive, peer.group, choose, loading, kit]);
}

export type BotApp = ReturnType<typeof useBotApp>;

// A native popup can outlive its original tab, revision, or window.
export function useBotMenu({ kit, panel, key }: BotApp) {
  const current = useRef<Pick<BotApp, 'kit' | 'panel' | 'key'> | null>(null);
  useLayoutEffect(() => {
    current.current = { kit, panel, key };
    return () => { current.current = null; };
  });
  const toast = kit.feedback?.kind === 'toast' ? kit.feedback : undefined;
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      const latest = current.current?.kit;
      if (latest?.feedback?.requestId === toast.requestId) latest.dismissFeedback();
    }, 3500);
    return () => clearTimeout(timer);
  }, [toast?.requestId]);
  const choose = (index: number | null) => {
    const next = current.current;
    if (!next || next.key !== key || next.kit.menuDisabled || !next.panel || next.panel.id !== panel?.id ||
        next.panel.botId !== panel.botId || index === null) return;
    const item = kit.menu[index];
    if (item) next.kit.choose(item);
  };
  return {
    labels: kit.menu.map(item => item.label.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')),
    choose, toast, title: kit.sheet?.label ?? kit.prompt?.title ?? kit.confirmation?.label,
    sheetKey: JSON.stringify([panel?.botId, panel?.id, kit.sheet?.label]),
  };
}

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

export function useAppPage(chat: ChatsProps, peer: Person, destination: BotDestination | undefined, visible: boolean) {
  const app = chat.botUI?.forPeer(peer.id);
  const view = app?.appOnly;
  const updates = view && app ? app.messages.filter(v => v.private && v.approved).reverse() : [];
  const [visit, setVisit] = useState<{ target?: BotDestination; id?: string }>();
  const id = visit && visit.target === destination ? visit.id : destination?.view;
  const update = updates.find(v => v.id === id);
  const bot = useBotApp(chat, peer, destination, false, visible && !!view && !update);
  useMarkView(app, update, visible && !!view);
  const unread = updates.filter(v => v.unread).length;
  const index = updates.findIndex(v => v.id === update?.id);
  const show = (next?: BotView) => setVisit({ target: destination, id: next?.id });
  const label = update ? 'Close updates' : unread ? 'Updates, ' + unread + ' unread' : 'Updates';
  return {
    bot, view, updates, unread, update, index, show, label,
    title: update ? 'Updates' : view && (peer.group && view.title === peer.name ? view.botName : viewTitle(view, !!peer.group)),
    toggle: () => show(update ? undefined : updates.find(v => v.unread) ?? updates[0]),
    bell: view?.alerts ? 'Mute notifications' : 'Enable notifications',
  };
}

export function useAppSettings(chat: ChatsProps, peer: Person, active = true) {
  const app = chat.botUI?.forPeer(peer.id);
  const [confirm, setConfirm] = useState<string>();
  const [submitting, setSubmitting] = useState<string>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const choices = managedApps(chat, peer);
  const restore = !!app?.appOnly;
  const disabled = !!submitting || !!app?.pending || chat.connection === 'offline' || !!app?.loading;
  const reviewKey = (view: BotView) => JSON.stringify([
    chat.account.id, peer.id, view.id, view.botId, view.revision, view.approved, view.directAppOnly, restore,
  ]);
  // A retained group profile or a temporarily withdrawn offer must never
  // reopen an earlier permission prompt when it becomes visible again.
  const reviewing = active && !disabled && confirm && choices.some(view => reviewKey(view) === confirm);
  useEffect(() => {
    if (confirm && !reviewing) setConfirm(undefined);
  }, [confirm, reviewing]);
  const rows = choices.map(view => {
    const key = reviewKey(view);
    const review = !!reviewing && confirm === key;
    const question = view.approved ? 'Show only this app for everyone?' :
      'Allow this app for everyone in the group and show it instead of chat?';
    return {
      key, title: view.title, publisher: view.botName === view.title ? undefined : view.botName,
      review, disabled, error: failure?.id === view.id ? failure.message : undefined,
      label: restore ? 'Restore chat' : review ? 'Use app only' : 'App only',
      message: restore ? 'Restore the chat and its history for everyone?' :
        question + ' Chat history stays intact. Members on older nodes may still be able to chat.',
      cancel: () => setConfirm(undefined),
      submit() {
        if (!app || disabled) return;
        setFailure(undefined);
        if (!review) return setConfirm(key);
        setConfirm(undefined);
        setSubmitting(view.id);
        void app.setAppOnly(view, !restore).catch(error => {
          setFailure({ id: view.id, message: error instanceof Error ? error.message : 'Couldn’t update the group.' });
        }).finally(() => setSubmitting(undefined));
      },
    };
  });
  // app.pending can also refer to a dashboard action on the same tab.
  const pending = active && submitting && choices.some(view => view.id === submitting);
  const back = pending ? () => {} : rows.find(row => row.review)?.cancel;
  return { rows, back };
}
