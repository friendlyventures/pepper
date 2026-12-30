import type { CallActions, CallRecord, LiveCall } from './calling';
import type { VoiceEngine } from './callSession';
import type { Person } from './model';

type Edge = {
  id: string; peer: string; role: 'caller' | 'answerer'; ready: boolean;
  signal: { generation: number; data: string; expiresAt: number } | null;
};
type Room = {
  id: string; group: string; starter: string; startedAt: number; expiresAt: number;
  state: 'invited' | 'waiting' | 'joining' | 'connected';
  members: string[]; joining: string[]; edges: Edge[];
};
type Entry = {
  seq: number; id: string; group: string; starter: string; startedAt: number;
  joinedAt: number | null; endedAt: number;
  outcome: 'completed' | 'declined' | 'canceled' | 'missed' | 'interrupted';
};
export type GroupCallPage = {
  version: 1; callsRevision: number; seen: number; missed: number; eligible?: string | null; active: Room | null; history: Entry[]; more: boolean;
};
type Command =
  | { op: 'sync'; probe?: string; after?: number }
  | { op: 'seen'; through: number }
  | { op: 'start'; id: string; group: string }
  | { op: 'join' | 'leave'; id: string }
  | ({ id: string; peer: string; edge: string } & (
    | { op: 'signal'; generation: number; data: string }
    | { op: 'ready'; generation: number; peerGeneration: number }
    | { op: 'failed' }
  ));
export type GroupCallRequest = { action: 'group' } & Command;

type GroupAudio = {
  groupVoiceSupported: boolean;
  groupOpen(id: string): Promise<boolean>;
  groupLease(id: string, budget: number): Promise<boolean>;
  groupOffer(id: string, slot: number, edge: string, caller: boolean): Promise<string>;
  groupConnect(id: string, slot: number, edge: string, offer: string): Promise<boolean>;
  groupAdmit(id: string, first: string, second: string, muted: boolean): Promise<boolean>;
  groupRevoke(id: string, slot: number, edge: string): Promise<boolean>;
  groupAlive(id: string, slot: number, edge: string): Promise<boolean>;
  groupMute(id: string, muted: boolean): Promise<boolean>;
  groupClose(id: string): Promise<boolean>;
};
type Leg = {
  slot: number; id: string; peer: string; state: 'opening' | 'offered' | 'connecting' | 'connected' | 'failed';
  checking?: boolean;
};
type Attempt = {
  id: string; group: string; roster: string[]; legs: Map<string, Leg>; lease: number;
  picking?: boolean; readingRoute?: symbol;
  preparing?: boolean; opened?: boolean; admitted?: string; waitingPermission?: boolean;
};
type Options = {
  engine: VoiceEngine & Partial<GroupAudio>;
  self: string;
  roster(group: string): Person[] | undefined;
  supported(): boolean;
  request(command: GroupCallRequest): Promise<GroupCallPage>;
};
type Direct = typeof import('./callSession').createCalls;
type Binding = Parameters<Direct>[0];

function supported(engine: Options['engine']): engine is VoiceEngine & GroupAudio {
  return engine.groupVoiceSupported === true && (['groupOpen', 'groupLease', 'groupOffer',
    'groupConnect', 'groupAdmit', 'groupRevoke', 'groupAlive', 'groupMute', 'groupClose'] as const)
    .every(key => typeof engine[key] === 'function');
}

