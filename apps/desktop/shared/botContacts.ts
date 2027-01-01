import { botDelivery, botVoiceNotice, canAddBot, canSelectGroupBot, canSendBotPhoto, canSendBotVoice } from '../../mobile/bots';
import type { ChatsProps, Message, Person } from '../../mobile/model';
import type { Draft } from './composer';

export { newChatContacts } from '../../mobile/screens/recipients.ts';

export function groupChoices(chat: ChatsProps, target: Person | undefined, selected: string[]) {
  const { members = [], pending = [] } = target?.group ?? {};
  const taken = new Set([chat.account.id, ...members.map(p => p.id), ...pending.map(p => p.id)]);
  const choices = chat.contacts.filter(p => !p.saved && !p.group && !p.deleted && !taken.has(p.id) &&
    (!p.bot || (chat.bots && (target ? canAddBot(p, target, chat.account.id) : canSelectGroupBot(p)))));
  // Only human IDs can reach the normal invitation and creation APIs,
  // even when a paired device edits the roster during selection.
  const people = selected.filter(id => choices.some(p => !p.bot && p.id === id));
  return { choices, members: people, count: taken.size + people.length };
}

// Check again at send time. A draft can outlive a bot's grant or assignment.
export function botMediaError(peer: Person, { text, images, attachment, botPhotoRevision, botVoiceRevision }: Partial<Draft>) {
  if (!attachment && !images?.length) return;
  if (!peer.bot && !botPhotoRevision && !botVoiceRevision) return;
  if (attachment?.kind === 'voice') {
    if (!canSendBotVoice(peer)) return 'Voice messages aren’t available in this chat.';
    if (!botVoiceRevision || botVoiceRevision !== peer.bot?.accessRevision) {
      return 'Bot access changed. Remove the recording and record it again.';
    }
    if (text?.trim() || images?.length) return 'Send the recording on its own.';
    return;
  }
  if (!canSendBotPhoto(peer)) return 'Photos aren’t available in this chat.';
  if (attachment || images?.length !== 1 || images[0].kind) return 'Choose one still photo.';
  if (!botPhotoRevision || botPhotoRevision !== peer.bot?.accessRevision) {
    return 'Bot access changed. Remove the photo and attach it again.';
  }
}

// A bot voice message cannot have a caption. Keep the editor mounted for
// keyboard focus and the send animation without reserving a full line.
export const botVoiceEditorSize = { minHeight: 6, maxHeight: 6 };

export function botVoiceComposer(peer: Person, draft: Draft, recording: boolean, editing: boolean) {
  const voice = !editing && draft.attachment?.kind === 'voice';
  return {
    botRecording: !!peer.bot && !editing && !draft.text && (recording || voice),
    invalidVoice: voice && !!botMediaError(peer, draft),
  };
}

export function botAudience(peer: Person, draft: Draft) {
  const { reply, mentions } = draft;
  if ((peer.bot || draft.botVoiceRevision) && draft.attachment?.kind === 'voice') {
    return botMediaError(peer, draft) ?? botVoiceNotice(peer);
  }
  if ((peer.bot || draft.botPhotoRevision) && draft.images?.length) {
    return botMediaError(peer, draft) ?? `Photos go to ${peer.name}.`;
  }
  if (!peer.group || (!reply && !mentions?.length)) return;
  const bots = peer.group.members.filter(p => p.bot && (reply?.sender === p.id || mentions?.some(m => m.id === p.id)));
  if (!bots.length) return;
  if (bots.length > 1) return 'These bots receive this text. Their operators may process it outside Pepper.';
  const [bot] = bots;
  if (bot.bot?.status === 'paused') return bot.name + ' is paused.';
  if (bot.bot?.status === 'new') return bot.name + ' hasn’t connected yet.';
  return bot.name + ' receives this text. Its operator may process it outside Pepper.';
}

export function deliveryCaption(peer: Person, message: Message, label: string) {
  if (!peer.bot || message.status === 'queued') return label;
  return botDelivery(peer, message) ?? 'Sent';
}

export function botSearchHit(person: Person, message?: Message) {
  return !!(person.bot || message?.botAuthorName || person.group?.members.some(p => p.id === message?.sender && p.bot));
}

export function reviewPair(chat: ChatsProps, id: string, group: string) {
  const bot = chat.contacts.find(p => p.id === id);
  const target = chat.contacts.find(p => p.id === group);
  if (chat.bots && bot?.bot?.accessRevision && target && canAddBot(bot, target, chat.account.id)) return { bot, target };
}

export function sameReview(choice: ReturnType<typeof reviewPair>, current: ReturnType<typeof reviewPair>) {
  return !!(choice && current && choice.bot.id === current.bot.id && choice.target.id === current.target.id &&
    choice.bot.name === current.bot.name && choice.target.name === current.target.name &&
    choice.bot.bot?.operator === current.bot.bot?.operator &&
    choice.bot.bot?.accessRevision === current.bot.bot?.accessRevision);
}
