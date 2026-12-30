import type { Person } from '../model';

// Contacts lists people. Compose can also open Saved Messages, groups and assigned bots.
export function newChatContacts(contacts: readonly Person[], filter: string, directory = false) {
  const query = filter.trim().toLocaleLowerCase();
  return contacts.filter(p => !p.deleted &&
    (directory ? !p.saved && !p.group && !p.bot : !p.bot || (p.bot.assigned && p.bot.status !== 'removed')) &&
    p.name.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(!!b.saved) - Number(!!a.saved) || a.name.localeCompare(b.name));
}
