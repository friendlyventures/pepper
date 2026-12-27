import type { ChatAttachment, ChatImage } from '../../../mobile/model';

export type SavedShare = {
  id: string; account: string; text: string; media: ChatImage[];
  file?: Extract<ChatAttachment, { kind: 'file' }>; error?: string;
};
type Inbox = {
  setAccount(account: string | null): Promise<boolean>;
  pending(account: string): Promise<SavedShare | null>;
  finish(id: string): Promise<void>;
};

// Listen before draining. A share can arrive while checking an empty inbox,
// or during a long conversion that outlives the current sign-in.
export function observeSavedShares(
  inbox: Inbox, account: string,
  subscribe: (wake: () => void) => { remove(): void },
  enqueue: (item: SavedShare) => void,
  notice: (message: string) => void,
) {
  let live = true;
  let running = false;
  let requested = false;
  async function drain() {
    if (!live) return;
    requested = true;
    if (running) return;
    running = true;
    try {
      if (!await inbox.setAccount(account)) return;
      while (live && requested) {
        requested = false;
        const item = await inbox.pending(account);
        if (!live || !item) continue;
        if (item.account !== account) return;
        if (item.error) notice(item.error);
        else enqueue(item);
        // sendShare records the share ID and payload in one SQLite transaction.
        // A crash or failed cleanup can safely replay that same ID.
        await inbox.finish(item.id);
        requested = true;
      }
    } catch {
      if (live) notice('Couldn’t save the shared item. Pepper will retry when you return.');
    } finally {
      running = false;
    }
  }
  const listener = subscribe(drain);
  void drain();
  return () => { live = false; listener.remove(); };
}
