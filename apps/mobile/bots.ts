import type { BotProfile, GroupBotChoice, ChatsProps, Message, Person } from './model';

const statuses: Record<BotProfile['status'], string> = {
  new: 'Not connected yet',
  connected: 'Connected',
  offline: 'Offline',
  paused: 'Paused',
  removed: 'Removed',
};

export function botStatus({ bot }: Person) {
  if (!bot) return '';
  return 'Bot · ' + (bot.blocked ? 'Blocked' : statuses[bot.status] ?? 'Unavailable');
}

export function botSendError({ name, bot, deleted }: Person) {
  if (!bot) return;
  if (deleted || bot.status === 'removed') return `${name} was removed.`;
  if (bot.blocked) return `You blocked ${name}.`;
  if (!bot.assigned) return `${name} is no longer in your contacts.`;
  if (bot.status === 'paused') return `${name} is paused.`;
  if (bot.status === 'new') return `${name} hasn’t connected yet.`;
  if (bot.status !== 'connected' && bot.status !== 'offline') return `${name} is unavailable.`;
}

// Group posts use the group’s reaction permissions even if the bot isn’t
// a personal contact. A direct bot chat can only react to the bot’s posts.
export function canReactToMessage(peer: Person | undefined, message: Message,
  capabilities: Pick<ChatsProps, 'canReact' | 'canReactToBots' | 'supportsCaptionReactions'>, target?: 'caption') {
  if (!capabilities.canReact || message.botNotice || (target && !capabilities.supportsCaptionReactions)) return false;
  return !peer?.bot || (!target && capabilities.canReactToBots === true && message.sender === peer.id &&
    message.status === 'received' && !botSendError(peer));
}

export function canSendBotPhoto(person: Person) {
  return !person.group && !person.saved && person.bot?.ownerPhotos === true &&
    !!person.bot.accessRevision && !botSendError(person);
}

export function canSendBotVoice(person: Person) {
  return !person.group && !person.saved && person.bot?.ownerVoice === true &&
    !!person.bot.accessRevision && !botSendError(person);
}

export function botVoiceNotice(person: Person) {
  return `${person.name} receives this recording. Its operator may process it outside Pepper.`;
}

// Hosting authority is explicit, independent of whether the bot can receive messages.
export function editableBotVersion(person?: Person) {
  if (!person?.bot || person.deleted || person.saved || person.group || person.bot.status === 'removed') return;
  const version = person.bot.profileVersion;
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > 0) return version;
}

export const botProfileConflict = 'This profile changed. Cancel and edit again to see the latest version.';

export function botDelivery(person: Person, message?: Pick<Message, 'status' | 'submissionId'>) {
  if (!person.bot || !message) return;
  // A bot's connection and typing lease are independent of each message receipt.
  if (message.status === 'saved' || message.status === 'sent') return 'Sent';
  if (message.status === 'failed') return message.submissionId ? 'Not sent' : 'Delivery expired or cancelled';
  if (message.status === 'delivered' || message.status === 'read') return 'Delivered';
}

// Never infer access from a DM, group seat, or owner status alone.
export function canSelectGroupBot(person: Person) {
  const { bot } = person;
  return !!bot?.assigned && !bot.blocked && !bot.pilot && !person.deleted && !person.saved && !person.group &&
    ['new', 'connected', 'offline'].includes(bot.status) &&
    typeof bot.operator === 'string' && !!bot.accessRevision && !!bot.groupCreationVersion && Number.isSafeInteger(bot.groupCreationVersion) && bot.groupCreationVersion > 0 &&
    (bot.profileVersion === undefined || bot.profileVersion === bot.groupCreationVersion) &&
    (bot.groupCreation === 'allowed' || (bot.groupCreation === 'approve' && !!editableBotVersion(person)));
}

export function currentGroupBotChoice(person: Person | undefined, choice: GroupBotChoice) {
  return !!person && canSelectGroupBot(person) && choice.id === person.id &&
    choice.operator === person.bot?.operator && choice.allowGroup === (person.bot?.groupCreation === 'approve') &&
    choice.profileVersion === person.bot?.groupCreationVersion && choice.accessRevision === person.bot?.accessRevision &&
    (choice.allowUpdates === false || (choice.allowUpdates === true && !!editableBotVersion(person)));
}

// Only a saved contact can grant a new, independent group authorization.
// A roster entry alone is never evidence of assignment.
export function canAddBot(person: Person, destination: Person, localId: string) {
  const { bot, id } = person;
  const { group } = destination;
  if (!bot?.assigned || bot.blocked || person.deleted || destination.deleted ||
      !group || group.creator !== localId || !['new', 'connected', 'offline'].includes(bot.status)) return false;
  const { members, pending = [] } = group;
  return members.length + pending.length < 10 &&
    !members.some(p => p.id === id) && !pending.some(p => p.id === id);
}

// A saved contact and a group seat have independent permissions.
export function groupBotPosting(group: Person | undefined, id: string, localId: string) {
  if (group?.deleted || group?.group?.creator !== localId) return;
  const member = group.group.members.find(p => p.id === id && !p.deleted);
  const posting = member?.bot?.posting;
  if (posting?.grant && (posting.destinationId === null || posting.destinationId)) return posting;
}

export const groupBotAccess = 'Bots see new text that mentions or replies to them and reactions to their own posts.';
export const botProfileAccess = 'This bot receives your direct messages and reactions to its posts. In groups, it also gets new text that mentions or replies to it. Group history and group attachments stay private. Its operator may process shared data outside Pepper, including with AI services.';

export function botReview({ name, bot }: Person, group: Person) {
  return `${name} is a bot run by ${bot?.operator || 'an external operator'}. In ${group.name}, it sees new text that mentions or replies to it and reactions to its own posts. It can’t see past messages or attachments. The operator may process this data outside Pepper, including with AI services.`;
}
