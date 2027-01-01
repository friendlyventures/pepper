import type { Person } from './model';
import type { BotCommand, BotConversation, BotFeedback, BotPreference, BotUI, BotView } from './botUi';
import { isBotBlocks, isBotFeedback, isBotMenu } from './botBlock';

type Snapshot = { ok: true; revision: number; ack: number; selected: string | null; views: BotView[] };
type Local = { page?: Snapshot; edits: BotPreference[]; accessRevision?: string };
type Peer = Local & {
  id: string;
  group: boolean;
  creator: boolean;
  /** Eligible bots in this chat, and whether they may address this member privately. */
  bots: Map<string, boolean>;
  /** First live read may replace a higher cached cursor after a node restore. */
  synced?: boolean;
  fresh: boolean;
  seen: Map<string, number>;
  pending?: string;
  error?: string;
  retryAt: number;
  keyboard?: { bot: string; requestId: string; until: number };
  receipts: Map<string, { bot: string; source: string; until: number; deliver: (result: BotFeedback) => void }>;
  open?: { id: string; revision: number; until: number };
  result?: BotConversation;
};

type Options = {
  account: string;
  directory: Person[];
  store: { read(): Map<string, string>; save(peer: string, value?: string): void };
  request(command: BotCommand): Promise<unknown>;
  uuid(): string;
  publish(value: BotUI): void;
  active(): boolean;
  current(): boolean;
};

function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

function needsSeen(v: BotView) {
  return v.approved && (v.unread || (v.cursor ?? 0) > (v.seenCursor ?? 0));
}

function targetOf(notice: BotView, tabs: BotView[]) {
  return tabs.find(t => t.surface === 'tab' && !t.private && t.approved && t.botId === notice.botId &&
    t.viewId === notice.noticeFor && notice.viewId === 'notice:' + t.id);
}

function snapshot(value: unknown, feedback?: Map<string, BotFeedback>): Snapshot | undefined {
  const page = value as Snapshot;
  if (page?.ok !== true || !count(page.ack) || !count(page.revision) ||
      !(page.selected === null || typeof page.selected === 'string') ||
      !Array.isArray(page.views) || page.views.length > 128) return;
  const views: BotView[] = [];
  const ids = new Set<string>();
  for (const v of page.views) {
    if (!v || ![v.id, v.viewId, v.botId, v.botName, v.title, v.fallback].every(s => typeof s === 'string' && s) ||
        (v.archive !== undefined && typeof v.archive !== 'boolean') ||
        (v.archive && (v.private || v.surface !== 'message')) ||
        (v.noticeFor !== undefined && (typeof v.noticeFor !== 'string' || !v.noticeFor || v.archive ||
          v.surface !== 'message' || !v.approved)) ||
        (!v.noticeFor && /^notice:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v.viewId)) ||
        ((v.cursor !== undefined || v.seenCursor !== undefined) && (v.private || v.surface !== 'tab' ||
          !count(v.cursor) || !v.cursor || !count(v.seenCursor) || v.seenCursor > v.cursor)) ||
        (v.supportsAppOnly !== undefined && typeof v.supportsAppOnly !== 'boolean') ||
        (v.directAppOnly !== undefined && (v.directAppOnly !== true || !v.supportsAppOnly || !v.canApprove || v.approved)) ||
        (v.appOnly !== undefined && typeof v.appOnly !== 'boolean') ||
        (v.supportsAppOnly && (v.private || v.surface !== 'tab')) ||
        (v.appOnly && (!v.supportsAppOnly || !v.approved)) ||
        ids.has(v.id) || !['tab', 'message', 'keyboard'].includes(v.surface) || !count(v.created) || !count(v.revision) ||
        ((v.direct !== undefined || v.createdMs !== undefined) &&
          (v.direct !== true || v.surface !== 'message' || v.private || v.archive || v.noticeFor !== undefined ||
            !v.approved || !count(v.createdMs) || Math.floor(v.createdMs / 1000) !== v.created)) ||
        ![v.private, v.open, v.approved, v.canApprove, v.unread, v.notify, v.alerts].every(b => typeof b === 'boolean')) continue;
    ids.add(v.id);
    // Never expose an acknowledgement to persisted state or another window.
    const { feedback: receipt, menu, ...view } = v as BotView & { feedback?: unknown };
    if (feedback && isBotFeedback(receipt)) feedback.set(v.id, receipt);
    // A newer control unsupported on this installation is never actionable.
    const supported = isBotBlocks(v.blocks, v.cursor);
    views.push({ ...view, contentVersion: v.revision,
      ...(supported && v.surface === 'tab' && menu !== undefined && isBotMenu(menu, v.blocks, v.cursor) && { menu }),
      blocks: supported ? v.blocks : [{ type: 'text', text: v.fallback }] });
  }
  if (views.filter(v => v.appOnly).length > 1) return;
  return { ok: true, revision: page.revision, ack: page.ack, selected: page.selected, views };
}

