import type { openDatabaseSync } from 'expo-sqlite';

import { classifyShared } from './classifyShared';
import type { Stored } from './mailbox';
import type { Message } from './model';
import { emptySharedCounts } from './sharedMedia';
import type { SharedCounts, SharedKind, SharedPage } from './sharedMedia';

type Position = { stamp: number; sequence: number };
type Indexed = Stored & { ordinal: number; url: string | null };

export function createSharedIndex(db: ReturnType<typeof openDatabaseSync>, decode: (row: Stored) => Message) {
  const fresh = !db.getFirstSync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='shared_items'");
  if (fresh) {
    db.withTransactionSync(() => db.execSync(`
      CREATE TABLE shared_items (
        sender TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        conversation TEXT NOT NULL, kind TEXT NOT NULL, stamp INTEGER NOT NULL,
        sequence INTEGER NOT NULL, url TEXT, PRIMARY KEY(sender,id,ordinal)
      ) WITHOUT ROWID;
      CREATE INDEX shared_chat ON shared_items(conversation,kind,stamp,sequence,ordinal);
      CREATE TABLE shared_backfill (
        conversation TEXT PRIMARY KEY, stamp INTEGER NOT NULL, sequence INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TRIGGER shared_erase AFTER DELETE ON history BEGIN
        DELETE FROM shared_items WHERE sender=OLD.sender AND id=OLD.id;
        DELETE FROM shared_backfill WHERE conversation=OLD.conversation
          AND NOT EXISTS (SELECT 1 FROM history WHERE conversation=OLD.conversation);
      END;
    `));
  }

  // Refresh pre-existing conversations once for the expanded link parser.
  // Keep message parsing in the same lazy, resumable batches as new indexes.
  if (fresh || db.getFirstSync<{ user_version: number }>('PRAGMA user_version')?.user_version === 0) {
    db.withTransactionSync(() => db.execSync(`
      INSERT OR REPLACE INTO shared_backfill SELECT DISTINCT conversation,0,0 FROM history INDEXED BY history_chat;
      PRAGMA user_version=1;
    `));
  }

  // A new counts object also invalidates the profile's loaded pages. Only
  // retain counts, never cache copies of the message body or attachment.
  const counts = new Map<string, SharedCounts>();

  // Batch a page into one bridge call. Join by scoped storage ID so ordering
  // and chat identity come from the same SQLite row as the transcript.
  function insert(entries: { sender: string; id: string; items: ReturnType<typeof classifyShared> }[]) {
    if (!entries.length) return;
    db.runSync(`INSERT OR REPLACE INTO shared_items
      SELECT h.sender,h.id,json_extract(e.value,'$.ordinal'),h.conversation,
        json_extract(e.value,'$.kind'),h.stamp,h.rowid,json_extract(e.value,'$.url')
      FROM json_each(?) m CROSS JOIN history h CROSS JOIN json_each(m.value,'$.items') e
      WHERE h.sender=json_extract(m.value,'$.sender') AND h.id=json_extract(m.value,'$.id')`,
      JSON.stringify(entries));
  }

  function index(peer: string, id: string, message: Message) {
    const items = classifyShared(message);
    // Message media is immutable. Only an edit can remove an indexed link.
    if (!items.length && !message.editedAt) return;
    counts.delete(peer);
    if (message.editedAt) db.runSync('DELETE FROM shared_items WHERE sender=? AND id=?', message.sender, id);
    if (items.length) insert([{ sender: message.sender, id, items }]);
  }

  // On upgrade, only visit the requested chat. Yield between batches and
  // commit the cursor alongside the entries so closing mid-scan is harmless.
  function backfill(peer: string) {
    const cursor = db.getFirstSync<Position>('SELECT stamp,sequence FROM shared_backfill WHERE conversation=?', peer);
    if (!cursor) return true;
    const rows = db.getAllSync<Position & { message: string; id: string }>(
      `SELECT stamp,rowid AS sequence,message,id FROM history WHERE conversation=?
       AND (stamp,rowid)>(?,?) ORDER BY stamp,rowid LIMIT 64`, peer, cursor.stamp, cursor.sequence);
    const entries = rows.flatMap(({ message, id }) => {
      const parsed: Message = JSON.parse(message);
      const items = classifyShared(parsed);
      return items.length ? [{ sender: parsed.sender, id, items }] : [];
    });
    db.withTransactionSync(() => {
      insert(entries);
      if (rows.length < 64) {
        db.runSync('DELETE FROM shared_backfill WHERE conversation=?', peer);
      } else {
        const last = rows[rows.length - 1];
        db.runSync('UPDATE shared_backfill SET stamp=?,sequence=? WHERE conversation=?', last.stamp, last.sequence, peer);
      }
    });
    return rows.length < 64;
  }

  function sharedCounts(peer: string): SharedCounts | undefined {
    const cached = counts.get(peer);
    if (cached) return cached;
    if (!backfill(peer)) return;
    const result = emptySharedCounts();
    const rows = db.getAllSync<{ kind: SharedKind; total: number }>(
      'SELECT kind,count(*) AS total FROM shared_items WHERE conversation=? GROUP BY kind', peer);
    for (const { kind, total } of rows) result[kind] = total;
    counts.set(peer, result);
    return result;
  }

  function sharedPage(peer: string, kind: SharedKind, before?: string, limit = 40): SharedPage {
    const [stamp, sequence, ordinal] = before ? before.split(':').map(Number) : [Number.MAX_SAFE_INTEGER, 0, 0];
    const size = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = db.getAllSync<Indexed>(`
      SELECT s.stamp,s.sequence,s.ordinal,s.url,h.message,h.pending,h.emoji,h.pendingCaption,h.captionEmoji,h.reactionChanges,h.pendingPreview,h.preview
      FROM shared_items s CROSS JOIN saved_messages h ON h.sender=s.sender AND h.id=s.id
      WHERE s.conversation=? AND s.kind=? AND (s.stamp,s.sequence,s.ordinal)<(?,?,?)
      ORDER BY s.stamp DESC,s.sequence DESC,s.ordinal DESC LIMIT ?
    `, peer, kind, stamp, sequence, ordinal, size + 1);
    const last = rows[size - 1];
    return {
      items: rows.slice(0, size).map(row => ({
        message: decode(row), ordinal: row.ordinal, url: row.url ?? undefined,
      })),
      next: rows.length > size ? [last.stamp, last.sequence, last.ordinal].join(':') : undefined,
    };
  }

  function invalidate(peer?: string) {
    if (peer === undefined) counts.clear();
    else counts.delete(peer);
  }

  return { index, sharedCounts, sharedPage, invalidate };
}
