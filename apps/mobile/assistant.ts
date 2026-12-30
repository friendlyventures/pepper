import type { ChatsProps, Person } from './model';

export type AssistantRequest = {
  action: 'open' | 'message' | 'voice' | 'video';
  recipient: string;
  text?: string;
};

// Android intents may originate from any app. A request is a search hint,
// never a peer ID, an authorization or an instruction to send.
export function validRequest(value: unknown): value is AssistantRequest {
  if (!value || typeof value !== 'object') return false;
  const { action, recipient, text } = value as AssistantRequest;
  return ['open', 'message', 'voice', 'video'].includes(action) &&
    typeof recipient === 'string' && recipient.length <= 256 &&
    (text == null || (action === 'message' && typeof text === 'string' && new TextEncoder().encode(text).length <= 4000));
}

export function searchName(name: string) {
  return name.trim().replace(/\s+/g, ' ').normalize('NFC').toLocaleLowerCase();
}

export function assistantPeople({ contacts, account }: Pick<ChatsProps, 'contacts' | 'account'>,
  action: AssistantRequest['action']) {
  const call = action === 'voice' || action === 'video';
  return contacts.filter(p => !p.deleted && !p.bot && p.id && (p.saved ? !call && p.id === account.id :
    p.id !== account.id && !(call && p.group))).sort((a, b) => a.name.localeCompare(b.name));
}

export function suggestedPerson(people: Person[], name: string) {
  const term = searchName(name);
  const exact = people.filter(person => searchName(person.name) === term);
  return term && exact.length === 1 ? exact[0] : undefined;
}
