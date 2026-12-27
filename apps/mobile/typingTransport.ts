import type { GroupPage } from './nodeApi';

const leaseMs = 6000;

// One in-flight request per chat. While it runs, keep only the newest intent.
// A slow start must finish before its stop, without delaying other chats.
export function createTypingWriter(send: (peer: string, active: boolean) => Promise<unknown> | void) {
  type Change = { active: boolean; expires: number };
  const pending = new Map<string, Change | undefined>();

  async function drain(peer: string, change: Change | undefined) {
    while (change && (!change.active || change.expires > performance.now())) {
      pending.set(peer, undefined);
      try {
        await send(peer, change.active);
      } catch {
        // No retry for transient activity. A newer stop may still be pending.
      }
      change = pending.get(peer);
    }
    pending.delete(peer);
  }

  return (peer: string, active: boolean) => {
    const change = { active, expires: performance.now() + leaseMs };
    if (pending.has(peer)) pending.set(peer, change);
    else void drain(peer, change);
  };
}

type Snapshot = Partial<Pick<GroupPage, 'typing' | 'typingRemainingMs' | 'groupTypingRemainingMs' | 'groups'>>;

// Each endpoint returns a full snapshot of its own live hints, independent
// of message pagination. One timer wakes only at the next actual expiry.
export function createTypingRoster(publish: (peers: string[]) => void, local?: string,
  publishMembers?: (members: Record<string, string[]>) => void) {
  const leases = { direct: new Map<string, number>(), groups: new Map<string, number>() };
  const members = new Map<string, Map<string, number>>();
  let visible: string[] = [];
  let visibleMembers: Record<string, string[]> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update() {
    clearTimeout(timer);
    const now = performance.now();
    const next: string[] = [];
    let deadline = Infinity;
    for (const scope of [leases.direct, leases.groups]) {
      for (const [peer, expires] of scope) {
        if (expires <= now) scope.delete(peer);
        else {
          next.push(peer);
          deadline = Math.min(deadline, expires);
        }
      }
    }
    // Keep the previous order when refreshing a lease. A new member joins
    // at the end of the stack without moving the remaining faces around.
    const nextMembers: Record<string, string[]> = {};
    let changed = false;
    for (const [group, people] of members) {
      for (const [id, expires] of people) {
        if (expires <= now) people.delete(id);
        else deadline = Math.min(deadline, expires);
      }
      if (!people.size) {
        members.delete(group);
        continue;
      }
      const previous = visibleMembers[group] ?? [];
      const staying = previous.filter(id => people.has(id));
      if (staying.length === previous.length && staying.length === people.size) {
        nextMembers[group] = previous;
      } else {
        nextMembers[group] = staying.concat([...people.keys()].filter(id => !staying.includes(id)));
        changed = true;
      }
    }
    if (next.length) timer = setTimeout(update, Math.ceil(deadline - now));
    next.sort();
    if (next.length !== visible.length || next.some((id, index) => visible[index] !== id)) {
      visible = next;
      publish(next);
    }
    if (changed || members.size !== Object.keys(visibleMembers).length) {
      visibleMembers = nextMembers;
      publishMembers?.(nextMembers);
    }
  }

  return {
    replace(scope: keyof typeof leases, { typing, typingRemainingMs, groupTypingRemainingMs, groups }: Snapshot, retired?: Set<string>) {
      const target = leases[scope];
      if (!target.size && !typing?.length) return;
      const now = performance.now();
      target.clear();
      for (const peer of typing ?? []) {
        if (retired?.has(peer)) continue;
        // Older nodes provide only the roster. Preserve their bounded fallback.
        const ms = typingRemainingMs === undefined ? 5500 : typingRemainingMs?.[peer];
        if (Number.isInteger(ms) && ms > 0 && ms <= leaseMs) target.set(peer, now + ms);
      }
      if (scope === 'groups') {
        members.clear();
        if (target.size && groupTypingRemainingMs) {
          for (const { id, group } of groups ?? []) {
            const until = target.get(id);
            const hints = groupTypingRemainingMs[id];
            if (!until || !hints) continue;
            const people = new Map<string, number>();
            for (const person of group.members) {
              const ms = hints[person.id];
              if (person.id !== local && !person.deleted && Number.isInteger(ms) && ms > 0 && now + ms <= until) {
                people.set(person.id, now + ms);
              }
            }
            if (people.size) members.set(id, people);
          }
        }
      }
      update();
    },
    clear() {
      leases.direct.clear();
      leases.groups.clear();
      members.clear();
      update();
    },
  };
}
