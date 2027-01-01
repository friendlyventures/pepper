import { useLayoutEffect, useRef, useState } from 'react';
import type { BotView } from './botUi';
import { declaredGroupApp, groupAppSetup, initialNameError } from './bots';
import { GroupCreationError, type ChatsProps, type Message } from './model';

// Keep historical events readable. Only the latest event for this seat
// carries the invitation, even when multiple events share a timestamp.
function latestAppNotice(chat: ChatsProps, group: string, bot: string, row: Message) {
  if (chat.history?.latestBotNotice) {
    const latest = chat.history.latestBotNotice(group, bot);
    return latest?.id === row.id && latest.sender === row.sender;
  }
  // The in-memory client has no history service and keeps all messages.
  let last: Message | undefined;
  for (const m of chat.messages) {
    if (m.botNotice && m.botNoticeId === bot && m.recipient === group &&
        (!last || m.createdAt >= last.createdAt)) last = m;
  }
  return !!last && last.id === row.id && last.sender === row.sender;
}

// A membership notice can outlive the seat. Resolve its current tab from
// this group's directory only, without focusing or fetching every old row.
export function useGroupApp(chat: ChatsProps, groupId: string | undefined, botId: string | undefined,
  onOpen?: (view: BotView) => void, notice?: Message) {
  const [prompt, setPrompt] = useState<{ key: string; draft?: string }>();
  const active = useRef<typeof prompt>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string; draft?: string }>();
  const pending = useRef(false);
  const group = chat.contacts.find(p => p.id === groupId && !p.deleted && p.group);
  const member = group?.group?.members.find(p => p.id === botId && !p.deleted && p.bot);
  const offer = declaredGroupApp(member);
  const command = group && member && chat.bots?.setupGroupApp && groupAppSetup(group, member.id, chat.account.id);
  const app = group && chat.botUI?.forPeer(group.id);
  const matches = (view: BotView) => view.botId === botId && !view.private && view.surface === 'tab' &&
    (!offer || view.viewId === offer.viewId || (offer.instances && view.instanceOf === offer.viewId)) && (view.groupAppRevision === undefined ||
      (offer?.enabled && view.groupAppRevision === offer.revision));
  // Other homes only receive already-approved tabs. Never guess between
  // multiple tabs, derive app access from a DM or route to a private card.
  const tabs = app?.tabs.filter(v => v.approved && matches(v)) ?? [];
  const family = tabs[0]?.instanceOf ?? tabs[0]?.viewId;
  const tab = tabs.every(t => (t.instanceOf ?? t.viewId) === family) ?
    tabs.find(t => t.id === app?.selected?.id) ?? tabs.find(t => !t.instanceOf) ?? tabs[0] : undefined;
  const approval = command?.enabled ? (app?.pendingGroupApps ?? app?.approvals)?.find(v => !v.approved && v.canApprove && matches(v)) : undefined;
  const waiting = !tab && !!offer?.enabled;
  const name = offer?.name || tab?.title || approval?.title || '';
  const key = command && JSON.stringify([chat.account.id, command, group?.name, member?.name, member?.bot?.operator,
    offer?.name, offer?.description, offer?.viewId, offer?.instances, offer?.creation, approval?.id, command.enabled && tab?.id]);
  const current = !notice || (!!group && !!botId && latestAppNotice(chat, group.id, botId, notice));
  const available = current && !!group && !!member?.bot && ['connected', 'offline'].includes(member.bot.status) &&
    chat.connection !== 'revoked' && !app?.appOnly;
  const canChange = available && !!key && chat.connection === 'online' && !app?.pending && (!app?.loading || waiting);
  // A pending legacy offer has no configuration fields. Show its exact
  // audience and grant together on the newest notice, without a second dialog.
  const inline = !!notice && !!approval && !tab && !waiting && !!command?.enabled;
  const visibleGrant = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    visibleGrant.current = inline && canChange && !busy ? key || undefined : undefined;
    return () => { visibleGrant.current = undefined; };
  }, [inline, canChange, busy, key]);
  const review = canChange && prompt?.key === key;
  // A native confirmation can outlive the roster it was presented for.
  if (prompt && !review) setPrompt(undefined);
  useLayoutEffect(() => {
    active.current = review ? prompt : undefined;
    return () => { active.current = undefined; };
  }, [prompt, review]);

  if (!available || !member || (!tab && !command) || !name) return;
  // Once installed, the tab strip already opens the app. Keep management
  // and removal on the profile, independent of past chat events.
  if (notice && offer?.enabled && tab) return;
  const removing = command?.enabled === false;
  const creation = !removing && !approval && !tab ? offer?.creation : undefined;
  const nameDraft = prompt?.draft ?? '';
  const nameError = creation ? initialNameError(nameDraft) : '';
  const setup = creation?.submit ?? (approval || tab ? 'Share ' + member.name + ' with group' : 'Set up app');
  const label = inline ? setup : tab ? 'Open ' + tab.title : waiting ? 'Waiting for ' + name : approval || creation ? 'Set up ' + member.name : setup;
  const question = removing
    ? 'Remove ' + name + (offer?.instances ? ' and all its tabs' : '') + ' for everyone? Chat and the bot’s other permissions stay the same.'
    : 'Everyone in ' + group.name + ' can open and use ' + member.name +
      (offer?.instances ? ' in shared tabs.' : ' in a shared tab.') + ' Posting permissions stay the same.';
  const hint = inline ? question : waiting ? 'The tab will appear when ' + member.name + ' publishes it.' : tab || review ? '' : offer?.description ?? '';
  function cancel() {
    if (pending.current) return;
    active.current = undefined;
    setPrompt(undefined);
    setFailure(undefined);
  }
  return {
    name, label, hint, question, review, busy, cancel, creation, nameDraft, nameError,
    setName(value: string) {
      if (creation && prompt && review && !pending.current) setPrompt({ key: prompt.key, draft: value });
    },
    disabled: busy || !!nameError || (!review && (tab ? !!app?.pending : waiting || !canChange)),
    error: failure && failure.key === key ? failure.message : undefined,
    confirmLabel: removing ? 'Remove ' + name : setup,
    setupLabel: tab && command?.enabled && canChange ? setup : undefined,
    setup() {
      if (!pending.current && tab && command?.enabled && canChange && key) {
        setFailure(undefined);
        setPrompt({ key });
      }
    },
    removeLabel: removing && canChange ? 'Remove ' + name : undefined,
    remove() {
      if (!pending.current && removing && canChange && key) {
        setFailure(undefined);
        setPrompt({ key });
      }
    },
    async submit() {
      if (pending.current || app?.pending) return;
      if (!review && tab) {
        if (onOpen) onOpen(tab);
        else app?.select(tab);
        return;
      }
      if (!canChange || !command || !key || !chat.bots?.setupGroupApp) return;
      setFailure(undefined);
      if (!review && !inline) {
        if (!removing) setPrompt({ key, draft: failure?.key === key ? failure.draft : undefined });
        return;
      }
      if (inline ? visibleGrant.current !== key : !prompt || active.current !== prompt || nameError) return;
      visibleGrant.current = undefined;
      active.current = undefined;
      pending.current = true;
      setBusy(true);
      setPrompt(undefined);
      try {
        // The node binds a matching pending offer into this grant. A
        // separate approval would race the handover and duplicate consent.
        await chat.bots.setupGroupApp(creation ? { ...command, initialName: nameDraft.trim() } : command);
      } catch (cause) {
        setFailure({ key, draft: prompt?.draft, message: cause instanceof GroupCreationError ? cause.message :
          'Couldn’t confirm this change. Check the group and try again.' });
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
  };
}

// Selection happens on the initiating device only. Honor explicit approval
// even when a notification temporarily took precedence over the saved tab.
export function useGroupAppVisit(chat: ChatsProps, peer: string, active: boolean,
  choose: (view: BotView, local?: boolean) => void, showingPage: boolean) {
  const app = chat.botUI?.forPeer(peer);
  const visit = chat.groupAppVisit;
  const tracking = useRef<typeof visit>(undefined);
  useLayoutEffect(() => {
    if (visit && tracking.current === visit && (!active || showingPage || visit.group !== peer)) visit.consume();
    if (!active || !app || app.pending || app.loading || app.appOnly || chat.connection !== 'online') return;
    if (app.tabVisit?.consume()) {
      visit?.consume();
      choose(app.tabVisit.view, app.tabVisit.local);
      return;
    }
    if (!visit || visit.group !== peer || showingPage) return;
    tracking.current = visit;
    const tab = app.tabs.find(v => v.approved && !v.private && v.botId === visit.bot &&
      v.viewId === visit.viewId && v.groupAppRevision === visit.revision);
    if (tab && visit.consume()) choose(tab, true);
  }, [active, app, visit, chat.connection, choose, peer, showingPage]);
}
