import { buildVideoPreview } from './videoPreview';
import { primaryVideoInfo } from './videoExport';
import type { DownloadSink } from './largeFiles';
import type { Message } from './model';

type Visible = () => boolean;
type Reader = (offset: number) => Promise<string>;
type Pending = { viewers: Visible[]; work: Promise<string | undefined> };

// Keep previews independent of the platform's playback leases. Only visible
// rows may make speculative reads and duplicate tiles share a single request.
export function videoPosters(
  lookup: (message: Message) => string | undefined,
  cached: (token: string) => string | null | undefined,
  store: (token: string, preview: string) => void,
  schedule: (message: Message, read: (fetch: Reader) => Promise<string | undefined>) => Promise<string | undefined>,
) {
  const pending = new Map<string, Pending>();
  const primarySize = (message: Message) =>
    message.image?.hdrSize === undefined ? message.image!.size! : primaryVideoInfo(message).end;

  async function generate(message: Message, token: string, active: Visible, fetch: Reader) {
    const valid = () => active() && lookup(message) === token;
    const preview = await buildVideoPreview(primarySize(message), async offset => {
      if (!valid()) throw new Error('Preview no longer visible.');
      return fetch(offset);
    });
    if (!valid()) return;
    try { store(token, preview); } catch { /* A full cache shouldn't hide a usable preview. */ }
    return preview;
  }

  return {
    async load(message: Message, visible: Visible, cacheOnly: boolean) {
      try {
        if (!visible()) return;
        if (message.status === 'queued' || message.status === 'failed') {
          return await schedule(message, async read => {
            const preview = await buildVideoPreview(primarySize(message), offset => {
              if (!visible()) throw new Error('Preview no longer visible.');
              return read(offset);
            });
            return visible() ? preview : undefined;
          });
        }
        const token = lookup(message);
        if (!token) return;
        const poster = cached(token);
        if (poster) return poster;
        if (cacheOnly) return;
        const current = pending.get(token);
        if (current) {
          current.viewers.push(visible);
          return await current.work;
        }
        const viewers = [visible];
        const active = () => viewers.some(viewer => viewer());
        const work = schedule(message, fetch => generate(message, token, active, fetch))
          .finally(() => pending.delete(token));
        pending.set(token, { viewers, work });
        return await work;
      } catch { /* Playback stays available when an older clip has no usable preview. */ }
    },

    // With data savings enabled the first read is explicit playback. Keep
    // just the head and tail of the primary MP4 while it passes the player,
    // never fetch another chunk for a poster or delay handoff to the decoder.
    async download(message: Message, sink: DownloadSink, transfer: (target: DownloadSink) => Promise<void>) {
      const token = lookup(message);
      if (!token || cached(token)) return transfer(sink);
      const chunk = 1024 ** 2;
      const tail = Math.floor((primarySize(message) - 1) / chunk) * chunk;
      const pages = new Map<number, string>();
      await transfer({
        active: sink.active,
        async write(offset, data) {
          await sink.write(offset, data);
          if (offset < 2 * chunk || (offset >= tail - chunk && offset <= tail)) pages.set(offset, data);
        },
      });
      void generate(message, token, () => true, async offset => {
        const data = pages.get(offset);
        if (!data) throw new Error('Unavailable video sample.');
        return data;
      }).catch(() => {});
    },
  };
}
