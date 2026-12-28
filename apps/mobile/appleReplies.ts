import { AppState } from 'react-native';
import type { NativeReply } from './notificationReply';

type Listener = { remove(): void };
type ReplyStore = {
  pendingReplies(): Promise<NativeReply[]>;
  finishReply(id: string, accepted: boolean): Promise<void>;
};

// Subscribe before reading. A native response can arrive before the bridge
// starts, while the handler is awaiting a send, or during an OTA reload.
export function observeReplies(
  native: ReplyStore,
  subscribe: (wake: () => void) => Listener,
  handler: (reply: NativeReply) => Promise<boolean>,
): Listener {
  if (typeof native.pendingReplies !== 'function') return { remove() {} };
  let live = true;
  let draining = false;
  let requested = false;
  // A failed keychain delete must retry the original acknowledgement,
  // including a rejection, without submitting the same reply again.
  const awaitingCleanup = new Map<string, boolean>();
  async function drain() {
    if (!live) return;
    requested = true;
    if (draining) return;
    draining = true;
    try {
      while (live && requested) {
        requested = false;
        let pending: NativeReply[];
        try {
          pending = await native.pendingReplies();
        } catch {
          // Only a wake received during this read can request another pass.
          continue;
        }
        if (!live) return;
        // A partial read can omit a locked item. Only successful cleanup
        // or stopping this observer retires its acknowledgement.
        for (const reply of pending) {
          if (!live) return;
          try {
            const accepted = awaitingCleanup.get(reply.id) ?? await handler(reply);
            if (!live) return;
            awaitingCleanup.set(reply.id, accepted);
            await native.finishReply(reply.id, accepted);
            awaitingCleanup.delete(reply.id);
          } catch {
            // Leave this reply for the next wake and finish the rest of the batch.
          }
        }
      }
    } finally {
      draining = false;
    }
  }
  const replies = subscribe(drain);
  const foreground = AppState.addEventListener('change', state => { if (state === 'active') void drain(); });
  void drain();
  return { remove() { live = false; awaitingCleanup.clear(); replies.remove(); foreground.remove(); } };
}
