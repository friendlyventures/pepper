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
  async function drain() {
    requested = true;
    if (draining) return;
    draining = true;
    try {
      while (live && requested) {
        requested = false;
        for (const reply of await native.pendingReplies()) {
          if (!live) return;
          const accepted = await handler(reply);
          await native.finishReply(reply.id, accepted);
        }
      }
    } catch {
      // Leave unacknowledged entries in the keychain for the next wake.
    } finally {
      draining = false;
    }
  }
  const replies = subscribe(drain);
  const foreground = AppState.addEventListener('change', state => { if (state === 'active') void drain(); });
  void drain();
  return { remove() { live = false; replies.remove(); foreground.remove(); } };
}
