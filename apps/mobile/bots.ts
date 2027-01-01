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
  return availableContact(person) && typeof bot?.operator === 'string' &&
    !!bot.groupCreationVersion && Number.isSafeInteger(bot.groupCreationVersion) && bot.groupCreationVersion > 0 &&
    (bot.profileVersion === undefined || bot.profileVersion === bot.groupCreationVersion) &&
    (bot.groupCreation === 'allowed' || (bot.groupCreation === 'approve' && !!editableBotVersion(person)));
}

export function currentGroupBotChoice(person: Person | undefined, choice: GroupBotChoice) {
  return !!person && canSelectGroupBot(person) && choice.id === person.id &&
    choice.operator === person.bot?.operator && choice.allowGroup === (person.bot?.groupCreation === 'approve') &&
    choice.profileVersion === person.bot?.groupCreationVersion && choice.accessRevision === person.bot?.accessRevision &&
    (choice.allowUpdates === false || (choice.allowUpdates === true && !!editableBotVersion(person)));
}

export function groupBotChoice(person: Person, allowUpdates = false): GroupBotChoice | undefined {
  const { bot } = person;
  if (!canSelectGroupBot(person) || !bot?.accessRevision || !bot.groupCreationVersion ||
      (allowUpdates && !editableBotVersion(person))) return;
  return {
    id: person.id, operator: bot.operator, profileVersion: bot.groupCreationVersion,
    accessRevision: bot.accessRevision, allowGroup: bot.groupCreation === 'approve', allowUpdates,
  };
}

// A seat in another group is not a direct contact. Older nodes can still
// add a previously permitted bot, but cannot extend access in this dialog.
function availableContact({ bot, saved, group, deleted }: Person) {
  return !!bot?.assigned && !!bot.accessRevision && !bot.blocked && !bot.pilot && !deleted && !saved && !group &&
    ['new', 'connected', 'offline'].includes(bot.status);
}

function hasRoom({ id }: Person, destination: Person, localId: string) {
  const { group } = destination;
  if (!group || destination.deleted || group.creator !== localId) return false;
  const { members, pending = [] } = group;
  return members.length + pending.length < 10 &&
    !members.some(p => p.id === id) && !pending.some(p => p.id === id);
}

export function canAddBot(person: Person, destination: Person, localId: string) {
  const revision = destination.group?.botAdditionRevision;
  return hasRoom(person, destination, localId) && (revision === undefined
    ? availableContact(person)
    : typeof revision === 'string' && !!revision && canSelectGroupBot(person));
}

export function botInviteRestriction(person: Person, contacts: Person[], localId: string) {
  if (!availableContact(person) || person.bot?.groupCreation !== undefined ||
      !contacts.some(p => p.group?.botAdditionRevision && hasRoom(person, p, localId))) return;
  return 'This contact isn’t available for groups. Ask its operator to check group access.';
}

export function groupBotReview({ name, bot }: Person, approval: boolean) {
  const audience = approval ? 'Allow ' + name + ' in this group only. Everyone here will see it.'
    : 'Everyone here will see ' + name + '.';
  return {
    explanation: audience + ' It receives mentions, replies and reactions to its posts, but can’t read past messages or attachments. ' +
      (bot?.operator || 'An external operator') + ' runs ' + name + ' and may process this data outside Pepper, including with AI.',
    updatesHint: 'Let ' + name + ' post without a mention or reply. Shared tabs need this and separate approval.',
    confirmLabel: approval ? 'Approve and add' : 'Add to group',
  };
}

export function reviewPair(chat: ChatsProps, id: string, group: string) {
  const bot = chat.contacts.find(p => p.id === id);
  const target = chat.contacts.find(p => p.id === group);
  if (chat.bots && bot && target && canAddBot(bot, target, chat.account.id)) return { bot, target };
}

export function sameReview(choice: ReturnType<typeof reviewPair>, current: ReturnType<typeof reviewPair>) {
  if (!choice || !current) return false;
  const before = choice.bot.bot;
  const after = current.bot.bot;
  return choice.bot.id === current.bot.id && choice.target.id === current.target.id &&
    choice.bot.name === current.bot.name && choice.target.name === current.target.name &&
    before?.operator === after?.operator && before?.accessRevision === after?.accessRevision &&
    before?.profileVersion === after?.profileVersion && before?.groupCreation === after?.groupCreation &&
    before?.groupCreationVersion === after?.groupCreationVersion &&
    choice.target.group?.creator === current.target.group?.creator &&
    choice.target.group?.botAdditionRevision === current.target.group?.botAdditionRevision &&
    choice.target.group?.botAccessRevision === current.target.group?.botAccessRevision;
}

// The legacy endpoint used the same conflict for missing group approval,
// an incompatible member and an unreachable node. Never infer which one.
export function botInviteFailure(status: number | undefined, reviewed: boolean, owner: boolean) {
  if (status === 401 || status === 410) return 'This session has ended. Reconnect to your node.';
  if (status === 403) return 'Only the group owner can add an assigned contact. Check group ownership and contact access.';
  if (status === 429) return 'Check the group size limit, including pending invitations.';
  if (status === 400 || status === 404) return 'Update your node and review group access again.';
  if (!reviewed && status === 409) {
    const access = owner ? 'Open Manage node → Bots, choose this bot and check Edit access for this group.' : 'Ask the operator to check group access.';
    return access + ' Members’ and invitees’ nodes must be online and up to date.';
  }
  if (reviewed) {
    if (status === 428) return 'This contact needs permission for this group. Go back and review access again.';
    if (status === 412) return 'The contact or group changed. Go back and review access again.';
    if (status === 409) return 'This contact may already be in the group. Check the members before trying again.';
    if (status === 422) return 'A member’s or invitee’s node doesn’t support this request. Ask them to update Pepper Node.';
    if (status === 503) return 'Couldn’t reach a member’s or invitee’s node. Try again when their node is online.';
  }
  return 'Couldn’t confirm the addition. Check the group and your connection before trying again.';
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
