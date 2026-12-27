// The official channel is never a peer. No home-provided URL, remote markup
// or user-supplied display name is trusted as part of Pepper News.
export const newsOrigin = 'https://updates.peppermessenger.com';
export const newsURL = newsOrigin + '/news.json';
export const newsLimit = 96 * 1024;

export type NewsPost = {
  id: number;
  publishedAt: number;
  title: string;
  body: string;
  media?: { image: string; video?: string; width: number; height: number; alt: string };
};

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function asset(value: unknown, pattern: RegExp) {
  const prefix = newsOrigin + '/news/';
  return typeof value === 'string' && value.startsWith(prefix) && pattern.test(value.slice(prefix.length));
}

export function parseNews(raw: string): NewsPost[] {
  if (raw.length > newsLimit) throw Error('News index too large');
  const { version, posts } = JSON.parse(raw);
  if (version !== 1 || !Array.isArray(posts) || posts.length > 60) throw Error('Invalid news index');
  let previous = 0;
  let date = 0;
  return posts.map(({ id, publishedAt, title, body, media }: NewsPost) => {
    if (!Number.isSafeInteger(id) || id <= previous || !Number.isSafeInteger(publishedAt) ||
        publishedAt <= 0 || publishedAt < date || !text(title, 90) || !text(body, 800)) {
      throw Error('Invalid news post');
    }
    previous = id;
    date = publishedAt;
    const post: NewsPost = { id, publishedAt, title, body };
    if (media !== undefined) {
      const { image, video, width, height, alt } = media;
      if (!asset(image, /^[a-f0-9]{64}\.(?:jpg|png)$/) ||
          (video !== undefined && !asset(video, /^[a-f0-9]{64}\.mp4$/)) ||
          !text(alt, 300) || ![width, height].every(n => Number.isInteger(n) && n >= 64 && n <= 4096) ||
          width > 3 * height || height > 3 * width) throw Error('Invalid news media');
      post.media = { image, ...(video && { video }), width, height, alt };
    }
    return post;
  });
}

type Snapshot = { posts: NewsPost[]; loading: boolean; failed: boolean };
type NewsIO = {
  load: (signal: AbortSignal) => Promise<string>;
  read: () => string | undefined;
  write: (raw: string) => void;
};

// One foreground request across list, rail, settings and detail. The cache
// contains public text only. Account preferences always come from the mailbox.
export function createNewsStore(io: NewsIO) {
  let snapshot: Snapshot = { posts: [], loading: false, failed: false };
  let hydrated = false;
  let due = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  function pause() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
    if (snapshot.loading) publish({ ...snapshot, loading: false });
  }
  async function refresh(force = false) {
    if (!listeners.size || pending) return;
    clearTimeout(timer);
    const wait = due - Date.now();
    if (!force && wait > 0) {
      timer = setTimeout(() => void refresh(), wait);
      return;
    }
    const controller = pending = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    publish({ ...snapshot, loading: true, failed: false });
    try {
      const raw = await io.load(controller.signal);
      if (pending !== controller) return;
      const posts = parseNews(raw);
      try { io.write(raw); } catch { /* A cache miss must not block delivery. */ }
      publish({ posts, loading: false, failed: false });
    } catch {
      if (pending === controller) publish({ ...snapshot, loading: false, failed: true });
    } finally {
      clearTimeout(timeout);
      if (pending === controller) {
        pending = undefined;
        const delay = snapshot.failed ? 5 * 60_000 : 30 * 60_000;
        due = Date.now() + delay;
        timer = setTimeout(() => void refresh(), delay);
      }
    }
  }
  return {
    subscribe(listener: () => void) {
      if (!hydrated) {
        hydrated = true;
        try {
          const cached = io.read();
          if (cached) snapshot = { ...snapshot, posts: parseNews(cached) };
        } catch { /* Ignore damaged or obsolete cache entries. */ }
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) pause();
      };
    },
    snapshot: () => snapshot,
    pause,
    refresh,
  };
}
