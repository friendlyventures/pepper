import type { ChatAttachment, ChatImage } from '../../../mobile/model';

export type SavedShare = {
  id: string; account: string; text: string; media: ChatImage[];
  file?: Extract<ChatAttachment, { kind: 'file' }>; error?: string;
};
export type SavedShareInbox = {
  setAccount(account: string | null, largeFiles: boolean): Promise<boolean>;
  pending(account: string): Promise<SavedShare | null>;
  finish(id: string): Promise<void>;
};

// Listen before draining. A share can arrive while checking an empty inbox,
// or during a long conversion that outlives the current sign-in.
export function observeSavedShares(
  inbox: SavedShareInbox, account: string,
  subscribe: (wake: () => void) => { remove(): void },
  enqueue: (item: SavedShare) => void,
  notice: (message: string) => void,
  files: {
    largeFiles: boolean;
    hasQueuedUpload(id: string): boolean;
    discardFile(id: string): Promise<void>;
  },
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
      if (!await inbox.setAccount(account, files.largeFiles)) return;
      while (live && requested) {
        requested = false;
        let item: SavedShare | null;
        try {
          item = await inbox.pending(account);
        } catch (error) {
          // A foreground wake may have arrived during the failed read.
          if (requested) continue;
          throw error;
        }
        if (!item) continue;
        try {
          if (!live || item.account !== account) return;
          if (item.error) notice(item.error);
          else enqueue(item);
        } finally {
          // Each conversion stages a new copy. Only SQLite can tell us if
          // this is the committed copy, even when enqueue throws after commit.
          // An unavailable queue must leave the file intact for recovery.
          const id = item.file?.localFileId;
          if (id && !files.hasQueuedUpload(id)) void files.discardFile(id).catch(() => {});
        }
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
