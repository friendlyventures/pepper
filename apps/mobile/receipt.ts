import { botDelivery } from './bots';
import { isGroupId } from './groups';
import { localTime } from './localClock';
import type { ChatsProps, Message, Person } from './model';

export const sendingLabel = 'Sending';

export function canDiscardFailed(chat: ChatsProps, message: Message) {
  return !!chat.discardFailed && chat.connection !== 'revoked' && message.sender === chat.account.id && message.status === 'failed' &&
    !!message.submissionId && message.id === message.submissionId;
}

// A pending receipt may wake the existing writer. Only a rejected message
// gets the separate "Not sent" action that changes its durable state.
export function pendingReceipt({ connection, retryingSend, reconnect, catchingUp }: ChatsProps) {
  // The first page proves the route is back even if more pages are needed
  // before the mailbox goes online. Don't interrupt that sync with a wake.
  if (catchingUp && (connection === 'offline' || connection === 'connecting')) {
    return { caption: 'Queued', label: 'Queued. Updating messages.', wake: undefined };
  }
  if (connection === 'offline' && reconnect) {
    return { caption: 'Queued', action: 'Reconnect', label: 'Queued. Reconnect now. Retrying automatically.', wake: reconnect };
  }
  const caption = connection === 'revoked' ? 'Not connected'
    : connection === 'offline' ? 'Reconnecting…'
    : retryingSend ? 'Retrying…'
    : connection === 'connecting' ? 'Connecting…' : '';
  return {
    caption,
    label: caption ? 'Queued. ' + caption : sendingLabel,
    wake: caption && connection !== 'revoked' ? reconnect : undefined,
  };
}
const labels = {
  queued: sendingLabel,
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not sent',
  received: '',
} as const;

// Older nodes and cached DMs use "sent" for destination storage. In a
// group it only confirms the sender's copy until every destination stores
// the post. The node aggregates group delivery and read acknowledgements.
export function receiptFor({ recipient, status: wire }: Pick<Message, 'recipient' | 'status'>) {
  const status = wire === 'saved' ? 'sent'
    : wire === 'sent' && !isGroupId(recipient) ? 'delivered' : wire;
  return { status, label: labels[status], doubleCheck: status === 'delivered' || status === 'read' };
}

export type ReceiptInfo = NonNullable<ReturnType<typeof inboxReceipt>>;

// A bot DM has no human read state. Use the same single/double checkmarks
// as other chats, but only show delivery after the worker confirms receipt.
export function inboxReceipt(person: Person, last: Message | undefined, accountId: string) {
  if (!last || last.sender !== accountId || last.botNotice || person.deleted ||
      (person.saved && last.status !== 'queued' && last.status !== 'failed')) return;
  if (!person.bot) return receiptFor(last);
  const status = last.status === 'read' ? 'delivered' : last.status === 'sent' ? 'saved' : last.status;
  const receipt = receiptFor({ recipient: last.recipient, status });
  return { ...receipt, label: botDelivery(person, last) ?? receipt.label };
}

export function readReceiptTime({ status, readAt }: Pick<Message, 'status' | 'readAt'>): string {
  // A legacy receipt may be known to have been read without knowing when.
  if (status !== 'read' || typeof readAt !== 'number' || !Number.isSafeInteger(readAt)
      || readAt <= 0 || readAt > 8_640_000_000_000_000) return '';
  return localTime(readAt);
}
