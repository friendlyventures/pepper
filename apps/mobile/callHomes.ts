import type { LiveCall } from './calling';

type Home = { host: string; listener: string };
type Keys = { leg: string; media: string };
type Trial = Home & { id: string; generation: number; caller: Keys; callee: Keys };
export type HomeCommand =
  | { action: 'homes'; id: string }
  | { action: 'offerHome'; id: string; host: string; generation: number; device: Keys }
  | ({ action: 'home' | 'releaseHome' } & Trial);

export type HomeReply = {
  version: 1; homes?: Home[]; host?: string; listener?: string;
  peer?: Keys | null; ready?: boolean; addresses?: string[]; ttlMs?: number;
};

type Options = {
  id: string; self: string; peer: string; caller: boolean;
  valid(): boolean;
  wait?(ms: number): Promise<boolean>;
  request(command: HomeCommand): Promise<HomeReply>;
  control(command: string): Promise<string>;
};

const endpoint = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const keys = (value: Keys | null | undefined): value is Keys =>
  !!value && endpoint(value.leg) && endpoint(value.media) && value.leg !== value.media;

// Each side names the caller's home 1 and the answerer's 2. Only the
// authenticated account may nominate a listener. Peer signaling is never
// interpreted as a listener address, a grant, or authorization to forward.
export function startHomeTrials(opts: Options) {
  const { id, self, peer, caller } = opts;
  const participants = caller ? [self, peer] : [peer, self];
  const generation = 1;
  const authorized = new Map<number, Trial>();
  const prepared = new Set<number>();
  let stopped = false;
  const running = () => !stopped && opts.valid();
  const sleepers = new Set<() => void>();
  function wait(ms: number) {
    return new Promise<void>(resolve => {
      function done() { clearTimeout(timer); sleepers.delete(done); resolve(); }
      const timer = setTimeout(done, ms);
      sleepers.add(done);
      if (opts.wait) void opts.wait(ms).then(elapsed => { if (elapsed) done(); }).catch(() => {});
    });
  }

  async function control(command: object) {
    const result = await opts.control(JSON.stringify(command));
    if (!result || result.length > 4096) throw Error('Unavailable call route');
    return JSON.parse(result);
  }

  function revoke(slot: number) {
    const trial = authorized.get(slot);
    authorized.delete(slot);
    if (prepared.delete(slot)) void control({ op: 'revoke', slot, generation }).catch(() => {});
    if (trial) void opts.request({ action: 'releaseHome', ...trial }).catch(() => {});
  }

  async function run({ host, listener }: Home) {
    const slot = participants.indexOf(host) + 1;
    const deadline = Date.now() + 8500;
    const matches = (reply: HomeReply) =>
      running() && reply.version === 1 && reply.host === host && reply.listener === listener;
    const validUntil = () => running() && Date.now() < deadline;
    try {
      const own: Keys = await control({ op: 'prepare', slot, generation, listener });
      if (!running() || !keys(own)) return;
      prepared.add(slot);
      let other: Keys | undefined;
      for (let tries = 0; tries < 12 && validUntil(); tries++) {
        const offer = await opts.request({ action: 'offerHome', id, host, generation, device: own });
        if (!matches(offer)) return;
        if (offer.peer !== null) {
          if (!keys(offer.peer)) return;
          other = offer.peer;
          break;
        }
        await wait(Math.min(120 * (tries + 1), 600));
      }
      if (!other || !validUntil() ||
          new Set([...participants, listener, own.leg, own.media, other.leg, other.media]).size !== 7) return;
      const trial = { id, host, listener, generation, caller: caller ? own : other, callee: caller ? other : own };
      authorized.set(slot, trial);
      let live = false;
      let until = deadline;
      let pending = 0;
      while (running() && Date.now() < until) {
        const sent = Date.now();
        const reply = await opts.request({ action: 'home', ...trial });
        if (!matches(reply) || Date.now() >= until) return;
        if (reply.ready === false && !live && ++pending <= 12) {
          await wait(Math.min(120 * pending, 600));
          continue;
        }
        const { addresses, ttlMs } = reply;
        if (reply.ready !== true || !Array.isArray(addresses) || addresses.length < 1 || addresses.length > 8 ||
            addresses.some(a => typeof a !== 'string' || !a || a.length > 80) ||
            !ttlMs || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 15000) return;
        // Charge the control round trip to the grant. Native independently
        // expires the path if the app sleeps or a renewal never returns.
        until = sent + ttlMs;
        const remaining = until - Date.now();
        if (remaining < 1000 || remaining > ttlMs) return;
        const result = await control({ op: 'allow', slot, generation, listener, peer: other, addresses, ttlMs: remaining });
        if (!running() || result?.ok !== true) return;
        live = true;
        await wait(Math.min(5000, Math.floor(remaining / 2)));
      }
    } catch { /* Failure of one home must not stop direct audio or the other home. */ }
    finally { revoke(slot); }
  }

  async function discover() {
    if (!running() || !endpoint(self) || !endpoint(peer) || self === peer) return;
    const pinned = new Map<string, string>();
    for (const delay of [0, 5100, 15100]) {
      if (delay) await wait(delay);
      if (!running()) return;
      const page = await opts.request({ action: 'homes', id }).catch(() => undefined);
      if (!page) continue;
      const homes = page.homes;
      if (!running() || page.version !== 1 || !Array.isArray(homes) || homes.length > 2 ||
          homes.some(h => !h || !participants.includes(h.host) || !endpoint(h.listener) || participants.includes(h.listener)) ||
          new Set(homes.map(h => h.host)).size !== homes.length ||
          new Set(homes.map(h => h.listener)).size !== homes.length ||
          homes.some(h => pinned.has(h.host) && pinned.get(h.host) !== h.listener)) return;
      for (const home of homes) {
        if (pinned.has(home.host) || [...pinned.values()].includes(home.listener)) continue;
        pinned.set(home.host, home.listener);
        void run(home);
      }
      // Only the other node may have been temporarily unreachable. A
      // withdrawn or expired grant is never revived by a discovery retry.
      if (pinned.has(peer) || !running()) return;
    }
  }

  void discover().catch(() => {});
  return {
    async route(report?: (state: 'pending' | 'up' | 'lost') => void): Promise<LiveCall['route']> {
      if (!running()) return;
      const { route, retry, direct } = await control({ op: 'status' });
      if (!running()) return;
      if (retry === 1 && (direct === 'up' || direct === 'lost' || direct === 'pending')) report?.(direct);
      if (route === 0) return 'direct';
      if ((route === 1 || route === 2) && authorized.has(route))
        return participants[route - 1] === self ? 'localHome' : 'peerHome';
    },
    stop() {
      stopped = true;
      for (const done of sleepers) done();
      for (const slot of prepared) revoke(slot);
    },
  };
}
