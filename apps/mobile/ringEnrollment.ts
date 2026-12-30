// Only the opt-in on this installation may create a call grant. Keep the
// ordinary push manager and mailbox bearer out of the locked-phone runtime.
type Route = { route: string; management: string; pairing: string; disabling?: boolean };
type Grant = { callRoute: string; trigger: string; credential: string; expires: number };
export type Registration = { action: 'register'; route: string } & Grant | { action: 'disable' };
export type RingRecord = { route: string; pairing: string; installedAt?: number; grant?: Grant };
export type RingEngine = {
  incomingCallsSupported: boolean;
  ringPermission(): Promise<boolean>;
  ringToken?(): Promise<string>;
  ringProof?(route: string): Promise<string>;
  ringConfigure(json: string): Promise<boolean>;
  ringClear(): Promise<void>;
  ringDirectory?(pairing: string, json: string): Promise<boolean>;
  ringStatus(): Promise<string>;
  ringPresent(event: string, expires: number): Promise<boolean>;
  ringRelease?(event: string, expires: number): Promise<boolean>;
  ringDecide?(id: string, event: string, answer: boolean): Promise<boolean>;
  ringAction(id: string, action: 'mute' | 'unmute' | 'end'): Promise<boolean>;
  addListener(name: 'onRingChange', listener: (event: { tokenChanged?: boolean }) => void): { remove(): void };
};

export function supportsRinging(engine: Partial<RingEngine> | undefined, apple: boolean): engine is RingEngine {
  return engine?.incomingCallsSupported === true && [
    engine.ringPermission, engine.ringConfigure, engine.ringClear, engine.ringStatus, engine.ringPresent,
    engine.ringAction, engine.addListener, ...(apple ? [engine.ringToken, engine.ringProof] : []),
  ].every(method => typeof method === 'function');
}

type IO = {
  engine: RingEngine;
  apple: boolean;
  read(): RingRecord | undefined;
  write(record: RingRecord | undefined): void;
  subscription(): Route | null;
  post(path: string, credential: string, body: object): Promise<Response>;
  randomKey(): Promise<string>;
};
type Account = {
  pairing: string;
  url: string;
  current(): boolean;
  register(body: Registration): Promise<{ version: number; expiresAt: number }>;
};

