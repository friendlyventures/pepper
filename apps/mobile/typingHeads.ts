import type { Person } from './model';

// Portrait centers relative to the transcript's 34 × 35 author slot. A
// cluster borrows 4pt from the outer margin so the dots never need to move.
const centers = [
  [],
  [[14, 21, 28]],
  [[9, 12, 24], [23, 27, 16]],
  [[6.5, 10.5, 21], [23, 20.5, 16], [10, 28, 14]],
] as const;

export function typingHeads(peer: Person, accountId: string, ids?: readonly string[]) {
  const active = new Set(ids);
  active.delete(accountId);
  // Resolve against the joined roster, never the address book or pending
  // invitations. The roster order stays stable through lease renewals.
  const people = peer.group?.members.filter(p => !p.deleted && active.has(p.id)) ?? [];
  const heads = centers[Math.min(3, people.length)].map(([x, y, size], i) =>
    ({ person: people[i], x, y, size }));
  const names = heads.map(h => h.person.name);
  const more = people.length - names.length;
  if (more) names.push(more + (more === 1 ? ' other' : ' others'));
  const label = !peer.group ? peer.name + ' is typing'
    : !names.length ? 'Someone is typing in ' + peer.name
    : names.length === 1 ? names[0] + ' is typing'
    : names.slice(0, -1).join(', ') + ' and ' + names.at(-1) + ' are typing';
  return { heads, label };
}