function restore(raw?: string): Local {
  if (raw) {
    try {
      const { page, edits, accessRevision } = JSON.parse(raw);
      const saved = snapshot(page);
      let seq = saved?.ack ?? 0;
      if (saved && Array.isArray(edits) && edits.every((e: BotPreference) => {
        if (!count(e.seq) || e.seq <= seq) return false;
        seq = e.seq;
        return (e.action === 'select' && (e.id === null || typeof e.id === 'string')) ||
          (e.action === 'alerts' && typeof e.id === 'string' && typeof e.enabled === 'boolean');
      })) return { page: saved, edits, accessRevision };
    } catch { /* Rebuild unreadable local data from the authenticated snapshot. */ }
  }
  return { edits: [] };
}

export function cachedAppOnly(raw?: string) {
  return restore(raw).page?.views.some(v => v.appOnly) === true;
}

function targets(directory: Person[], account: string) {
  const result = new Map<string, Pick<Peer, 'bots' | 'group' | 'creator' | 'accessRevision'>>();
  const blocked = new Set(directory.filter(p => p.bot?.blocked).map(p => p.id));
  for (const person of directory) {
    if (person.deleted || blocked.has(person.id)) continue;
    const accessRevision = person.group ? undefined : person.bot?.accessRevision;
    if (!person.group && (person.bot?.assigned !== true || typeof accessRevision !== 'string' || !accessRevision.trim())) continue;
    const members = person.group?.members ?? [person];
    const bots = members.filter(p => p.bot && !p.deleted && (p.bot.status === 'connected' || p.bot.status === 'offline'));
    if (bots.length) result.set(person.id, {
      bots: new Map(bots.map(p => [p.id, !p.bot?.blocked && !blocked.has(p.id)])),
      group: !!person.group, creator: !!person.group && person.group.creator === account, accessRevision,
    });
  }
  return result;
}

// A DM block removes private replies but leaves the bot in the group.
// Apply to restored data as well as network responses before caching either.
function restrict(p: Peer, page: Snapshot) {
  page.views = page.views.filter(v => p.bots.has(v.botId) && (!v.private || p.bots.get(v.botId)) &&
    (!v.archive || p.id === v.botId) && (!p.group || p.creator || v.approved));
  const app = page.views.find(v => v.appOnly);
  const targets = app ? [app] : page.views.filter(v => v.surface === 'tab');
  page.views = page.views.filter(v => v.direct ? !app && !p.group && p.id === v.botId :
    !v.noticeFor || targetOf(v, targets));
  const previous = new Map(p.page?.views.map(v => [v.id, v]));
  page.views = page.views.map(v => {
    const old = previous.get(v.id);
    // Never accept a caller-supplied form key. Identical repaints preserve
    // input focus, but all actions and receipts use the latest revision.
    const unchanged = old && old.botId === v.botId && old.viewId === v.viewId && old.surface === v.surface &&
      old.private === v.private && old.approved === v.approved && !!old.appOnly === !!v.appOnly &&
      JSON.stringify(old.blocks) === JSON.stringify(v.blocks);
    return { ...v, canApprove: v.surface === 'tab' && v.canApprove && (p.group ? p.creator : !v.appOnly),
      contentVersion: unchanged ? old.contentVersion ?? old.revision : v.revision };
  });
  if (app) {
    p.open = undefined;
    p.keyboard = undefined;
  }
  p.edits = p.edits.filter(e => e.seq > page.ack && (e.id === null ||
    page.views.some(v => v.approved && !v.noticeFor && v.id === e.id && (e.action === 'alerts' || v.surface === 'tab'))));
  p.page = page;
}

