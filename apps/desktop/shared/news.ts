import type { NewsPost } from '../../mobile/pepperNews';

export const newsTitle = 'Pepper News';
export const newsDetail = 'Show new features and release notes in Chats.';
export const newsOptions = {
  label: 'Pepper News options',
  action: 'Unsubscribe',
  title: 'Unsubscribe from Pepper News?',
  detail: 'You can subscribe again in Settings → Chats.',
  cancel: 'Cancel',
} as const;
export const newsCardWidth = 384;
export const newsRowKey = 'channel:pepper-news';

export type NewsRow = { key: typeof newsRowKey; post: NewsPost };

// Merge only into the unpinned list. News has no recipient ID and must
// never appear in contact pickers, forwarding destinations or drafts.
export function withNews<T>(rows: T[], latest: NewsPost | undefined, time: (row: T) => number): (T | NewsRow)[] {
  if (!latest) return rows;
  const index = rows.findIndex(row => time(row) < latest.publishedAt);
  const result: (T | NewsRow)[] = rows.slice();
  result.splice(index < 0 ? rows.length : index, 0, { key: newsRowKey, post: latest });
  return result;
}

export function newsLabel(post: NewsPost, unread: number) {
  return [newsTitle, 'official channel', unread && unread + ' unread', post.title].filter(Boolean).join(', ');
}

export function newsDate(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
