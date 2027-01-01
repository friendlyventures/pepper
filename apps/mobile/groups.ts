import type { ChatsProps, Message, Person } from './model';

export function isGroupId(id: string) {
  return id.startsWith('group:');
}

// Circle bounds in a unit square. Keep the same roster order on every
// device, even when a member's portrait is only available to some peers.
const avatarLayouts = [
  [],
  [], // A single portrait would make the group look like a direct chat.
  [[0.05, 0.08, 0.56], [0.39, 0.36, 0.56]],
  [[0.27, 0.01, 0.46], [0.045, 0.42, 0.46], [0.495, 0.42, 0.46]],
  [[0.09, 0.09, 0.4], [0.51, 0.09, 0.4], [0.09, 0.51, 0.4], [0.51, 0.51, 0.4]],
] as const;

export function groupAvatarTiles(person: Person) {
  if (!person.group || person.photo) return [];
  const members = person.group.members.filter(member => !member.deleted).slice(0, 4);
  return avatarLayouts[members.length].map(([x, y, size], i) => ({ person: members[i], x, y, size }));
}

// Use only the explicit group title. The generated display name may be
// "Just you" or the name of someone who hasn't accepted an invitation.
export function groupAvatarInitials(person: Person) {
  const title = person.group?.title?.trim();
  if (!title) return '';
  const words = title.split(/\s+/);
  const first = Array.from(words[0])[0];
  const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : '';
  return (first + last).toUpperCase();
}

// Preview in invitation order, independent of search filters and each
// client's contact sorting. Only joined members appear after creation.
export function draftGroupAvatar(account: Person, choices: Person[], selected: string[], photo?: string, title?: string): Person {
  const members = [account];
  for (const id of selected) {
    const contact = choices.find(p => p.id === id);
    if (contact) members.push(contact);
  }
  return { id: 'group:draft', name: title?.trim() || 'New group', photo, group: { creator: account.id, members, title } };
}

// The recipient identifies a group in both directions. Never attribute
// another member's post to our direct conversation with that person.
export function peerId(message: Message, local: string) {
  return message.sender === local || isGroupId(message.recipient) ? message.recipient : message.sender;
}

// A notifying edit is new inbox activity, but the post keeps its original
// position in the transcript. Older nodes supply only the edit timestamp.
export function chatActivityAt(message?: Message): number {
  if (!message) return 0;
  if (message.alertEntry && message.botAuthorName && message.status === 'received' && isGroupId(message.recipient)) {
    return Math.max(message.createdAt, message.alertAt ?? message.editedAt ?? message.createdAt);
  }
  return message.createdAt;
}

export function latestByChat(messages: readonly Message[], local: string) {
  const latest = new Map<string, Message>();
  for (const message of messages) {
    const id = peerId(message, local);
    const previous = latest.get(id);
    if (!previous || message.status === 'queued' ||
      (previous.status !== 'queued' && chatActivityAt(message) >= chatActivityAt(previous))) {
      latest.set(id, message);
    }
  }
  return latest;
}

// Connections affect inbox order only. Previews, timestamps and unread
// counts still come from real messages.
export function inboxActivityAt(person: Person, latest: ReadonlyMap<string, Message>): number {
  return Math.max(person.connectedAt ?? 0, chatActivityAt(latest.get(person.id)));
}

export function chatRecents(contacts: readonly Person[], messages: readonly Message[], local: string) {
  const latest = latestByChat(messages, local);
  const rows = [...contacts].sort((a, b) =>
    inboxActivityAt(b, latest) - inboxActivityAt(a, latest) || a.name.localeCompare(b.name));
  return { latest, rows };
}

// An unsent first message must be reachable even before there's any history.
export function listChats(contacts: Person[], messages: Message[], pinned?: readonly string[],
  drafts?: ChatsProps['composerDrafts'], botUI?: ChatsProps['botUI']): Person[] {
  const active = new Set(pinned);
  for (const { sender, recipient } of messages) {
    if (isGroupId(recipient)) continue;
    active.add(sender);
    active.add(recipient);
  }
  return contacts.filter(person => {
    const draft = drafts?.[person.id];
    if (!person.deleted && (draft?.body.trim() || draft?.reply)) return true;
    return person.saved
      ? pinned?.includes(person.id) || messages.some(m => m.sender === person.id && m.recipient === person.id)
      : !person.bot || active.has(person.id) || !!botUI?.forPeer(person.id)?.appOnly;
  });
}

// Do not manufacture a Message. An app can appear before the first DM, and
// neither a hidden draft nor a private reply belongs in the row's preview.
export function appInbox(chat: Pick<ChatsProps, 'botUI'>, peer: string) {
  const app = chat.botUI?.forPeer(peer);
  const page = app?.appOnly;
  if (!app || !page) return;
  const updates = app.notices?.filter(v => v.unread && v.botId === page.botId &&
    v.noticeFor === page.viewId && v.viewId === 'notice:' + page.id) ?? [];
  return {
    preview: page.fallback || page.title,
    unread: Number(page.unread) + updates.length,
    createdAt: Math.max(page.created, ...updates.map(v => v.created)) * 1000,
  };
}

export type ReactionPill = { emoji: string; people: Person[]; count: number; mine: boolean };

export const reactionLimit = 8;