function valid(peer: Peer, view: BotView, admin = false) {
  return peer.page?.views.find(v => v.id === view.id && v.revision === view.revision &&
    v.botId === view.botId && v.viewId === view.viewId && v.surface === view.surface &&
    v.private === view.private && peer.bots.has(v.botId) && (admin ? v.canApprove : v.approved));
}

// One instance per authenticated mailbox. The only replayable writes are
// user preferences and visibility receipts. Never persist or retry form data.
export function createBotUI(options: Options) {
  const peers = new Map<string, Peer>();
  const focused = new Map<string, object>();
  let revision: number | undefined;
  let busy = false;
  const live = (p: Peer) => options.current() && peers.get(p.id) === p;

  function focus(id: string) {
    const owner = {};
    peers.get(id)?.receipts.clear();
    focused.set(id, owner);
    return () => {
      if (focused.get(id) !== owner) return;
      focused.delete(id);
      const p = peers.get(id);
      if (p && live(p)) {
        for (const v of p.page?.views ?? []) if (v.surface === 'tab' || v.noticeFor) p.seen.delete(v.id);
        p.receipts.clear();
        p.keyboard = undefined;
        p.open = undefined;
        p.result = undefined;
      }
    };
  }

  function publish(changed?: Peer) {
    if (changed) changed.result = undefined;
    const results = new Map<string, BotConversation>();
    for (const p of peers.values()) results.set(p.id, p.result ??= conversation(p));
    options.publish({ focus, forPeer: id => results.get(id) });
  }

  function save(p: Peer) {
    // A private callback can repeat its text in the notification body.
    // Only the identity and badge state of a notice are useful offline.
    const page = p.page && { ...p.page, views: p.page.views.map(v => v.noticeFor
      ? { ...v, fallback: v.title, blocks: [{ type: 'text', text: v.title }] } : v) };
    options.store.save(p.id, JSON.stringify({ page, edits: p.edits, accessRevision: p.accessRevision }));
  }

  function updateDirectory(directory: Person[], cached?: Map<string, string>) {
    const allowed = targets(directory, options.account);
    let changed = false;
    for (const id of peers.keys()) {
      if (!allowed.has(id)) {
        peers.delete(id);
        options.store.save(id);
        changed = true;
      }
    }
    for (const [id, { bots, group, creator, accessRevision }] of allowed) {
      const old = peers.get(id);
      if (old && old.accessRevision === accessRevision && old.group === group && old.creator === creator &&
          old.bots.size === bots.size && [...bots].every(([key, enabled]) => old.bots.get(key) === enabled)) continue;
      // A bot can be revoked and reassigned between two mailbox wakes. Fence
      // in-flight responses and discard prior reads, edits and cached views.
      const local = old ?? restore(cached?.get(id));
      const p: Peer = { id, bots, group, creator, accessRevision, edits: [], fresh: false,
        seen: new Map(), receipts: new Map(), retryAt: 0 };
      if (local.accessRevision !== undefined && local.accessRevision !== accessRevision) {
        options.store.save(id);
      } else if (local.page) {
        const size = local.page.views.length;
        p.edits = local.edits;
        // Older clients could cache a new direct card without recording
        // its grant. Require a live refresh before showing those cards.
        const views = local.accessRevision ? local.page.views : local.page.views.filter(v => !v.direct);
        restrict(p, { ...local.page, views });
        // Stamp pre-upgrade caches using this pairing's stored directory.
        if (p.page?.views.length !== size || local.accessRevision !== accessRevision) save(p);
      }
      peers.set(id, p);
      changed = true;
    }
    if (cached) for (const id of cached.keys()) if (!allowed.has(id)) options.store.save(id);
    if (changed || cached) publish();
  }

  function conversation(p: Peer): BotConversation {
    const visible = p.page?.views ?? [];
    const views = visible.filter(v => v.approved).map(v => {
      const alert = p.edits.find(e => e.action === 'alerts' && e.id === v.id);
      return { ...v, alerts: alert?.action === 'alerts' ? alert.enabled : v.alerts,
        open: p.open?.id === v.id && p.open.revision === v.revision };
    });
    const appOnly = views.find(v => v.appOnly);
    const tabs = appOnly ? [appOnly] : views.filter(v => v.surface === 'tab');
    const notices = views.filter(v => v.noticeFor).map(v => ({
      ...v, alerts: targetOf(v, tabs)?.alerts ?? false,
    }));
    const selection = p.edits.find(e => e.action === 'select');
    const selected = selection ? selection.id : p.page?.selected;
    return {
      tabs, appOnly, selected: appOnly ?? tabs.find(v => v.id === selected),
      notices,
      messages: appOnly ? [] : views.filter(v => v.surface === 'message' && !v.noticeFor)
        .sort((a, b) => (a.createdMs ?? a.created * 1000) - (b.createdMs ?? b.created * 1000)),
      keyboards: appOnly ? [] : views.filter(v => v.surface === 'keyboard'),
      approvals: visible.filter(v => !v.approved && v.canApprove),
      pending: p.pending, loading: !p.fresh, error: p.error,
      select(tab) {
        if (!live(p) || !p.page || p.page.views.some(v => v.appOnly) ||
            (tab && (tab.surface !== 'tab' || !valid(p, tab)))) return;
        edit(p, { action: 'select', id: tab?.id ?? null, seq: next(p) });
      },
      alerts(view, enabled) {
        const current = valid(p, view);
        if (!live(p) || !current || current.noticeFor) return;
        edit(p, { action: 'alerts', id: view.id, enabled, seq: next(p) });
      },
      seen(view) {
        const current = valid(p, view);
        if (!live(p) || !current || current.noticeFor || !options.active() ||
            p.page?.views.some(v => v.appOnly && v !== current)) return;
        const tab = current.surface === 'tab';
        if (tab && (!p.fresh || !focused.has(p.id))) return;
        // Use only notices present when the visit settled. A new notice may
        // have arrived independently while the tab revision stayed constant.
        const reads = [current];
        if (tab) for (const notice of notices) {
          const item = valid(p, notice);
          if (item && targetOf(item, [current])) reads.push(item);
        }
        for (const item of reads) if (needsSeen(item)) p.seen.set(item.id, item.revision);
        void drain();
        if (tab) return () => {
          for (const item of reads) if (p.seen.get(item.id) === item.revision) p.seen.delete(item.id);
        };
      },
      consume(view) {
        const open = p.open;
        if (!live(p) || !open || open.id !== view.id || open.revision !== view.revision) return false;
        p.open = undefined;
        publish(p);
        return focused.has(p.id) && options.active() && open.until > Date.now() && !!valid(p, view);
      },
      approve: (view, enabled) => submit(p, view, { peer: p.id, action: 'approve', id: view.id, enabled }),
      setAppOnly: (view, enabled) => submit(p, view, { peer: p.id, action: 'appOnly', id: view.id, enabled }),
      invoke: (view, actionId, fields = {}, onFeedback) => submit(p, view, {
        peer: p.id, action: 'invoke', id: view.id, revision: view.revision,
        actionId, fields, requestId: options.uuid().toLowerCase(),
      }, onFeedback),
    };
  }

  function next(p: Peer) {
    return (p.edits.at(-1)?.seq ?? p.page?.ack ?? 0) + 1;
  }

  function edit(p: Peer, change: BotPreference) {
    // Retain the newest value for each key, in issue order. A late response
    // can acknowledge an older sequence but must not undo newer taps.
    p.edits = p.edits.filter(e => e.action !== change.action || (change.action === 'alerts' && change.id !== e.id));
    p.edits.push(change);
    save(p);
    publish(p);
    void drain();
  }

  function apply(p: Peer, result: unknown, publishNow = true) {
    const feedback = new Map<string, BotFeedback>();
    const page = snapshot(result, feedback);
    if (!page) throw new Error('Invalid bot response.');
    if (p.synced && p.page && (page.revision < p.page.revision || page.ack < p.page.ack)) return;
    p.synced = true;
    // A keyboard presentation is a one-shot response on the invoking device.
    // Restored snapshots and syncs on other devices never summon a keyboard.
    const intent = p.keyboard;
    if (intent && intent.until > Date.now() && options.active() && focused.has(p.id)) {
      const open = page.views.find(v => v.open && v.surface === 'keyboard' && v.private && v.approved &&
        v.botId === intent.bot && v.openRequestId === intent.requestId);
      if (open) {
        p.open = { id: open.id, revision: open.revision, until: intent.until };
        p.keyboard = undefined;
      }
    }
    restrict(p, page);
    const app = page.views.find(v => v.appOnly);
    if (p.receipts.size) {
      const active = options.active() && focused.has(p.id);
      for (const [id, request] of p.receipts) {
        const source = page.views.find(v => v.id === request.source && v.botId === request.bot && v.approved);
        if (!active || request.until <= Date.now() || !source ||
            (app && source !== app)) p.receipts.delete(id);
      }
      for (const view of page.views) {
        const receipt = feedback.get(view.id);
        if (!receipt || !view.approved || (p.group ? !view.private : view.botId !== p.id)) continue;
        const request = p.receipts.get(receipt.requestId);
        if (!request || request.bot !== view.botId ||
            (view.noticeFor && targetOf(view, page.views)?.id !== request.source)) continue;
        p.receipts.delete(receipt.requestId);
        request.deliver(receipt);
      }
    }
    // Do not release the transcript read gate on a first response that
    // predates a preference change already advertised on the mailbox.
    p.fresh = p.fresh || page.revision >= (revision ?? 0);
    p.retryAt = 0;
    p.error = undefined;
    for (const [id, rev] of p.seen) {
      if (!page.views.some(v => v.id === id && v.revision === rev && needsSeen(v) &&
          (!app || v === app || v.noticeFor))) p.seen.delete(id);
    }
    save(p);
    if (publishNow) publish(p);
    return true;
  }

  // A mailbox hint may arrive before the matching snapshot, or another
  // paired device may have changed which app is active during confirmation.
  function currentOffer(p: Peer, view: BotView, phase: 'authorize' | 'receipt') {
    if (!live(p) || !p.creator || !p.fresh || !p.page || p.page.views.some(v => v.appOnly && v.id !== view.id)) return;
    const offer = p.page.views.find(v => v.id === view.id && v.botId === view.botId && v.viewId === view.viewId);
    if (!offer?.supportsAppOnly || !offer.canApprove || offer.revision < view.revision) return;
    // Only a receipt can include a later repaint of the same app. Each
    // outgoing write still requires the exact offer the creator confirmed.
    if (phase === 'authorize' && (offer.revision !== view.revision || p.page.revision < (revision ?? 0))) return;
    return offer;
  }

  async function submit(p: Peer, view: BotView, command: BotCommand, onFeedback?: (result: BotFeedback) => void) {
    const current = valid(p, view, command.action === 'approve' || command.action === 'appOnly');
    if (!live(p) || !options.active() || !current) {
      throw new Error('This view has changed. Try again.');
    }
    const appOnly = p.page?.views.find(v => v.appOnly);
    if (command.action === 'appOnly' && (!currentOffer(p, view, 'authorize') || current.approved !== view.approved ||
        current.directAppOnly !== view.directAppOnly || !!current.appOnly === command.enabled)) {
      throw new Error('Check the latest group settings and try again.');
    }
    if (command.action === 'invoke' && (current.noticeFor || (appOnly && current !== appOnly))) {
      throw new Error('This group is using another view.');
    }
    if (p.pending) throw new Error('An action is already in progress.');
    // Leave room for the authenticated envelope under the 32 KiB frame limit.
    if (new TextEncoder().encode(JSON.stringify(command)).length > 32 * 1024 - 256) {
      throw new Error('Shorten your answers and try again.');
    }
    p.pending = view.id;
    p.error = undefined;
    if (command.action === 'invoke' && onFeedback && focused.has(p.id)) {
      // Only in-memory callbacks from this visit can consume feedback.
      if (p.receipts.size >= 32) p.receipts.delete(p.receipts.keys().next().value!);
      p.receipts.set(command.requestId, { bot: view.botId, source: view.id, until: Date.now() + 60_000, deliver: onFeedback });
    }
    if (command.action === 'invoke' && !appOnly && focused.has(p.id)) {
      p.keyboard = { bot: view.botId, requestId: command.requestId, until: Date.now() + 30_000 };
    }
    publish(p);
    let added = false;
    try {
      if (command.action === 'appOnly') {
        const { peer, id, enabled } = command;
        let action: BotCommand = command;
        if (!current.approved && current.directAppOnly) {
          action = { action: 'activateApp', peer, id, revision: current.revision };
        } else if (!current.approved) {
          // Node 1.1.11 has separate operations. Never roll back another
          // device's approval or continue on a changed tab, role or revision.
          const approval = await options.request({ action: 'approve', peer, id, enabled: true });
          if (!live(p) || !apply(p, approval, false)) throw new Error();
          const offered = currentOffer(p, view, 'receipt');
          if (offered?.appOnly) return;
          added = !!offered?.approved;
          if (!added || !options.active() || !currentOffer(p, view, 'authorize')) throw new Error();
        }
        const result = await options.request(action);
        if (!live(p)) throw new Error();
        apply(p, result, false);
        const updated = currentOffer(p, view, 'receipt');
        // Restore may return a temporary app to the pending list without
        // permanently adding a tab. Only activation requires approval.
        if (!updated || !!updated.appOnly !== enabled) throw new Error();
        return;
      }
      const result = await options.request(command);
      if (live(p)) apply(p, result);
    } catch {
      const message = added ? 'The tab was added. Check group settings to confirm App only.'
        : 'Couldn’t confirm the change. Check the latest update.';
      if (live(p)) {
        p.keyboard = undefined;
        if (command.action === 'invoke') p.receipts.delete(command.requestId);
        p.fresh = false;
        p.error = message;
      }
      throw new Error(message);
    } finally {
      if (live(p)) {
        p.pending = undefined;
        publish(p);
        void drain();
      }
    }
  }

  function job(p: Peer): BotCommand | undefined {
    if (revision === undefined || p.pending || p.retryAt > Date.now()) return;
    if (!p.fresh || !p.page || p.page.revision < revision) return { peer: p.id, action: 'sync' };
    if (p.edits.length) return { peer: p.id, ...p.edits[0] };
    for (const [id, revision] of p.seen) return { peer: p.id, action: 'seen', id, revision };
  }

  // Coalesce mailbox wakes while an exchange is pending. Limit automatic
  // requests to one at a time so typing, calls and sends keep their turn.
  async function drain() {
    if (busy) return;
    busy = true;
    try {
      while (options.current() && options.active()) {
        const p = [...peers.values()].find(candidate => job(candidate));
        if (!p) return;
        const command = job(p)!;
        // A rapidly changing dashboard must leave turns for other chats.
        peers.delete(p.id);
        peers.set(p.id, p);
        const sentAt = revision;
        try {
          const result = await options.request(command);
          if (!live(p)) continue;
          apply(p, result);
          if (('seq' in command && (p.page?.ack ?? 0) < command.seq) ||
              (command.action === 'seen' && p.seen.get(command.id) === command.revision) ||
              (command.action === 'sync' && revision === sentAt && job(p)?.action === 'sync')) {
            p.retryAt = Date.now() + 2000;
          }
        } catch (error) {
          if (!live(p)) continue;
          const status = (error as { status?: number })?.status;
          if (status === 401 || status === 403 || status === 404) {
            p.page = undefined;
            p.receipts.clear();
            p.edits = [];
            p.seen.clear();
            options.store.save(p.id);
          } else if (status === 400 || status === 409 || status === 422) {
            if ('seq' in command) p.edits = p.edits.filter(e => e.seq !== command.seq);
            if (command.action === 'seen') p.seen.delete(command.id);
            save(p);
          }
          p.retryAt = Date.now() + 2000;
          p.fresh = false;
          p.error = 'Couldn’t refresh this bot.';
          publish(p);
        }
      }
    } finally {
      busy = false;
    }
  }

  updateDirectory(options.directory, options.store.read());
  return {
    sync(version: number | undefined, directory: Person[]) {
      if (!options.current()) return;
      // The home node can restore a backup with an earlier revision. A late
      // pre-restore response must not revive a retired view or mark it read.
      if (revision !== undefined && count(version) && version < revision) {
        for (const p of peers.values()) options.store.save(p.id);
        peers.clear();
        publish();
      }
      revision = count(version) ? version : undefined;
      updateDirectory(revision === undefined ? [] : directory);
      void drain();
    },
  };
}
