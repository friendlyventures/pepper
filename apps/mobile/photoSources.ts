import type { Message } from './model';

// Cache immutable, committed stills only. An outbox submission may become
// a different file on acceptance, even though its gallery key stays stable.
export function photoSourceKey(message: Message) {
  const { image, sender, recipient, id, status } = message;
  if (!image || image.kind || message.notificationPreview || status === 'queued' || status === 'failed') return;
  return JSON.stringify([sender, recipient, id, image.size, image.motionSize, image.hdrSize,
    image.width, image.height, message.accessRevision, message.botAccessRevision]);
}

// Short-lived references to already loaded data URIs, scoped to one image
// loader. Limit both count and encoded bytes (ASCII), including paired media.
const budget = 8 * 1024 * 1024;
export function createPhotoSources() {
  const sources = new Map<string, string>();
  let bytes = 0;
  function drop(key: string) {
    bytes -= sources.get(key)?.length ?? 0;
    sources.delete(key);
  }
  return {
    get(key?: string) {
      return key ? sources.get(key) : undefined;
    },
    put(key: string, uri: string) {
      drop(key);
      if (uri.length > budget) return;
      sources.set(key, uri);
      bytes += uri.length;
      while (sources.size > 12 || bytes > budget) drop(sources.keys().next().value!);
    },
    remove(key: string, uri: string) {
      if (sources.get(key) === uri) drop(key);
    },
  };
}