// Foreground only. A room has its own capability lease. It cannot turn a
// one-to-one call into a conference or grant an invitation microphone access.
export function withGroupCalls(create: Direct, binding: Binding, options: Options): ReturnType<Direct> {
  if (!supported(options.engine)) return create(binding);
  const engine = options.engine;
  const { self } = options;
  let base: CallActions | undefined;
  let live: LiveCall | undefined;
  let room: Room | undefined;
  let attempt: Attempt | undefined;
  let eligible: string | undefined;
  let synced = 0, cursor = 0, next = 0;
  let history: CallRecord[] = [];
  let missed = 0, seen = 0, pendingSeen = 0;
  let disposed = false, away = false, syncing = false, dirty = false;
  let closing: string | undefined;
  let lastInvite: string | undefined;
  let ringing: string | undefined;
  let revision: number | undefined;
  let chain = Promise.resolve();
  const watched = new Map<object, string>();
  const probe = () => Array.from(watched.values()).at(-1);
  const busy = () => !!(attempt || live || closing);
  function roster(group: string) {
    const list = options.roster(group);
    if (!list || list.length !== 3 || !list.some(m => m.id === self) ||
        list.some(m => !m.id || m.deleted || m.bot || m.saved || m.group) ||
        new Set(list.map(m => m.id)).size !== 3) return;
    return [...list].sort((a, b) => a.id.localeCompare(b.id));
  }
  const valid = (a: Attempt) => !disposed && !away && attempt === a && options.supported() &&
    !!roster(a.group)?.every((p, i) => p.id === a.roster[i]);
  const tracked = (a: Attempt, leg: Leg) => valid(a) && a.legs.get(leg.id) === leg;
  const allowed = (group: string) => !disposed && !away && options.supported() &&
    !base?.busy && !busy() && eligible === group && performance.now() < synced + 45000 && !!roster(group);
  function observe(id: string) {
    if (!id.startsWith('group:')) return base?.observe?.(id) ?? (() => {});
    const key = {};
    watched.set(key, id);
    if (eligible !== id) sync();
    return () => { watched.delete(key); };
  }
  function hasOutput(a: Attempt) {
    return valid(a) && !!a.admitted && a.lease > performance.now() &&
      live?.id === a.id && live.phase === 'active';
  }

  function readOutput(a: Attempt) {
    if (!engine.voiceAudioRoute || a.picking || a.readingRoute || !hasOutput(a)) return;
    const token = a.readingRoute = Symbol();
    void engine.voiceAudioRoute(a.id).catch(() => 'other').then(value => {
      if (a.readingRoute !== token) return;
      a.readingRoute = undefined;
      if (!live || !hasOutput(a)) return;
      const audioRoute = value === 'speaker' || value === 'receiver' || value === 'bluetooth' ||
        value === 'wired' ? value : 'other';
      if (live.audioRoute === audioRoute) return;
      live = { ...live, audioRoute };
      emit();
    });
  }

  function chooseOutput(a: Attempt, id: string) {
    if (!engine.voiceChooseAudioRoute || id !== a.id || a.picking || !hasOutput(a)) return;
    a.picking = true;
    a.readingRoute = undefined;
    void engine.voiceChooseAudioRoute(id).catch(() => false).then(() => {
      a.picking = false;
      readOutput(a);
    });
  }

  function emit() {
    if (disposed || !base) return;
    if (base.historyOpen && missed > 0 && cursor > Math.max(seen, pendingSeen) && !away && options.supported()) {
      pendingSeen = cursor;
      post({ op: 'seen', through: cursor });
    }
    const active = live;
    const owner = attempt;
    const chooser = owner && engine.voiceChooseAudioRoute && hasOutput(owner)
      ? (id: string) => chooseOutput(owner, id) : undefined;
    const groupBusy = busy();
    binding.publish({
      ...base, observe, canGroupCall: allowed, missed: base.missed + missed,
      busy: base.busy || groupBusy, audioClaimed: base.audioClaimed || !!attempt?.preparing,
      current: active ?? base.current,
      chooseAudioRoute: active ? chooser : base.chooseAudioRoute,
      history: [...history, ...base.history].sort((a, b) => b.startedAt - a.startedAt).slice(0, 100),
      canCall: (peer, kind) => !busy() && !!base?.canCall(peer, kind),
      startScreen: base.startScreen ? peer => {
        if (!disposed && !away && !busy()) base?.startScreen?.(peer);
      } : undefined,
      start(peer, kind) {
        if (peer.startsWith('group:')) {
          if (kind === 'voice' && allowed(peer)) request(peer);
        } else if (!busy()) base?.start(peer, kind);
      },
      answer(id, kind) {
        if (active?.id === id && live === active && live.phase === 'incoming' && kind === 'voice' && !attempt)
          request(live.peer, id);
        else if (!busy()) base?.answer(id, kind);
      },
      end(id) {
        if (live?.id === id) leave(id);
        else if (!busy()) base?.end(id);
      },
      minimize(id, minimized) {
        if (live?.id !== id) return base?.minimize(id, minimized);
        live = { ...live, minimized };
        emit();
      },
      mute(id, muted) {
        if (live?.id !== id) return base?.mute(id, muted);
        const a = attempt;
        if (!a || !valid(a)) return;
        live = { ...live, muted };
        emit();
        if (a.opened) void engine.groupMute(id, muted).catch(() => false).then(ok => {
          if (!ok && valid(a)) leave(id);
        });
      },
    });
  }
  function silence() {
    if (ringing) void engine.voiceTone?.(ringing, 'stop').catch(() => false);
    ringing = undefined;
  }
  function clear() {
    silence();
    const a = attempt;
    attempt = live = room = undefined;
    if (a) void engine.groupClose(a.id).catch(() => {});
  }
  function leave(id: string) {
    if (closing || disposed) return;
    clear();
    closing = id;
    emit();
    post({ op: 'leave', id });
  }
  function request(group: string, incoming?: string) {
    const people = roster(group);
    if (disposed || away || !people || !options.supported() || base?.busy || attempt || closing) return;
    const a: Attempt = { group, id: incoming ?? binding.uuid(), roster: people.map(p => p.id),
      lease: 0, legs: new Map(), waitingPermission: true };
    silence();
    attempt = a;
    emit();
    void begin(a, !!incoming);
  }
  async function begin(a: Attempt, incoming: boolean) {
    const deadline = Date.now() + 30000;
    const fresh = () => valid(a) && !base?.busy && Date.now() < deadline && (incoming
      ? room?.id === a.id && room.state === 'invited' && room.expiresAt > Date.now()
      : !room && eligible === a.group && performance.now() < synced + 45000);
    function cancel() {
      if (attempt !== a) return;
      attempt = undefined;
      if (incoming && room && room.expiresAt <= Date.now()) clear();
      emit();
    }
    try {
      if (!fresh()) return cancel();
      const ok = await engine.voicePermission();
      if (attempt !== a) return;
      a.waitingPermission = false;
      if (!ok || !fresh()) return cancel();
      a.preparing = true;
      emit();
      await binding.prepareAudio?.();
      if (!fresh()) return cancel();
      if (!await engine.groupOpen(a.id)) throw Error();
      if (!fresh()) {
        void engine.groupClose(a.id).catch(() => {});
        return cancel();
      }
      a.opened = true;
      live = { id: a.id, peer: a.group, phase: 'connecting', muted: false, minimized: false,
        kind: 'voice', room: room ?? { starter: self, members: [], joining: [self] } };
      emit();
      post(incoming ? { op: 'join', id: a.id } : { op: 'start', group: a.group, id: a.id }, fresh);
    } catch {
      if (attempt !== a) return;
      clear();
      emit();
      binding.failed('Could not prepare group call audio.');
    }
  }

  function failed(a: Attempt, leg: Leg) {
    if (!tracked(a, leg) || leg.state === 'failed') return;
    leg.state = 'failed';
    void engine.groupRevoke(a.id, leg.slot, leg.id).catch(() => {});
    post({ op: 'failed', id: a.id, edge: leg.id, peer: leg.peer });
  }
  async function negotiate(a: Attempt, leg: Leg, edge: Edge) {
    try {
      if (leg.state === 'opening') {
        const offer = await engine.groupOffer(a.id, leg.slot, leg.id, edge.role === 'caller');
        if (!tracked(a, leg)) return;
        if (!offer) throw Error();
        leg.state = 'offered';
        post({ op: 'signal', id: a.id, peer: leg.peer, edge: leg.id, generation: 1, data: offer });
        return;
      }
      if (leg.state !== 'offered' || !edge.signal) return;
      leg.state = 'connecting';
      const signal = edge.signal;
      if (signal.generation !== 1 || !signal.data || signal.data.length > 1024 ||
          !await engine.groupConnect(a.id, leg.slot, leg.id, signal.data)) throw Error();
      if (!tracked(a, leg)) return;
      leg.state = 'connected';
      post({ op: 'ready', id: a.id, peer: leg.peer, edge: leg.id, generation: 1, peerGeneration: signal.generation });
    } catch { failed(a, leg); }
  }

  async function reconcile(a: Attempt, r: Room, sent: number, renewal: boolean) {
    if (!valid(a) || a.group !== r.group || a.id !== r.id || !a.opened) throw Error();
    // Each offer starts same-socket address discovery. An invitation or a
    // waiting seat alone never authorizes a network probe for another member.
    if (r.edges.length && r.state !== 'joining' && r.state !== 'connected') throw Error();
    const activeIds = [...r.members, ...r.joining];
    if (activeIds.length > 3 || new Set(activeIds).size !== activeIds.length ||
        activeIds.some(id => !a.roster.includes(id)) || !activeIds.includes(self) ||
        r.edges.some(edge => !activeIds.includes(edge.peer))) throw Error();
    if (renewal) {
      a.lease = sent + 45000;
      const left = Math.floor(a.lease - performance.now());
      if (left <= 0 || !await engine.groupLease(a.id, left)) throw Error();
    }
    if (!valid(a) || a.lease <= performance.now()) throw Error();
    const edges = r.edges;
    if (edges.length > 2 || new Set(edges.map(e => e.id)).size !== edges.length ||
        new Set(edges.map(e => e.peer)).size !== edges.length ||
        edges.some(e => !a.roster.includes(e.peer) || e.peer === self || !e.id ||
          (e.role !== 'caller' && e.role !== 'answerer'))) throw Error();
    for (const [id, leg] of a.legs) {
      if (edges.some(e => e.id === id && e.peer === leg.peer)) continue;
      a.legs.delete(id);
      if (leg.state !== 'failed' && !await engine.groupRevoke(a.id, leg.slot, id)) throw Error();
      if (!valid(a)) return;
    }
    // Admit the original pair before opening a third pending leg. A later
    // participant never hears anything until both new edges are confirmed.
    if (r.state === 'connected') {
      const selected = ['', ''];
      if (!r.members.includes(self) || r.members.length < 2 || r.members.length > 3) throw Error();
      for (const peer of r.members.filter(p => p !== self)) {
        const edge = edges.find(e => e.peer === peer);
        const leg = edge && a.legs.get(edge.id);
        if (!edge?.ready || leg?.state !== 'connected') throw Error();
        selected[leg.slot - 1] = edge.id;
      }
      const key = selected.join('/');
      if (a.admitted !== key) {
        if (!await engine.groupAdmit(a.id, selected[0], selected[1], !!live?.muted)) throw Error();
        if (!valid(a)) return;
        a.admitted = key;
      }
    }
    for (const edge of edges) {
      const prior = a.legs.get(edge.id);
      if (prior) {
        if (prior.state === 'offered') void negotiate(a, prior, edge);
        continue;
      }
      const slot = Array.from(a.legs.values()).some(l => l.slot === 1) ? 2 : 1;
      const leg: Leg = { slot, id: edge.id, peer: edge.peer, state: 'opening' };
      a.legs.set(leg.id, leg);
      void negotiate(a, leg, edge);
    }
  }

  async function receive(page: GroupCallPage, command: Command, sent: number) {
    if (disposed || away || !options.supported()) return;
    if (page.version !== 1 || !Array.isArray(page.history)) throw Error();
    if (command.op === 'sync') {
      synced = sent;
      eligible = page.eligible ?? undefined;
    }
    if (Number.isSafeInteger(page.missed) && Number.isSafeInteger(page.seen) && page.seen >= seen) {
      missed = Math.max(0, page.missed);
      seen = page.seen;
      if (command.op === 'sync' && pendingSeen > seen) pendingSeen = seen;
    }
    if (page.history.length) {
      const items = new Map(history.map(item => [item.id, item]));
      for (const row of page.history) {
        cursor = Math.max(cursor, row.seq);
        items.set(row.id, {
          id: row.id, peer: row.group, incoming: row.starter !== self, kind: 'voice',
          startedAt: row.startedAt, durationMs: row.joinedAt ? Math.max(0, row.endedAt - row.joinedAt) : 0,
          outcome: row.outcome === 'canceled' ? 'cancelled' : row.outcome === 'interrupted' ? 'failed' : row.outcome,
        });
      }
      history = [...items.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 100);
      if (page.more && command.op === 'sync' && command.after !== undefined) { cursor = 0; dirty = true; }
    }
    const r = page.active;
    if (!r || (r.state === 'invited' && r.expiresAt <= Date.now())) {
      if (room || (attempt && (attempt.lease || (command.op !== 'sync' && command.op !== 'seen')))) clear();
      return;
    }
    if (closing || base?.busy) return;
    if (!roster(r.group)) { clear(); return; }
    if (room && r.id !== room.id) clear();
    const a = attempt;
    if (r.state !== 'invited') {
      // Only the device which explicitly opened and joined may send.
      if (!a || !a.opened || r.id !== a.id) return;
      if (command.op === 'sync') await reconcile(a, r, sent, true);
      else if (!a.lease) { sync(); return; }
      else await reconcile(a, r, sent, false);
      if (!valid(a)) return;
    } else if (a?.opened) return;
    // Only an authenticated invitation may ring. Never restart on a sync,
    // foreground return or a denied Join, even if the native sound was quiet.
    if (r.state === 'invited' && !a && r.id !== lastInvite && Number.isSafeInteger(r.expiresAt)) {
      lastInvite = ringing = r.id;
      if (engine.voiceRing) void engine.voiceRing(r.id, r.expiresAt).catch(() => false);
      else void engine.voiceTone?.(r.id, 'incoming').catch(() => false);
    }
    room = r;
    const connected = r.state === 'connected';
    live = {
      peer: r.group, id: r.id, kind: 'voice',
      phase: r.state === 'invited' ? 'incoming' : connected ? 'active' : r.state === 'waiting' ? 'ringing' : 'connecting',
      muted: live?.muted ?? false, minimized: live?.minimized ?? false,
      room: { starter: r.starter, joining: r.joining, members: r.members },
      ...(connected ? {
        audioRoute: live?.id === r.id ? live.audioRoute : undefined,
        route: 'direct', connectedAt: live?.connectedAt ?? Date.now(),
      } : {}),
    };
    if (connected && a && !live.audioRoute) readOutput(a);
  }

  function post(command: Command, fresh?: () => boolean) {
    chain = chain.then(async () => {
      try {
        if (disposed || away || !options.supported()) return;
        if ('edge' in command && (attempt?.id !== command.id || !valid(attempt) ||
            attempt.lease <= performance.now() || attempt.legs.get(command.edge)?.peer !== command.peer)) return;
        if (command.op === 'join' || command.op === 'start') {
          if (attempt?.id !== command.id) return;
          // A previous sync may have held the queue throughout the prompt.
          if (!fresh?.()) { clear(); sync(); return; }
        }
        if (command.op === 'sync' && (live || base?.busy)) delete command.probe;
        const sent = performance.now();
        const page = await options.request({ action: 'group', ...command });
        try {
          await receive(page, command, sent);
        } catch {
          if (attempt) leave(attempt.id);
          else clear();
        }
      } catch {
        if (disposed || away || !options.supported() ||
            ('id' in command && command.op !== 'leave' && attempt?.id !== command.id)) return;
        eligible = undefined;
        if (command.op === 'sync') {
          next = performance.now() + 3000;
          if (live?.phase === 'incoming' || (attempt?.opened && !attempt.lease)) {
            if (attempt?.opened) leave(attempt.id);
            else clear();
          }
        } else if (command.op === 'seen') {
          // Retry only after a successful refresh, never spin on a failed mark.
          next = performance.now() + 3000;
        } else if (command.op !== 'leave') {
          if ('edge' in command) {
            const leg = attempt?.legs.get(command.edge);
            if (attempt && leg && command.op !== 'failed') failed(attempt, leg);
            sync();
          } else {
            leave(command.id);
            binding.failed('This group call is unavailable.');
          }
        }
      } finally {
        if (command.op === 'leave') { closing = undefined; sync(); }
        if (command.op === 'sync') {
          syncing = false;
          if (dirty) sync();
        }
        emit();
      }
    });
  }
  function sync() {
    if (disposed || away || !options.supported() || base?.busy) return;
    if (syncing) { dirty = true; return; }
    syncing = true;
    dirty = false;
    next = performance.now() + (live ? 10000 : 15000);
    post({ op: 'sync', probe: !live && !closing ? attempt?.group ?? probe() : undefined, after: cursor || undefined });
  }
  const direct = create({ ...binding, publish(actions) {
    base = actions;
    if (!base) {
      silence();
      return binding.publish(undefined);
    }
    if (!options.supported() || base.busy) {
      if (busy()) clear();
      eligible = undefined;
    } else if (performance.now() >= next) sync();
    emit();
  } });
  return {
    ...direct,
    wake(value, force = false) {
      direct.wake(value, force);
      if (force || value !== revision || performance.now() >= next) sync();
      revision = value;
    },
    tick() {
      direct.tick();
      if (disposed || away) return;
      if (live?.phase === 'incoming' && room && room.expiresAt <= Date.now()) {
        // The invitation has already expired. Closing locally isn't a decline.
        clear();
        emit();
        sync();
        return;
      }
      if (live && (!roster(live.peer) || !options.supported() ||
          (live.phase === 'incoming' && performance.now() >= synced + 30000))) return leave(live.id);
      const a = attempt;
      if (a && (!valid(a) || (a.lease && performance.now() >= a.lease))) return leave(a.id);
      if (performance.now() >= next) sync();
      if (!a) return;
      readOutput(a);
      for (const leg of a.legs.values()) {
        if (leg.state !== 'connected' || leg.checking) continue;
        leg.checking = true;
        void engine.groupAlive(a.id, leg.slot, leg.id).catch(() => false).then(ok => {
          leg.checking = false;
          if (!ok) failed(a, leg);
        });
      }
    },
    background() {
      away = true;
      if (busy()) {
        // Notify the node immediately. Its lease also expires independently
        // if the OS suspends networking before the leave reaches the server.
        if (attempt?.opened) void options.request({ action: 'group', op: 'leave', id: attempt.id }).catch(() => {});
        clear();
        return false;
      }
      return direct.background();
    },
    foreground() { away = false; direct.foreground(); sync(); },
    pauseForPermission: () => !!attempt?.waitingPermission || direct.pauseForPermission(),
    dispose() {
      disposed = true;
      clear();
      watched.clear();
      direct.dispose();
    },
  };
}
