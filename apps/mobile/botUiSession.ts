import type { Person } from './model';
import type { BotCommand, BotConversation, BotFeedback, BotPreference, BotUI, BotView } from './botUi';
import { isBotBlocks, isBotFeedback, isBotMenu } from './botBlock';
import { moveTile, previewMoves, sameTile } from './tileMoves';
import { createAppPackCache, packPin, type AppPackStore } from './appPackCache';

type Move = {
  key: string; source: BotView; button: NonNullable<ReturnType<typeof moveTile>>;
  onFeedback?: (result: BotFeedback) => void;
  timer?: ReturnType<typeof setTimeout>;
};
type Snapshot = { ok: true; revision: number; ack: number; selected: string | null; views: BotView[] };
type Local = { page?: Snapshot; edits: BotPreference[]; accessRevision?: string };
type Addition = {
  id: string; bot: string; viewId: string; input: string; actionId: string; field: string;
  grant?: string; value: string; command?: Extract<BotCommand, { action: 'invoke' }>; failed?: boolean;
};
type Peer = Local & {
  additions: Addition[];
  moves: Move[];
  submittingMove?: boolean;
  drafts: Map<string, string>;
  sending?: boolean;
  id: string;
  group: boolean;
  creator: boolean;
  /** Eligible bots in this chat, and whether they may address this member privately. */
  bots: Map<string, boolean>;
  /** A group app grant can change without removing its bot from the roster. */
  groupApps: Map<string, string>;
  groupOffers: Map<string, string>;
  visit?: { id: string; owner: object; until: number; local: boolean };
  localTab?: string;
  /** First live read may replace a higher cached cursor after a node restore. */
  synced?: boolean;
  packKeys?: Set<string>;
  fresh: boolean;
  seen: Map<string, number>;
  pending?: string;
  error?: string;
  retryAt: number;
  keyboard?: { bot: string; requestId: string; until: number };
  receipts: Map<string, { bot: string; source: string; existing: Set<string>; until: number; deliver: (result: BotFeedback) => void }>;
  open?: { id: string; revision: number; until: number };
  result?: BotConversation;
};

type Options = {
  account: string;
  directory: Person[];
  store: { read(): Map<string, string>; save(peer: string, value?: string): void; packs?: AppPackStore };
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
        (v.feedbackOnly !== undefined && (v.feedbackOnly !== true || v.surface !== 'keyboard' || !v.private || v.open || v.notify)) ||
        (v.instanceOf !== undefined && (typeof v.instanceOf !== 'string' || !v.instanceOf || v.instanceOf === v.viewId ||
          v.surface !== 'tab' || !v.approved || v.private)) ||
        (v.groupAppRevision !== undefined && (typeof v.groupAppRevision !== 'string' || !v.groupAppRevision ||
          v.surface !== 'tab' || !v.approved || v.private)) ||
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
        (v.alertAt !== undefined && !count(v.alertAt)) ||
        (v.interactedAt !== undefined && !count(v.interactedAt)) ||
        ((v.direct !== undefined || v.createdMs !== undefined) &&
          (v.direct !== true || v.surface !== 'message' || v.private || v.archive || v.noticeFor !== undefined ||
            !v.approved || !count(v.createdMs) || Math.floor(v.createdMs / 1000) !== v.created)) ||
        ![v.private, v.open, v.approved, v.canApprove, v.unread, v.notify, v.alerts].every(b => typeof b === 'boolean')) continue;
    ids.add(v.id);
    // Never expose an acknowledgement to persisted state or another window.
    const { feedback: receipt, menu, ...view } = v as BotView & { feedback?: unknown };
    delete view.packs;
    if (feedback && isBotFeedback(receipt)) feedback.set(v.id, receipt);
    // A newer control unsupported on this installation is never actionable.
    const supported = isBotBlocks(v.blocks, v.cursor) && (v.surface === 'tab' || v.blocks[0]?.type !== 'quickAdd');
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
  const result = new Map<string, Pick<Peer, 'bots' | 'groupApps' | 'groupOffers' | 'group' | 'creator' | 'accessRevision'>>();
  const blocked = new Set(directory.filter(p => p.bot?.blocked).map(p => p.id));
  for (const person of directory) {
    if (person.deleted || blocked.has(person.id)) continue;
    const accessRevision = person.group ? undefined : person.bot?.accessRevision;
    if (!person.group && (person.bot?.assigned !== true || typeof accessRevision !== 'string' || !accessRevision.trim())) continue;
    const members = person.group?.members ?? [person];
    const bots = members.filter(p => p.bot && !p.deleted && (p.bot.status === 'connected' || p.bot.status === 'offline'));
    const groupApps = new Map<string, string>();
    const groupOffers = new Map<string, string>();
    if (person.group?.creator === account) {
      for (const member of bots) {
        const app = member.bot?.groupApp;
        if (app?.enabled === false && app.revision && app.name && app.viewId && typeof app.description === 'string' &&
            member.bot?.posting?.grant && person.group.botAdditionRevision) groupOffers.set(member.id, app.viewId);
        if (app?.enabled === true && app.revision) groupApps.set(member.id, app.revision);
      }
    }
    if (bots.length) result.set(person.id, {
      bots: new Map(bots.map(p => [p.id, !p.bot?.blocked && !blocked.has(p.id)])),
      groupApps, groupOffers, group: !!person.group, creator: !!person.group && person.group.creator === account, accessRevision,
    });
  }
  return result;
}