const day = 86400_000;
const hex = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Network work runs inside the same queue as message route changes. A
// pending record survives process death but never authorizes enrollment.
export function ringEnrollment({ engine, apple, read, write, subscription, post, randomKey }: IO) {
  let revision = 0;
  async function clearLocal() {
    revision++;
    const clearing = engine.ringClear();
    try {
      const stored = read();
      if (stored?.grant) write({ pairing: stored.pairing, route: stored.route });
    } finally {
      await clearing;
    }
  }

  async function remove(account: Account) {
    await clearLocal();
    const stored = read();
    if (!stored) return;
    const push = subscription();
    const tasks: Promise<unknown>[] = [];
    if (account.pairing === stored.pairing) {
      tasks.push(account.register({ action: 'disable' }).then(reply => {
        if (reply.version !== 1 || reply.expiresAt !== 0) throw new Error();
      }));
    }
    if (push?.pairing === stored.pairing && push.route === stored.route) {
      tasks.push(post('call-unbind', push.management, { route: stored.route }));
    }
    const results = await Promise.allSettled(tasks);
    if (results.some(r => r.status === 'rejected')) throw new Error();
    write(undefined);
  }

  async function sync(account: Account, optIn = false) {
    const prior = read();
    if (!prior && !optIn) return;
    const push = subscription();
    const owner = /^iroh:\/\/([a-f0-9]{64})$/.exec(account.url)?.[1];
    if (!owner || !push || push.disabling || push.pairing !== account.pairing ||
        !hex(push.route) || !hex(push.management) || !hex(account.pairing)) {
      if (prior) await remove(account);
      if (optIn) throw new Error();
      return;
    }
    const { management, route, pairing } = push;
    const start = revision;
    function check() {
      const active = subscription();
      if (!account.current() || start !== revision || active?.route !== route || active.disabling ||
          active.pairing !== pairing || active.management !== management) throw new Error();
    }
    check();
    const old = prior?.grant;
    if (prior) {
      if (!old || prior.pairing !== pairing || prior.route !== route || old.expires <= Date.now()) {
        await remove(account);
        if (optIn) throw new Error();
        return;
      }
      const status = JSON.parse(await engine.ringStatus());
      check();
      // An Android app update or push token event can erase just the
      // native copy. Reinstall the same live credential for the same route.
      if (!apple && !status.pairing && !status.active && status.available === true) {
        try {
          if (!await engine.ringConfigure(JSON.stringify({
            pairing, owner, credential: old.credential, expiresAt: old.expires,
          }))) throw new Error();
          check();
          write({ ...prior, installedAt: Date.now() });
        } catch (error) {
          // A concurrent sign-out or opt-out can finish before configure.
          await engine.ringClear();
          throw error;
        }
      } else if (status.pairing !== pairing || status.expiresAt !== old.expires) return remove(account);
      if (old.expires - Date.now() > 2 * day || status.active) return;
    } else {
      if (!optIn || !await engine.ringPermission()) throw new Error();
      check();
    }

    const token = apple ? await engine.ringToken!() : undefined;
    check();
    if (apple && !/^(?:[a-f0-9]{2}){16,256}$/.test(token ?? '')) throw new Error();
    if (!old) write({ pairing, route });
    let installing = false;
    try {
      let grant: Grant;
      if (old) {
        const response = await post('call-renew', management, { route, callRoute: old.callRoute });
        if (!response.ok) return await remove(account);
        grant = { ...old, expires: (await response.json()).expires };
      } else {
        let identity: { proof: string; keyId?: string; attestation?: string } | undefined;
        if (apple) {
          const [raw] = await Promise.all([
            engine.ringProof!(route), post('call-bind', management, { route }).then(reply => {
              if (!reply.ok) throw new Error();
              return reply;
            }),
          ]);
          // Only a dedicated pin-test binary returns a bare digest. Never
          // retry a failed App Attest request with a weaker credential.
          if (hex(raw)) identity = { proof: raw };
          else {
            const { proof, keyId, attestation } = JSON.parse(raw);
            if (!hex(proof) || typeof keyId !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(keyId) ||
                typeof attestation !== 'string' || !attestation.length || attestation.length > 16384)
              throw new Error();
            identity = { proof, keyId, attestation };
          }
          check();
        }
        const response = await post('call-enroll', management, identity ? { route, voip: token, ...identity } : { route });
        if (!response.ok) throw new Error();
        const { callRoute, trigger, expires } = await response.json();
        grant = { callRoute, trigger, expires, credential: 'ring1.' + await randomKey() };
      }
      check();
      if (!hex(grant.callRoute) || !hex(grant.trigger) || !/^ring1\.[a-f0-9]{64}$/.test(grant.credential) ||
          !Number.isSafeInteger(grant.expires) || grant.expires <= Date.now() ||
          grant.expires > Date.now() + 30 * day) throw new Error();
      installing = true;
      const result = await account.register({ action: 'register', route, ...grant });
      check();
      if (result.version !== 1 || result.expiresAt !== grant.expires ||
          !await engine.ringConfigure(JSON.stringify({
            pairing, owner, token, credential: grant.credential, expiresAt: grant.expires,
          }))) throw new Error();
      check();
      write({ route, pairing, grant, installedAt: Date.now() });
    } catch (error) {
      // A failed network refresh may leave the previous lease in force.
      // Roll back incomplete installs and never restore a cancelled grant.
      if (!old || installing || start !== revision) await remove(account);
      throw error;
    }
  }
  return { clearLocal, remove, sync };
}
