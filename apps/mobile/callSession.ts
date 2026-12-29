import type { CallActions, CallRecord, LiveCall } from './calling';

export type CallCommand =
  | { action: 'sync'; probe?: string; after?: number }
  | { action: 'seen'; through: number }
  | { action: 'invite'; id: string; peer: string }
  | { action: 'accept' | 'decline' | 'cancel' | 'end'; id: string }
  | { action: 'signal'; id: string; generation: number; data: string };

export type Observation = { action: 'observe' | 'observation'; id: string; endpoint: string; generation: number };
export type ObservationReply = { version: 1; owner: string; addresses?: string[]; ttlMs?: number; endpoint?: string; address?: string | null };

type Party = { id: string; peer: string; direction: 'incoming' | 'outgoing'; startedAt: number; answeredAt: number | null };
type Active = Party & { state: 'ringing' | 'connected'; expiresAt: number; signal: null | { generation: number; data: string } };
export type CallPage = {
  version: 1;
  callsRevision?: number;
  callsObservation?: number;
  callsHome?: number;
  more?: boolean;
  peers: string[];
  active: Active | null;
  history: (Party & { seq: number; endedAt: number; outcome: 'completed' | 'missed' | 'declined' | 'canceled' | 'interrupted' })[];
  missed: number;
  seen: number;
};

// The native module owns capture, codecs, playout and the isolated media endpoint.
// No raw frames, paths or remote addresses go into the mailbox database.
export type VoiceEngine = {
  voiceSupported?: boolean;
  voicePermission(): Promise<boolean>;
  voiceOpen(id: string, caller: boolean): Promise<string>;
  voiceConnect(id: string, remoteOffer: string, muted: boolean): Promise<boolean>;
  voiceHome?(id: string, command: string): Promise<string>;
  voiceProbe?(id: string, paired: string, home: string): Promise<boolean>;
  voiceConfirm?(id: string, paired: string, report: string): Promise<string>;
  voiceConnectObserved?(id: string, remoteOffer: string, muted: boolean): Promise<boolean>;
  voiceMute(id: string, muted: boolean): Promise<boolean>;
  voiceAlive(id: string): Promise<boolean>;
  voiceClose(id: string): Promise<void>;
};

export function hasVoiceEngine(engine: Partial<VoiceEngine> | undefined): engine is VoiceEngine {
  return !!engine && engine.voiceSupported !== false && (['voicePermission', 'voiceOpen', 'voiceConnect', 'voiceMute', 'voiceAlive', 'voiceClose'] as const)
    .every(method => typeof engine[method] === 'function');
}

type HomeTrials = typeof import('./callHomes').startHomeTrials;
type Binding = {
  request(command: CallCommand): Promise<CallPage>;
  ownerURL?: string;
  homes?(trial: Omit<Parameters<HomeTrials>[0], 'self' | 'request'>): ReturnType<HomeTrials>;
  observation?(command: Observation): Promise<ObservationReply>;
  engine: VoiceEngine;
  approved(peer: string): boolean;
  uuid(): string;
  prepareAudio?(): Promise<void>;
  acknowledgePrivacy?(): void;
  publish(actions: CallActions | undefined): void;
  failed(message: string): void;
};
type Retry = { generation: number; at: number; sent: boolean; dialing: boolean; revoked?: boolean };
type Attempt = {
  retry?: Retry;
  id: string; peer: string; caller: boolean;
  homes?: ReturnType<HomeTrials>;
  observed?: boolean;
  queryingRoute?: boolean;
  lostAt?: number; opening?: boolean; local?: string; connected?: boolean; connecting?: boolean; startedAt: number;
};

function recent(page: CallPage): CallRecord[] {
  return page.history.slice().reverse().map(row => ({
    id: row.id, peer: row.peer, kind: 'voice', incoming: row.direction === 'incoming',
    startedAt: row.startedAt,
    durationMs: row.answeredAt === null ? 0 : Math.max(0, row.endedAt - row.answeredAt),
    outcome: row.outcome === 'canceled' ? 'cancelled' : row.outcome === 'interrupted' ? 'failed' : row.outcome,
  }));
}