// A legacy node reports the alert flags but not the event time. Remember
// creation time once observed, alongside this view in the paired cache.
// A replacement grant or a restored older snapshot starts with no history.
function sameActivityScope(old: BotView, view: BotView) {
  return old.id === view.id && old.botId === view.botId && old.viewId === view.viewId &&
    old.surface === view.surface && old.private === view.private && old.approved && view.approved && !old.archive && !view.archive &&
    old.groupAppRevision === view.groupAppRevision && old.instanceOf === view.instanceOf &&
    old.noticeFor === view.noticeFor && old.direct === view.direct && !!old.appOnly === !!view.appOnly &&
    old.created === view.created && old.createdMs === view.createdMs && old.revision <= view.revision;
}

function observedAlertAt(view: BotView, old: BotView | undefined, page: Snapshot, prior?: Snapshot) {
  if (view.alertAt !== undefined || !view.approved || view.archive || view.surface === 'keyboard' ||
      (view.private && !view.noticeFor)) return view.alertAt;
  if (old?.alertAt !== undefined && prior && prior.revision <= page.revision && prior.ack <= page.ack &&
      sameActivityScope(old, view)) {
    if (!view.noticeFor) return old.alertAt;
    const before = targetOf(old, prior.views);
    const after = targetOf(view, page.views);
    if (before && after && sameActivityScope(before, after)) return old.alertAt;
  }
  if (view.notify || view.unread) return view.createdMs ?? view.created * 1000;
}