export function mineReactions(reactions: Message['reactions']): string[] {
  return reactions?.mineAll ?? (reactions?.mine ? [reactions.mine] : []);
}

// Older nodes replace one scalar. New nodes set membership independently, so
// replaying an optimistic change over a paired-device update is idempotent.
export function withReaction(reactions: Message['reactions'], emoji: string | null,
  selected?: boolean): Message['reactions'] {
  const mine = mineReactions(reactions);
  let next = mine;
  if (selected === undefined) next = emoji ? [emoji] : [];
  else if (!selected) next = mine.filter(entry => entry !== emoji);
  else if (emoji && !mine.includes(emoji)) next = [...mine, emoji];
  if (!next.length && !reactions?.theirs && !reactions?.others?.length) return undefined;
  const result = { ...reactions };
  if (next.length) result.mine = next[next.length - 1];
  else delete result.mine;
  if (next.length > 1) result.mineAll = next;
  else delete result.mineAll;
  return result;
}

export function reactionPills(message: Message, account: Person, peer: Person, target?: 'caption'): ReactionPill[] {
  const reactions = target === 'caption' ? message.captionReactions : message.reactions;
  if (!reactions) return [];
  const { theirs, theirsAll, others = [], reactors } = reactions;
  const mine = mineReactions(reactions);
  const pills = new Map<string, ReactionPill>();
  function add(emoji: string, person?: Person) {
    const pill: ReactionPill = pills.get(emoji) ?? { emoji, people: [], count: 0, mine: mine.includes(emoji) };
    if (person) pill.people.push(person);
    pill.count++;
    pills.set(emoji, pill);
  }
  // Keep other people's buttons in place when we join an existing reaction.
  if (isGroupId(message.recipient)) {
    const known = reactors?.length === others.length;
    others.forEach((emoji, i) => {
      const id = known ? reactors[i] : undefined;
      add(emoji, peer.group?.members.find(member => member.id === id));
    });
  } else {
    for (const emoji of theirsAll ?? (theirs ? [theirs] : [])) add(emoji, peer);
  }
  for (const emoji of mine) {
    const existing = pills.get(emoji);
    if (existing) {
      existing.people.unshift(account);
      existing.count++;
    } else add(emoji, account);
  }
  return [...pills.values()];
}

export function groupAuthor(peer: Person, sender: string, botAuthorName?: string): Person {
  if (!peer.group) return peer;
  const author = peer.group.members.find(person => person.id === sender);
  if (!author && botAuthorName) return {
    id: sender, name: botAuthorName,
    bot: { assigned: false, status: 'removed', description: '', operator: '' },
  };
  if (!author) return { id: sender, name: 'Former member · ' + sender.slice(0, 4) };
  const namesakes = peer.group.members.filter(person =>
    person.id !== sender && person.name.toLowerCase() === author.name.toLowerCase());
  if (!namesakes.length) return author;
  // Keep the disambiguator stable across roster reordering and devices.
  let length = 4;
  while (length < sender.length && namesakes.some(person => person.id.startsWith(sender.slice(0, length)))) length++;
  return { ...author, name: author.name + ' · ' + sender.slice(0, length) };
}

const authorColors = ['primary', 'warning', 'outgoingNote', 'primaryHover'] as const;

// Evaluate neighbors in chronological order, independent of list inversion.
export function groupRun(peer: Person, messages: readonly Message[], index: number, local: string) {
  const message = messages[index];
  if (!peer.group || !message || message.botNotice || message.recipient !== peer.id || message.sender === local) return;
  const sameRun = (other?: Message) => !other?.botNotice && other?.sender === message.sender && other.recipient === peer.id &&
    Math.abs(other.createdAt - message.createdAt) < 600_000 &&
    new Date(other.createdAt).toDateString() === new Date(message.createdAt).toDateString();
  return {
    author: groupAuthor(peer, message.sender, message.botAuthorName),
    canOpenProfile: !peer.deleted && peer.group.members.some(p => p.id === message.sender && !p.deleted),
    colorKey: authorColors[parseInt(message.sender.slice(0, 2), 16) % authorColors.length] ?? 'primary',
    first: !sameRun(messages[index - 1]),
    last: !sameRun(messages[index + 1]),
  };
}

// The portrait belongs to the whole run. Omitting a name above media must
// neither split the run nor move that name to a later text bubble.
export function showGroupAuthor(run: ReturnType<typeof groupRun>, cover: Message,
  { map, emoji }: { map: boolean; emoji: boolean }) {
  if (!run?.first || emoji) return false;
  return !!cover.replyTo || !!cover.forwardedFrom || (!cover.image && !map);
}

// Resolve on every snapshot. Group membership alone never grants a DM,
// and stale routes can't keep displaying people who have left.
export function groupMemberProfile(group: Person | undefined, id: string,
  { account, contacts }: Pick<ChatsProps, 'account' | 'contacts'>) {
  if (!group?.group || group.deleted || !group.group.members.some(p => p.id === id && !p.deleted)) return;
  if (account.id === id) return { kind: 'self', person: account } as const;
  const direct = contacts.find(p => p.id === id && !p.deleted && !p.saved && !p.group);
  if (direct && (!direct.bot || direct.bot.assigned)) return { kind: 'contact', person: direct } as const;
  return { kind: 'member', person: groupAuthor(group, id) } as const;
}
