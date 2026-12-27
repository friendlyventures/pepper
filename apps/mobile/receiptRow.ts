import type { Message } from './model';

// History is chronological before the mobile list inverts it. Incoming
// replies don't move the receipt, and a search window can omit its owner.
export function receiptRow<T extends Pick<Message, 'sender' | 'botNotice'>>(rows: readonly T[], account: string, hasNewer: boolean) {
  if (!hasNewer) {
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].sender === account && !rows[i].botNotice) return rows[i];
    }
  }
}

// Shallow media moves the optional send clock into the footer. Avoid
// repeating the same minute there when the read time is also available.
export function receiptPrefix(edited: boolean, delivery: string, readTime: string, sentTime?: string) {
  if (!edited && !sentTime) return '';
  const note = [sentTime !== readTime && sentTime, edited && 'Edited'].filter(Boolean).join(' · ');
  return note && delivery ? note + ' · ' : note;
}
