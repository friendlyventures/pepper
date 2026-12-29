import { createContext } from 'react';
import { galleryKey } from '../../../mobile/mediaGallery';
import type { Message } from '../../../mobile/model';

// One pair of bounded caches per signed-in Inbox. Paging through search
// results mustn't evict the posters for conversations.
export class GifPosters {
  private frames = new Map<string, string>();
  private listeners = new Set<(key: string) => void>();

  subscribe(key: string, notify: () => void) {
    const changed = (updated: string) => { if (key === updated) notify(); };
    this.listeners.add(changed);
    return () => { this.listeners.delete(changed); };
  }

  get(key: string) {
    return this.frames.get(key);
  }

  put(key: string, frame: string | undefined) {
    if (!frame || this.frames.has(key)) return;
    if (this.frames.size >= 96) this.frames.delete(this.frames.keys().next().value!);
    this.frames.set(key, frame);
    for (const changed of this.listeners) changed(key);
  }

  capture(key: string, source: HTMLVideoElement | HTMLImageElement, edge = 32) {
    if (this.frames.has(key)) return;
    const [w, h] = source instanceof HTMLVideoElement
      ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
    if (!w || !h) return;
    try {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, edge / Math.max(w, h));
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      this.put(key, canvas.toDataURL('image/jpeg', 0.6));
    } catch {
      // A missing poster must never block playback or sending.
    }
  }
}

export const GifPosterContext = createContext<{ previews: GifPosters; messages: GifPosters } | null>(null);

export function posterKey(message: Message) {
  return message.recipient + ':' + galleryKey(message);
}
