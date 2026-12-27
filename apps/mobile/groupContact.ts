import type { ContactActions, Person } from './model';

type GroupContactContext = {
  group?: Person;
  member: Person;
  self: string;
  contacts: readonly Person[];
  requests?: Pick<ContactActions, 'incoming' | 'outgoing' | 'canRequestGroupContacts'>;
};

function human(person: Person) {
  return !person.deleted && !person.bot && !person.group && !person.saved;
}

// Use the current roster, even when the profile was opened from an older
// message. Membership permits a request only. The address book grants DMs.
export function groupContactState({ group, member, self, contacts, requests }: GroupContactContext) {
  const roster = group?.group?.members;
  if (!roster || group?.deleted || !human(member) || member.id === self ||
      !roster.some(p => p.id === self && !p.deleted) ||
      !roster.some(p => p.id === member.id && human(p))) return 'unavailable';
  const peer = contacts.find(p => p.id === member.id);
  if (peer) return human(peer) ? 'contact' : 'unavailable';
  if (!requests) return 'unavailable';
  if (requests.incoming.some(p => p.id === member.id)) return 'incoming';
  if (requests.outgoing.some(p => p.id === member.id)) return 'outgoing';
  return requests.canRequestGroupContacts ? 'request' : 'unavailable';
}

export type PendingContact = Person & { viaGroup?: string };

// A request may sync before the group roster. Never display a group name
// supplied by a stranger or keep a previous name after leaving the group.
export function describeRequest({ viaGroup, id, name }: PendingContact, contacts: readonly Person[]): Person {
  const shared = viaGroup && contacts.find(p => p.id === viaGroup && !p.deleted &&
    p.group?.members.some(m => m.id === id && human(m)));
  return shared ? { id, name, viaGroupName: shared.name } : { id, name };
}
