import { useEffect, useState } from 'react';

import { useChat } from './chatContext';
import { canPreviewFile, type FilePreview } from './filePreview';
import type { ChatsProps, Message } from './model';

type Load = NonNullable<ChatsProps['loadFilePreview']>;
type Visible = () => boolean;

// Message IDs can overlap across direct and group conversations. Never use
// the local submission ID, which is replaced when the node accepts a file.
function previewKey({ sender, recipient, id }: Message) {
  return JSON.stringify([sender, recipient, id]);
}

// One small in-memory cache per paired session. A second surface (e.g. shared
// files) can keep a queued preview alive after the transcript row disappears.
export function createFilePreviewLoader(fetch: (message: Message, visible: Visible) => Promise<FilePreview>): Load {
  const cache = new Map<string, FilePreview>();
  const pending = new Map<string, { readers: Set<Visible>; result: Promise<FilePreview> }>();
  return async (message, active = () => true) => {
    if (!active()) return {};
    const key = previewKey(message);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return cached;
    }
    let entry = pending.get(key);
    if (!entry) {
      const readers = new Set([active]);
      const visible = () => Array.from(readers).some(check => check());
      const result = fetch(message, visible).then(preview => {
        if (visible()) {
          // Cache an empty successful result too, e.g. a book with no cover.
          cache.set(key, preview);
          if (cache.size > 24) cache.delete(cache.keys().next().value!);
        }
        return preview;
      }).finally(() => pending.delete(key));
      entry = { readers, result };
      pending.set(key, entry);
    } else entry.readers.add(active);
    const preview = await entry.result;
    return active() ? preview : {};
  };
}

export function useFilePreview(message: Message): FilePreview | undefined {
  const { loadFilePreview: load, connection } = useChat();
  const [current, setCurrent] = useState<{ key: string; load: Load; preview: FilePreview }>();
  const key = load && message.attachment && canPreviewFile(message.attachment) &&
    !message.image && !message.notificationPreview && message.status !== 'queued' && message.status !== 'failed'
    ? previewKey(message) : undefined;
  const shown = current && current.load === load && current.key === key ? current.preview : undefined;
  useEffect(() => {
    if (!load || !key || shown || connection !== 'online') return;
    let visible = true;
    void load(message, () => visible).then(preview => {
      if (visible) setCurrent({ key, load, preview });
    }).catch(() => {
      // An unavailable preview must never take away the file or its actions.
    });
    return () => { visible = false; };
  }, [load, key, shown, connection, message]);
  return shown;
}