// A DM block removes private replies but leaves the bot in the group.
// Apply to restored data as well as network responses before caching either.
function restrict(p: Peer, page: Snapshot) {
  page.views = page.views.filter(v => (v.groupAppRevision === undefined ||
    p.groupApps.get(v.botId) === v.groupAppRevision) && p.bots.has(v.botId) && (!v.private || p.bots.get(v.botId)) &&
    (!v.archive || p.id === v.botId) && (!p.group || p.creator || v.approved));
  const app = page.views.find(v => v.appOnly);
  const targets = app ? [app] : page.views.filter(v => v.surface === 'tab');
  page.views = page.views.filter(v => v.direct ? !app && !p.group && p.id === v.botId :
    !v.noticeFor || targetOf(v, targets));
  const previous = new Map(p.page?.views.map(v => [v.id, v]));
  page.views = page.views.map(v => {
    const old = previous.get(v.id);
    const alertAt = observedAlertAt(v, old, page, p.page);
    // Never accept a caller-supplied form key. Identical repaints preserve
    // input focus, but all actions and receipts use the latest revision.
    const unchanged = old && old.botId === v.botId && old.viewId === v.viewId && old.surface === v.surface &&
      old.private === v.private && old.approved === v.approved && !!old.appOnly === !!v.appOnly &&
      JSON.stringify(old.blocks) === JSON.stringify(v.blocks);
    return { ...v, ...(alertAt !== undefined && { alertAt }), canApprove: v.surface === 'tab' && v.canApprove && (p.group ? p.creator : !v.appOnly),
      contentVersion: unchanged ? old.contentVersion ?? old.revision : v.revision };
  });
  if (app) {
    p.open = undefined;
    p.keyboard = undefined;
  }
  p.edits = p.edits.filter(e => e.seq > page.ack && (e.id === null ||
    page.views.some(v => v.approved && !v.noticeFor && v.id === e.id && (e.action === 'alerts' || v.surface === 'tab'))));
  if (p.drafts.size) {
    const active = new Set(page.views.map(inputKey));
    for (const key of p.drafts.keys()) if (!active.has(key)) p.drafts.delete(key);
  }
  if (p.additions.length) {
    // A withdrawn list must not inherit failed edits when it returns.
    p.additions = p.additions.filter(item => page.views.some(v => v.id === item.id &&
      v.approved && v.botId === item.bot && v.viewId === item.viewId && v.groupAppRevision === item.grant));
  }
  if (app || (p.localTab && (!page.views.some(v => v.approved && v.id === p.localTab) ||
      page.selected !== p.page?.selected))) p.localTab = undefined;
  p.page = page;
}

function inputKey(view: BotView) {
  const block = view.blocks[0];
  if (view.surface === 'tab' && view.approved && block?.type === 'quickAdd') {
    return JSON.stringify([view.id, view.botId, view.viewId, view.groupAppRevision, block.id, block.actionId, block.field]);
  }
}

function valid(peer: Peer, view: BotView, admin = false) {
  return peer.page?.views.find(v => v.id === view.id && v.revision === view.revision &&
    v.botId === view.botId && v.viewId === view.viewId && v.surface === view.surface &&
    v.private === view.private && peer.bots.has(v.botId) && (admin ? v.canApprove : v.approved));
}

