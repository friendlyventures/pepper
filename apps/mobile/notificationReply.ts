import * as mail from './mailbox';
import type { Device, Message } from './model';
import { NodeError, rejected, submit } from './nodeApi';

export type NativeReply = { id: string; target: string; text: string };
export type NotificationReply = { id: string; peer: string; text: string };
export type ReplyHandler = (reply: NotificationReply) => Promise<boolean>;

// A notification action can wake JS while regular sync is suspended.
// Reserve its first attempt so resuming the app cannot post it twice.
const sending = new Set<string>();
export function sendingReply(id: string) {
  return sending.has(id);
}

export async function sendNotificationReply(device: Device, reply: NotificationReply, changed?: () => void) {
  let draft;
  try {
    draft = mail.enqueueNotificationReply(device, reply);
  } catch {
    return false;
  }
  if (!draft) return true;
  // Leave time to finish the native response (15s on Apple, 30s on Android).
  // A slow request can finish later. SQLite already owns this submission ID.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      flush(device, draft, changed),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), 10_000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function flush(device: Device, draft: Message, changed?: () => void) {
  sending.add(draft.id);
  try {
    changed?.();
    const { message } = await submit(device, { ...draft, image: undefined, attachment: undefined });
    // A sync, membership change or logout may have retired the draft in flight.
    if (mail.pendingDraft(draft.id) && message.sender === device.account.id &&
        message.recipient === draft.recipient && message.submissionId === draft.id) {
      mail.accepted(device, message);
    }
  } catch (error) {
    // The outbox owns retries after a timeout, interruption or offline launch.
    if (rejected(error) || (error instanceof NodeError && error.status === 401)) {
      mail.markFailed(draft.id, true);
      return false;
    }
  } finally {
    sending.delete(draft.id);
    changed?.();
  }
  return true;
}
