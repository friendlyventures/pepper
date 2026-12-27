import { openDatabaseSync } from 'expo-sqlite';
import { useCallback, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { useChat } from './chatContext';
import { createNewsStore, newsURL, newsLimit, type NewsPost } from './pepperNews';

export type { NewsPost } from './pepperNews';
export type PepperNews = {
  supported: boolean;
  subscribed: boolean;
  posts: NewsPost[];
  latest: NewsPost | undefined;
  unread: number;
  loading: boolean;
  failed: boolean;
  retry: () => void;
  setSubscribed: (value: boolean) => void;
  markRead: () => void;
};

const db = openDatabaseSync('passkey-mailbox.db');
const feed = createNewsStore({
  read() {
    db.execSync('CREATE TABLE IF NOT EXISTS pepper_news_cache (slot INTEGER PRIMARY KEY, body TEXT NOT NULL)');
    return db.getFirstSync<{body: string}>('SELECT body FROM pepper_news_cache WHERE slot=1')?.body;
  },
  write(raw) {
    db.runSync('INSERT OR REPLACE INTO pepper_news_cache VALUES (1, ?)', raw);
  },
  async load(signal) {
    const response = await fetch(newsURL, { credentials: 'omit', redirect: 'error', signal });
    if (!response.ok || (response.url && response.url !== newsURL) ||
        Number(response.headers.get('content-length')) > newsLimit) throw Error('News unavailable');
    return response.text();
  },
});

let subscribers = 0;
let lifecycle: { remove(): void } | undefined;
function active() {
  return AppState.currentState === 'active';
}
function subscribe(listener: () => void) {
  const unsubscribe = feed.subscribe(listener);
  if (++subscribers === 1) {
    lifecycle = AppState.addEventListener('change', state => {
      if (state === 'active') void feed.refresh();
      else feed.pause();
    });
    if (active()) void feed.refresh();
  }
  return () => {
    unsubscribe();
    if (--subscribers === 0) lifecycle?.remove();
  };
}

const idle = { posts: [] as NewsPost[], loading: false, failed: false };
const skip = () => () => {};
const empty = () => idle;
function retry() {
  if (active()) void feed.refresh(true);
}

export function usePepperNews(): PepperNews {
  const { news, setNewsSubscribed, readNews } = useChat();
  const subscribed = news?.subscribed === true;
  const { posts, loading, failed } = useSyncExternalStore(subscribed ? subscribe : skip, subscribed ? feed.snapshot : empty);
  const latest = posts[posts.length - 1];
  const through = news?.readThrough ?? 0;
  const unread = posts.reduce((count, post) => count + Number(post.id > through), 0);
  const markRead = useCallback(() => {
    if (latest && latest.id > through) readNews?.(latest.id);
  }, [latest, through, readNews]);
  const setSubscribed = useCallback((value: boolean) => setNewsSubscribed?.(value), [setNewsSubscribed]);
  return { supported: !!news, subscribed, posts, latest, unread, loading, failed, retry, markRead, setSubscribed };
}