// One instance per authenticated mailbox. The only replayable writes are
// user preferences and visibility receipts. Never persist drafts or form data.
export function createBotUI(options: Options) {
  const packs = options.store.packs && createAppPackCache(options.store.packs, options.request);
  const peers = new Map<string, Peer>();
  const focused = new Map<string, object>();
  let revision: number | undefined;
  let busy = false;
  const live = (p: Peer) => options.current() && peers.get(p.id) === p;

  function retainPacks(p: Peer) {
    if (!packs) return;
    const keys = new Set<string>();
    for (const view of p.page?.views ?? []) {
      const pin = packPin(p.id, p.accessRevision, view);
      if (pin) keys.add(pin.key);
    }
    if (!p.packKeys || keys.size !== p.packKeys.size || [...keys].some(key => !p.packKeys!.has(key))) {
      packs.retain(p.id, keys);
      p.packKeys = keys;
    }
  }

  function loadPack(p: Peer, view?: BotView) {
    if (!packs || !view || !live(p) || !focused.has(p.id)) return;
    const pin = packPin(p.id, p.accessRevision, view);
    if (!pin) return;
    // View revisions can change during a fetch. Each chunk uses the latest
    // revision, but only for exactly the same approved scope and content.
    packs.ensure({
      ...pin,
      revision: p.page?.revision ?? 0,
      view: () => live(p) && focused.has(p.id) && !p.page?.views.some(v => v.appOnly && v.id !== view.id)
        ? p.page?.views.find(v => v.id === view.id && v.viewId === view.viewId &&
          packPin(p.id, p.accessRevision, v)?.key === pin.key) : undefined,
      online: () => p.fresh && options.active(),
      ready: () => publish(p),
    });
  }

  function focus(id: string) {
    const owner = {};
    peers.get(id)?.receipts.clear();
    focused.set(id, owner);
    const peer = peers.get(id);
    if (peer?.packKeys?.size) publish(peer);
    return () => {
      if (focused.get(id) !== owner) return;
      focused.delete(id);
      const p = peers.get(id);
      if (p && live(p)) {
        for (const v of p.page?.views ?? []) if (v.surface === 'tab' || v.noticeFor) p.seen.delete(v.id);
        p.receipts.clear();
        p.keyboard = undefined;
        p.open = undefined;
        p.visit = undefined;
        p.result = undefined;
      }
    };
  }

  function publish(changed?: Peer) {
    if (changed) changed.result = undefined;
    const results = new Map<string, BotConversation>();
    for (const p of peers.values()) results.set(p.id, p.result ??= conversation(p));
    options.publish({ focus, forPeer: id => results.get(id) });
    for (const id of focused.keys()) {
      const p = peers.get(id);
      if (p && (!changed || changed === p)) loadPack(p, p.result?.selected);
    }
  }

  function save(p: Peer) {
    // A private callback can repeat its text in the notification body.
    // Only the identity and badge state of a notice are useful offline.
    const page = p.page && { ...p.page, views: p.page.views.filter(v => !v.feedbackOnly).map(v => v.noticeFor
      ? { ...v, fallback: v.title, blocks: [{ type: 'text', text: v.title }] } : v) };
    options.store.save(p.id, JSON.stringify({ page, edits: p.edits, accessRevision: p.accessRevision }));
  }

  function updateDirectory(directory: Person[], cached?: Map<string, string>) {
    const allowed = targets(directory, options.account);
    let changed = false;
    for (const id of peers.keys()) {
      if (!allowed.has(id)) {
        dropMoves(peers.get(id)!);
        peers.delete(id);
        packs?.retain(id, new Set());
        options.store.save(id);
        changed = true;
      }
    }
    for (const [id, { bots, groupApps, groupOffers, group, creator, accessRevision }] of allowed) {
      const old = peers.get(id);
      if (old && old.accessRevision === accessRevision && old.group === group && old.creator === creator &&
          old.groupOffers.size === groupOffers.size && [...groupOffers].every(([key, id]) => old.groupOffers.get(key) === id) &&
          old.groupApps.size === groupApps.size && [...groupApps].every(([key, rev]) => old.groupApps.get(key) === rev) &&
          old.bots.size === bots.size && [...bots].every(([key, enabled]) => old.bots.get(key) === enabled)) continue;
      // A bot can be revoked and reassigned between two mailbox wakes. Fence
      // in-flight responses and discard prior reads, edits and cached views.
      if (old) dropMoves(old);
      const local = old ?? restore(cached?.get(id));
      const p: Peer = { id, bots, groupApps, groupOffers, group, creator, accessRevision, edits: [], fresh: false,
        drafts: new Map(), additions: [], moves: [], seen: new Map(), receipts: new Map(), retryAt: 0 };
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
      retainPacks(p);
      changed = true;
    }
    if (cached) for (const id of cached.keys()) if (!allowed.has(id)) options.store.save(id);
    if (changed || cached) publish();
  }

  function conversation(p: Peer): BotConversation {
    const visible = p.page?.views ?? [];
    const views = visible.filter(v => v.approved).map(v => {
      const alert = p.edits.find(e => e.action === 'alerts' && e.id === v.id);
      const key = p.moves.length && inputKey(v);
      const moves = key ? p.moves.filter(m => m.key === key).map(m => m.button) : [];
      const pin = packPin(p.id, p.accessRevision, v);
      const data = pin && focused.has(p.id) && packs?.lookup(pin);
      return { ...v, ...(data && { packs: data }), blocks: previewMoves(v.blocks, moves), alerts: alert?.action === 'alerts' ? alert.enabled : v.alerts,
        open: p.open?.id === v.id && p.open.revision === v.revision };
    });
    const appOnly = views.find(v => v.appOnly);
    const tabs = appOnly ? [appOnly] : views.filter(v => v.surface === 'tab');
    const notices = views.filter(v => v.noticeFor).map(v => ({
      ...v, alerts: targetOf(v, tabs)?.alerts ?? false,
    }));
    const pending = visible.filter(v => !v.approved && v.canApprove);
    const offered = (v: BotView) => !v.private && !appOnly && p.groupOffers.get(v.botId) === v.viewId;
    const visit = p.visit;
    const target = visit && tabs.find(t => t.id === visit.id && !t.private && !appOnly);
    const selection = p.edits.find(e => e.action === 'select');
    const selected = p.localTab ?? (selection ? selection.id : p.page?.selected);
    return {
      tabs, appOnly, selected: appOnly ?? tabs.find(v => v.id === selected),
      notices,
      messages: appOnly ? [] : views.filter(v => v.surface === 'message' && !v.noticeFor)
        .sort((a, b) => (a.createdMs ?? a.created * 1000) - (b.createdMs ?? b.created * 1000)),
      keyboards: appOnly ? [] : views.filter(v => v.surface === 'keyboard' && !v.feedbackOnly),
      approvals: pending.filter(v => !offered(v)),
      pendingGroupApps: pending.filter(offered),
      tabVisit: visit && target ? { view: target, local: visit.local, consume() {
        if (p.visit !== visit || !live(p) || p.pending || !valid(p, target)) return false;
        p.visit = undefined;
        return visit.owner === focused.get(p.id) && options.active() && visit.until > Date.now();
      } } : undefined,
      pending: p.submittingMove ? undefined : p.pending, loading: !p.fresh, error: p.error,
      loadPack: view => loadPack(p, view),
      select(tab, local) {
        if (!live(p) || !p.page || p.page.views.some(v => v.appOnly) ||
            (tab && (tab.surface !== 'tab' || !valid(p, tab)))) return;
        p.visit = undefined;
        p.receipts.clear();
        // Creating a sibling is a temporary navigation request from this
        // device. Only a person's explicit tab choice changes their account.
        p.localTab = local ? tab?.id : undefined;
        if (p.localTab) return publish(p);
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
      quickAdd: view => quickAdd(p, view),
      approve: (view, enabled) => submit(p, view, { peer: p.id, action: 'approve', id: view.id, enabled }),
      setAppOnly: (view, enabled) => submit(p, view, { peer: p.id, action: 'appOnly', id: view.id, enabled }),
      async invoke(view, actionId, fields = {}, onFeedback) {
        const current = valid(p, view);
        const key = current && inputKey(current);
        const button = current && key && !Object.keys(fields).length && moveTile(current.blocks, actionId);
        if (button && key && current) {
          if (!live(p) || !p.fresh || !options.active() || p.page?.views.some(v => v.appOnly && v !== current) ||
              (p.pending && !p.submittingMove)) throw new Error('This action is unavailable.');
          if (p.moves.some(m => m.key === key && m.button.actionId === actionId)) return;
          if (p.moves.length >= 32) throw new Error('Wait for the other changes to finish.');
          p.moves.push({ key, source: current, button, onFeedback });
          if (p.moves.length === 1 && !p.pending) void sendMove(p);
          else publish(p);
          return;
        }
        await submit(p, view, { peer: p.id, action: 'invoke', id: view.id, revision: view.revision,
          actionId, fields, requestId: options.uuid().toLowerCase() }, onFeedback);
      },
    };
  }

  function additionTarget(p: Peer, item: Addition) {
    return p.page?.views.find(v => {
      const b = v.blocks[0];
      return v.id === item.id && v.botId === item.bot && v.viewId === item.viewId && v.approved &&
        v.surface === 'tab' && v.groupAppRevision === item.grant && b?.type === 'quickAdd' &&
        b.id === item.input && b.actionId === item.actionId && b.field === item.field;
    });
  }

  // Only explicit submissions enter this in-memory queue. Each new
  // line uses the latest revision of the same input. An uncertain delivery
  // retains its entire original envelope for a deliberate, idempotent retry.
  function quickAdd(p: Peer, view: BotView) {
    const key = inputKey(view);
    const entries = p.additions.filter(entry => entry.id === view.id);
    const first = entries[0];
    function resume(discard: boolean) {
      if (!first?.failed || !live(p) || !p.additions.includes(first)) return;
      if (discard) p.additions.splice(p.additions.indexOf(first), 1);
      else first.failed = false;
      publish(p);
      void sendNext(p);
    }
    return {
      draft: key ? p.drafts.get(key) ?? '' : '',
      setDraft(value: string) {
        if (key && live(p) && p.page?.views.some(v => inputKey(v) === key)) {
          if (value) p.drafts.set(key, value);
          else p.drafts.delete(key);
        }
      },
      pending: entries.length,
      error: first?.failed ? 'Couldn’t confirm “' + first.value.slice(0, 64) + '”. Check the list before retrying.' : '',
      retry: () => resume(false), discard: () => resume(true),
      send(value: string) {
        const b = view.blocks[0];
        if (b?.type !== 'quickAdd' || !live(p) || !options.active() || !p.fresh || !value.trim() ||
            /\p{Cc}/u.test(value) || new TextEncoder().encode(value).length > 4096 ||
            p.additions.some(e => e.id === view.id && e.failed)) return false;
        const item: Addition = { id: view.id, bot: view.botId, viewId: view.viewId, input: b.id, field: b.field,
          actionId: b.actionId, grant: view.groupAppRevision, value };
        if (!additionTarget(p, item)) return false;
        p.additions.push(item);
        publish(p);
        void sendNext(p);
        return true;
      },
    };
  }

  // An invoke ACK means queued, not applied. Keep projecting until the
  // worker replaces that exact action, even across unrelated syncs.
  function moveTarget(p: Peer, move: Move) {
    const target = p.page?.views.find(v => inputKey(v) === move.key);
    if (target && sameActivityScope(move.source, target) && !p.page?.views.some(v => v.appOnly && v !== target) &&
        sameTile(move.button, moveTile(target.blocks, move.button.actionId))) return target;
  }

  function dropMoves(p: Peer) {
    for (const move of p.moves) clearTimeout(move.timer);
    p.moves = [];
  }

  // Serialize against authoritative revisions. Other tiles remain tappable
  // while we wait. A disconnected client never replays speculative taps.
  async function sendMove(p: Peer) {
    const move = p.moves[0];
    if (!move || move.timer !== undefined || !live(p) || p.pending) return;
    const target = moveTarget(p, move);
    if (!target || !options.active() || !p.fresh) {
      dropMoves(p);
      p.error = 'Couldn’t send changes. Check the latest update.';
      publish(p);
      return;
    }
    const requestId = options.uuid().toLowerCase();
    move.timer = setTimeout(() => {
      if (!live(p) || p.moves[0] !== move) return;
      dropMoves(p);
      p.receipts.delete(requestId);
      p.error = 'Couldn’t confirm changes. Check the latest update.';
      publish(p);
    }, 10_000);
    try {
      await submit(p, target, { peer: p.id, action: 'invoke', id: target.id, revision: target.revision,
        actionId: move.button.actionId, fields: {}, requestId }, feedback => {
        if (feedback.kind === 'error' && p.moves[0] === move) {
          clearTimeout(move.timer);
          p.moves.shift();
        }
        move.onFeedback?.(feedback);
      }, true);
    } catch {
      if (!live(p)) return;
      dropMoves(p);
      publish(p);
    }
  }

  async function sendNext(p: Peer) {
    if (!live(p) || p.pending || p.sending) return;
    p.sending = true;
    try {
      while (live(p) && !p.pending) {
        const blocked = new Set(p.additions.filter(e => e.failed).map(e => e.id));
        const item = p.additions.find(e => !blocked.has(e.id));
        if (!item) break;
        const target = additionTarget(p, item);
        if (!target || !p.fresh || !options.active()) {
          item.failed = true;
        } else {
          item.command ??= { peer: p.id, action: 'invoke', id: target.id, revision: target.revision,
            actionId: item.actionId, fields: { [item.field]: item.value }, requestId: options.uuid().toLowerCase() };
          try {
            await submit(p, target, item.command);
            const index = p.additions.indexOf(item);
            if (index >= 0) p.additions.splice(index, 1);
          } catch {
            item.failed = true;
          }
        }
        if (live(p)) publish(p);
      }
    } finally {
      p.sending = false;
    }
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
    retainPacks(p);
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
        // Only an in-memory receipt for this device and this instance
        // family can open an already published new list. Never replay it.
        const owner = focused.get(p.id);
        const source = page.views.find(v => v.id === request.source);
        if (owner && !app && receipt.selectViewId && source?.surface === 'tab' &&
            (p.group ? view.feedbackOnly : view.id === source.id)) {
          const target = page.views.find(v => v.botId === request.bot && !v.private && v.approved &&
            v.surface === 'tab' && v.viewId === receipt.selectViewId && v.instanceOf === (source.instanceOf ?? source.viewId) &&
            v.groupAppRevision === source.groupAppRevision && !request.existing.has(v.viewId));
          if (target) p.visit = { owner, id: target.id, local: true, until: Date.now() + 2000 };
        }
        request.deliver(receipt);
      }
    }
    if (p.moves.length) {
      p.moves = p.moves.filter(move => {
        if (moveTarget(p, move)) return true;
        clearTimeout(move.timer);
        return false;
      });
      if (p.moves.length && !p.pending) queueMicrotask(() => { void sendMove(p); });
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

  async function submit(p: Peer, view: BotView, command: BotCommand, onFeedback?: (result: BotFeedback) => void, moving = false) {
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
    const owner = focused.get(p.id);
    p.pending = view.id;
    p.submittingMove = moving;
    p.error = undefined;
    if (command.action === 'invoke' && onFeedback && focused.has(p.id)) {
      // Only in-memory callbacks from this visit can consume feedback.
      if (p.receipts.size >= 32) p.receipts.delete(p.receipts.keys().next().value!);
      const existing = new Set(p.page?.views.filter(v => v.botId === view.botId && v.surface === 'tab').map(v => v.viewId));
      p.receipts.set(command.requestId, { bot: view.botId, source: view.id, existing, until: Date.now() + 60_000, deliver: onFeedback });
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
      if (!live(p)) return;
      apply(p, result, false);
      if (command.action === 'approve' && command.enabled) {
        const tab = p.page?.views.find(v => v.id === view.id && v.botId === view.botId && v.viewId === view.viewId &&
          v.surface === 'tab' && v.approved && !v.private);
        if (!tab) throw new Error();
        if (owner && owner === focused.get(p.id) && options.active()) {
          p.visit = { owner, id: tab.id, local: false, until: Date.now() + 2000 };
        }
      }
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
        p.submittingMove = false;
        if (!p.fresh) dropMoves(p);
        publish(p);
        void sendMove(p);
        void sendNext(p);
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
            retainPacks(p);
            p.drafts.clear();
            p.additions = [];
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
          dropMoves(p);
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
        for (const p of peers.values()) {
          options.store.save(p.id);
          packs?.retain(p.id, new Set());
          dropMoves(p);
        }
        peers.clear();
        publish();
      }
      revision = count(version) ? version : undefined;
      updateDirectory(revision === undefined ? [] : directory);
      for (const id of focused.keys()) {
        const p = peers.get(id);
        if (p?.fresh && p.page?.revision === revision) loadPack(p, p.result?.selected);
      }
      void drain();
    },
  };
}