// One instance per signed-in device. Commands are ordered independently of
// message sends. Never infer permission to open the microphone from a snapshot.
export function createCalls(binding: Binding) {
  const { engine, approved } = binding;
  let disposed = false;
  let snapshot: CallPage | undefined;
  let attempt: Attempt | undefined;
  let current: LiveCall | undefined;
  let history: CallRecord[] = [];
  let historyOpen = false;
  let permission: { preparing: boolean } | undefined;
  let privacy: CallActions['privacy'];
  let acknowledge = binding.acknowledgePrivacy;
  let resumePermission: (() => void) | undefined;
  let foreground: Promise<void> | undefined;
  let paused = false;
  let syncing = false;
  let dirty = false;
  let reloadHistory = false;
  let pendingSeen = 0;
  let closing: Extract<CallCommand, { id: string }> | undefined;
  let consentPending = false;
  let chain = Promise.resolve();
  let nextSync = 0;
  let revision: number | undefined;
  let checking = false;
  let renewedAt = 0;
  const observed = new Map<object, string>();
  const foregroundPeer = () => Array.from(observed.values()).at(-1);

  function observe(peer: string) {
    const key = {};
    const previous = foregroundPeer();
    if (!disposed && approved(peer)) {
      observed.set(key, peer);
      if (peer !== previous && !current) sync();
    }
    return () => { observed.delete(key); };
  }

  const valid = (a: Attempt) => !disposed && attempt === a && approved(a.peer);
  const available = (peer: string) => !disposed && !closing && !current &&
    !attempt && Date.now() - renewedAt < 45000 && !!snapshot?.peers.includes(peer) && approved(peer);

  const canStart = (peer: string) => !privacy && !permission && available(peer);

  function closeMedia() {
    const last = attempt;
    attempt = undefined;
    consentPending = false;
    last?.homes?.stop();
    if (last?.opening) void engine.voiceClose(last.id).catch(() => {});
  }

  function emit() {
    if (disposed || !snapshot) return;
    const actions: CallActions = {
      observe, video: false, audioClaimed: !!(attempt || permission?.preparing),
      current, history, historyOpen, missed: snapshot.missed,
      privacy,
      busy: !!(current || privacy || permission || attempt || closing),
      canCall: (peer, kind) => kind === 'voice' && canStart(peer),
      start(peer, kind) {
        if (kind === 'voice' && canStart(peer)) begin(peer);
      },
      answer(id, kind) {
        if (kind === 'voice' && current?.id === id && current.phase === 'incoming' && !privacy && !permission && !attempt)
          begin(current.peer, id);
      },
      end,
      mute(id, muted) {
        const a = attempt;
        if (!a || !valid(a) || current?.id !== id || a.id !== id || current.muted === muted) return;
        if (!a.connected) {
          current = { ...current, muted };
          emit();
          return;
        }
        void engine.voiceMute(id, muted).then(ok => {
          if (!valid(a) || current?.id !== id) return;
          if (!ok) return fail(a);
          current = { ...current, muted };
          emit();
        }, () => fail(a));
      },
      minimize(id, minimized) {
        if (!disposed && current?.id === id) {
          current = { ...current, minimized };
          emit();
        }
      },
      openHistory() {
        if (disposed) return;
        historyOpen = true;
        emit();
        markSeen();
      },
      closeHistory() { if (!disposed) { historyOpen = false; emit(); } },
    };
    binding.publish(actions);
  }

  function markSeen() {
    const seq = snapshot?.history.at(-1)?.seq;
    if (historyOpen && seq && snapshot?.missed && seq > pendingSeen) {
      pendingSeen = seq;
      enqueue({ action: 'seen', through: seq });
    }
  }

  function begin(peer: string, incoming?: string) {
    if (disposed || !approved(peer)) return;
    if (!acknowledge) return void consent(peer, incoming);
    const notice = {
      peer, incoming: !!incoming, title: 'Before your first call',
      message: 'Calls share your IP address with your contact. If a direct connection fails, either person’s Pepper Node can forward encrypted audio. Public relays never carry call audio.',
      cancel() {
        if (disposed || privacy !== notice) return;
        privacy = undefined;
        emit();
      },
      continue() {
        if (disposed || privacy !== notice) return;
        privacy = undefined;
        if (!approved(peer) || (incoming
          ? current?.id !== incoming || current.peer !== peer || current.phase !== 'incoming'
          : !canStart(peer))) return emit();
        // The choice applies to this pairing only. If storage fails, explain
        // again next time without losing this explicit user gesture.
        try { acknowledge?.(); acknowledge = undefined; } catch { /* retry later */ }
        void consent(peer, incoming);
      },
    };
    privacy = notice;
    emit();
  }

  async function consent(peer: string, incoming?: string) {
    if (disposed || !approved(peer)) return;
    const requestedAt = Date.now();
    const ticket = { preparing: false };
    permission = ticket;
    emit();
    const allowed = await engine.voicePermission().catch(() => false);
    // Android may report background while its permission dialog is up. A
    // fresh mailbox page on resume must still authorize this contact.
    if (foreground) await foreground;
    if (disposed || permission !== ticket) return;
    const eligible = () => Date.now() - requestedAt < 30000 && approved(peer) && (incoming
      ? current?.id === incoming && current.peer === peer && current.phase === 'incoming'
      : available(peer));
    if (!allowed || !eligible()) {
      permission = undefined;
      if (!allowed) binding.failed('Allow microphone access to make a voice call.');
      return emit();
    }
    if (binding.prepareAudio) {
      ticket.preparing = true;
      emit();
      const ready = await binding.prepareAudio().then(() => true, () => false);
      if (disposed || permission !== ticket) return;
      if (!ready || !eligible()) {
        permission = undefined;
        if (!ready) binding.failed('Finish recording or close the camera before starting a call.');
        return emit();
      }
    }
    permission = undefined;
    const id = incoming ?? binding.uuid();
    consentPending = true;
    attempt = { id, peer, caller: !incoming, startedAt: Date.now() };
    current = { id, peer, phase: incoming ? 'connecting' : 'calling', kind: 'voice', muted: false, minimized: false };
    emit();
    enqueue(incoming ? { action: 'accept', id } : { action: 'invite', id, peer });
  }

  function end(id: string) {
    if (disposed || current?.id !== id) return;
    privacy = undefined;
    permission = undefined;
    const action = current.phase === 'incoming' ? 'decline'
      : current.phase === 'calling' || current.phase === 'ringing' ? 'cancel' : 'end';
    closing = { action, id };
    current = undefined;
    closeMedia();
    emit();
    enqueue(closing);
  }

  function fail(a: Attempt) {
    if (disposed || attempt !== a) return;
    end(a.id);
    binding.failed('Couldn’t connect this call. Try again.');
  }

  // The observer is the device's authenticated account endpoint. A peer
  // can never supply an observer, a grant or a replacement endpoint ID.
  async function discover(a: Attempt, local: string, generation = 1): Promise<string> {
    const owner = /^iroh:\/\/([a-f0-9]{64})$/.exec(binding.ownerURL ?? '')?.[1];
    const request = binding.observation;
    if (!owner || snapshot?.callsObservation !== 1 || !request ||
        !engine.voiceProbe || !engine.voiceConfirm || !engine.voiceConnectObserved) return local;
    const expires = Date.now() + 1600;
    async function ask(command: Observation) {
      // Only time out owner requests. Native socket operations are serialized
      // with connect and carry their own timeout and hangup cancellation.
      const remaining = expires - Date.now();
      if (!request || !valid(a) || remaining <= 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([request(command), new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), remaining);
        })]);
      } finally { clearTimeout(timer); }
    }
    try {
      const endpoint: unknown = JSON.parse(local).id;
      if (typeof endpoint !== 'string' || !/^[a-f0-9]{64}$/.test(endpoint)) return local;
      const token = { id: a.id, endpoint, generation };
      const grant = await ask({ action: 'observe', ...token });
      if (!valid(a) || grant?.version !== 1 || grant.owner !== owner ||
          !Array.isArray(grant.addresses) || !grant.addresses.length || grant.addresses.length > 8 ||
          !grant.ttlMs || grant.ttlMs > 5000 || grant.ttlMs < 1) return local;
      const home = JSON.stringify({ id: owner, ips: grant.addresses });
      if (generation === 1) {
        if (!await engine.voiceProbe(a.id, owner, home)) return local;
      } else {
        if (a.retry?.generation !== generation) return local;
        const probe = { op: 'directProbe', generation, paired: owner, home: JSON.parse(home) };
        if (!JSON.parse(await engine.voiceHome!(a.id, JSON.stringify(probe)))?.ok) return local;
      }
      for (let i = 0; i < 3; i++) {
        const report = await ask({ action: 'observation', ...token });
        if (!valid(a) || report?.version !== 1 || report.owner !== owner || report.endpoint !== endpoint) return local;
        if (report.address === null) {
          await new Promise(resolve => setTimeout(resolve, 40));
          continue;
        }
        if (typeof report.address !== 'string') return local;
        const proof = JSON.stringify({ id: endpoint, ips: [report.address] });
        if (generation !== 1 && a.retry?.generation !== generation) return local;
        const result = generation === 1
          ? await engine.voiceConfirm(a.id, owner, proof)
          : await engine.voiceHome!(a.id, JSON.stringify({
            op: 'directConfirm', generation, paired: owner, report: JSON.parse(proof),
          }));
        if (!valid(a) || !result || JSON.parse(result).id !== endpoint) return local;
        if (generation === 1) a.observed = true;
        return result;
      }
    } catch { /* Discovery is optional. The original direct offer remains usable. */ }
    return local;
  }

  // Only the original caller drives the next generation. Neither side
  // switches paths until its home has accepted its own fresh offer and
  // returned the other accepted device's offer for that exact generation.
  function directStatus(a: Attempt, state: 'pending' | 'up' | 'lost') {
    if (!valid(a) || !a.connected || !engine.voiceHome) return;
    const now = Date.now();
    const signal = snapshot?.active?.signal;
    const previous = a.retry;
    if (previous && !previous.revoked && !previous.dialing && now - previous.at >= 8000)
      revokeDirect(a, previous);
    if (previous && !previous.revoked && previous.sent && !previous.dialing && signal?.generation === previous.generation) {
      previous.dialing = true;
      void allowDirect(a, previous, signal.data);
      return;
    }
    if (a.caller && state !== 'lost') return;
    const generation = a.caller ? (previous?.generation ?? 1) + 1 : signal?.generation;
    if (generation === undefined || !Number.isSafeInteger(generation) || generation > 10000 ||
        generation <= (previous?.generation ?? 1)) return;
    // Leave time for both owner observations, one new handshake and
    // occasional signaling delays. Avoid constant retries on a good home.
    const delay = a.caller && a.lostAt === undefined ? Math.min(60000, 10000 * (generation - 2)) : 5500;
    if (previous && now - previous.at < delay) return;
    const retry = { generation, at: now, sent: false, dialing: false };
    a.retry = retry;
    if (previous && !previous.dialing) revokeDirect(a, previous);
    void prepareDirect(a, retry);
  }

  function revokeDirect(a: Attempt, retry: Retry) {
    if (!valid(a) || retry.revoked) return;
    retry.revoked = true;
    const op = JSON.stringify({ op: 'directRevoke', generation: retry.generation });
    void engine.voiceHome?.(a.id, op).catch(() => {});
  }

  async function prepareDirect(a: Attempt, retry: Retry) {
    const { generation } = retry;
    try {
      const local = await engine.voiceHome!(a.id, JSON.stringify({ op: 'directPrepare', generation }));
      if (!valid(a) || a.retry !== retry || retry.revoked || !local || local.length > 4096) return;
      const offer = await discover(a, local, generation);
      if (!valid(a) || a.retry !== retry || retry.revoked || !offer || offer.length > 4096) return;
      enqueue({ action: 'signal', id: a.id, data: offer, generation });
    } catch { revokeDirect(a, retry); }
  }

  async function allowDirect(a: Attempt, retry: Retry, data: string) {
    try {
      if (typeof data !== 'string' || data.length > 4096) return revokeDirect(a, retry);
      const op = { op: 'directAllow', generation: retry.generation, remote: JSON.parse(data) };
      const result = await engine.voiceHome!(a.id, JSON.stringify(op));
      if (JSON.parse(result)?.ok !== true) revokeDirect(a, retry);
    } catch { revokeDirect(a, retry); }
  }

  async function negotiate(a: Attempt, remote: Active['signal']) {
    if (!valid(a)) return;
    try {
      if (!a.opening) {
        a.opening = true;
        const local = await engine.voiceOpen(a.id, a.caller);
        if (!valid(a)) return;
        if (!local) return fail(a);
        if (snapshot?.callsHome === 1 && binding.homes && engine.voiceHome) {
          a.homes = binding.homes({
            id: a.id, peer: a.peer, caller: a.caller, valid: () => valid(a),
            control: command => engine.voiceHome!(a.id, command),
          });
        }
        a.local = await discover(a, local);
        if (!valid(a)) return;
        enqueue({ action: 'signal', id: a.id, generation: 1, data: a.local });
        return;
      }
      if (!a.local || !remote || a.connecting || a.connected) return;
      if (remote.generation !== 1 || typeof remote.data !== 'string' || remote.data.length > 16384) return fail(a);
      a.connecting = true;
      // Honor a mute pressed during ringing or while the handshake was
      // outstanding. Start silent and only release audio on the live attempt.
      const ok = a.observed && engine.voiceConnectObserved
        ? await engine.voiceConnectObserved(a.id, remote.data, true)
        : await engine.voiceConnect(a.id, remote.data, true);
      if (!valid(a) || current?.id !== a.id) return;
      if (!ok) return fail(a);
      a.connected = true;
      if (!current.muted) {
        const unmuted = await engine.voiceMute(a.id, false);
        if (!valid(a) || current?.id !== a.id) return;
        if (!unmuted) return fail(a);
      }
      current = { ...current, phase: 'active', route: a.homes ? undefined : 'direct', connectedAt: Date.now() };
      refreshRoute(a);
      emit();
    } catch { fail(a); }
  }

  function receive(page: CallPage, command: CallCommand) {
    if (page.version !== 1 || !Array.isArray(page.peers) || !Array.isArray(page.history)) throw Error('Unsupported calls');
    renewedAt = Date.now();
    const previous = snapshot;
    if (command.action === 'sync' && command.after !== undefined && previous) {
      // The first request reads the latest page. Later heartbeats fetch only
      // completed calls since its last row. A long gap reloads the latest page.
      if (page.more) {
        dirty = true;
        reloadHistory = true;
      }
      const additions = page.history.filter(row => row.seq > command.after!);
      page.history = additions.length ? [...previous.history, ...additions].slice(-100) : previous.history;
    }
    snapshot = page;
    if (previous?.history !== page.history) history = recent(page);
    if ((command.action !== 'sync' || previous?.active) && !page.active && foregroundPeer()) sync();
    if (command.action === 'sync' && previous && !previous.active && !page.active &&
        !current && !attempt && !closing && !permission && previous.history === page.history &&
        previous.missed === page.missed && previous.seen === page.seen &&
        previous.peers.length === page.peers.length && previous.peers.every((id, i) => id === page.peers[i])) return;
    const live = page.active;
    if (privacy && (privacy.incoming
      ? live?.id !== current?.id || live?.state !== 'ringing'
      : !!live || !page.peers.includes(privacy.peer))) privacy = undefined;
    if (current?.phase === 'incoming' && current.id !== live?.id) permission = undefined;
    if (closing) {
      if (live?.id === closing.id) {
        if (command.action === 'sync') {
          if (live.state === 'connected') closing = { action: 'end', id: live.id };
          else closing = { action: live.direction === 'incoming' ? 'decline' : 'cancel', id: live.id };
          enqueue(closing);
        }
        return emit();
      }
      closing = undefined;
    }
    // A snapshot already in flight must not cancel a queued local intent.
    if (consentPending && command.action !== 'invite' && command.action !== 'accept') return emit();
    consentPending = false;
    if (!live || !approved(live.peer)) {
      closeMedia();
      current = undefined;
    } else {
      const a = attempt;
      const owns = a && a.id === live.id && a.peer === live.peer && a.caller === (live.direction === 'outgoing');
      if (!owns) closeMedia();
      if (live.state === 'ringing' && live.direction === 'incoming' && !owns) {
        current = { id: live.id, peer: live.peer, kind: 'voice', phase: 'incoming', muted: false, minimized: current?.id === live.id && current.minimized };
      } else if (owns && current) {
        if (!a.connected) current = { ...current, phase: live.state === 'connected' ? 'connecting' : 'ringing' };
        if (live.state === 'connected') void negotiate(a, live.signal);
      } else current = undefined;
    }
    emit();
    markSeen();
  }

  function enqueue(command: CallCommand) {
    chain = chain.then(async () => {
      if (disposed) return;
      if (['accept', 'invite', 'signal'].includes(command.action) &&
          (!attempt || !valid(attempt) || !('id' in command) || attempt.id !== command.id)) return;
      if (command.action === 'signal' && command.generation > 1 &&
          (command.generation !== attempt?.retry?.generation || attempt.retry.revoked)) return;
      if (command.action === 'sync' && snapshot) {
        if (!reloadHistory) command.after = snapshot.history.at(-1)?.seq ?? 0;
        reloadHistory = false;
      }
      const resume = command.action === 'sync' && !paused ? resumePermission : undefined;
      try {
        const page = await binding.request(command);
        if (!disposed && !paused && (!resumePermission || resume === resumePermission)) {
          if (command.action === 'signal' && command.id === attempt?.id &&
              command.generation === attempt.retry?.generation) attempt.retry.sent = true;
          receive(page, command);
          resume?.();
          foreground = undefined;
          resumePermission = undefined;
        }
      } catch {
        if (disposed) return;
        if (command.action === 'seen') pendingSeen = 0;
        if (command === closing) {
          // Cancellation can race the other device answering. Sync chooses
          // the terminal action against the server's new state.
          nextSync = 0;
        }
        if (command.action === 'sync' && snapshot?.peers.length) {
          snapshot = { ...snapshot, peers: [] };
          emit();
        }
        if (command.action === 'signal' && command.generation > 1) {
          if (command.id === attempt?.id && attempt.retry?.generation === command.generation)
            revokeDirect(attempt, attempt.retry);
        } else if ('id' in command && attempt?.id === command.id) fail(attempt);
        if (command !== closing) nextSync = Date.now() + 1500;
      } finally {
        if (command.action === 'sync') {
          syncing = false;
          if (dirty) sync();
        }
      }
    });
  }

  function sync() {
    if (disposed || paused) return;
    dirty = syncing;
    if (syncing) return;
    syncing = true;
    nextSync = Date.now() + 15000;
    const probe = foregroundPeer();
    enqueue(probe && !current && approved(probe) ? { action: 'sync', probe } : { action: 'sync' });
  }

  // Route status is informational. A delayed UI status reply must not hold
  // up the media heartbeat or change the identity of a later call.
  function refreshRoute(a: Attempt) {
    if (!a.homes || a.queryingRoute) return;
    a.queryingRoute = true;
    void a.homes.route(state => directStatus(a, state)).then(route => {
      if (!valid(a) || current?.id !== a.id || current.phase !== 'active' || current.route === route) return;
      current = { ...current, route };
      emit();
    }).catch(() => {}).finally(() => { a.queryingRoute = false; });
  }

  function tick() {
    if (disposed || paused) return;
    if (foreground) {
      if (Date.now() >= nextSync) sync();
      return;
    }
    const a = attempt;
    if (privacy && !approved(privacy.peer)) privacy.cancel();
    if (current && !approved(current.peer)) return end(current.id);
    if (a && !a.connected && Date.now() - a.startedAt >= 30000) return fail(a);
    if (a?.connected && !checking) {
      checking = true;
      void engine.voiceAlive(a.id).then(ok => {
        if (!valid(a) || current?.id !== a.id) return;
        // Losing the last grant reports immediately. Silence is detected
        // later. Give both a full recovery window after the first report.
        if (!ok && a.lostAt === undefined) {
          a.lostAt = Date.now();
          current = { ...current, phase: 'reconnecting', route: undefined };
          emit();
        } else if (!ok && a.lostAt !== undefined && Date.now() - a.lostAt >= 30000) {
          fail(a);
        } else if (ok && a.lostAt !== undefined) {
          a.lostAt = undefined;
          current = { ...current, phase: 'active', route: a.homes ? undefined : 'direct' };
          emit();
        }
        if (valid(a)) refreshRoute(a);
      }, () => fail(a)).finally(() => { checking = false; });
    }
    if (Date.now() >= nextSync) sync();
  }

  return {
    // Keep only a pending permission decision alive. Recording, dialing
    // and an established call must always tear down on mobile background.
    pauseForPermission() {
      if (disposed || attempt || !permission || permission.preparing) return false;
      paused = true;
      foreground ??= new Promise<void>(resolve => { resumePermission = resolve; });
      return true;
    },
    wake(value?: number) {
      if (disposed) return;
      if (paused) {
        paused = false;
        nextSync = 0;
      }
      if (value !== revision || Date.now() >= nextSync) sync();
      revision = value;
    },
    tick,
    dispose() {
      disposed = true;
      privacy = undefined;
      permission = undefined;
      resumePermission?.();
      resumePermission = undefined;
      foreground = undefined;
      closeMedia();
      binding.publish(undefined);
    },
  };
}
