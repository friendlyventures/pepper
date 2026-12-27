import type { openDatabaseSync } from 'expo-sqlite';

type Row = { peer: string; total: number; recent: string | null };
const account = ''; // Carries any part of an older node's total without a per-chat breakdown.

export function createUnreadStore(db: ReturnType<typeof openDatabaseSync>) {
  // Project only a confirmed snapshot. Receiving history during catch-up is
  // not evidence that those messages are unread on the account.
  function project(peer: string, total: number, recent: string) {
    if (!total && peer !== account) {
      db.runSync('DELETE FROM unread_counts WHERE peer=?', peer);
      return;
    }
    // Keep exact IDs and estimate only the older tail, or all of it on
    // count-only nodes. Two stable receipt IDs bound that tail so a large
    // backlog never needs a duplicate archive. Later arrivals are outside
    // the interval. Neither the estimate nor a sync updates a read receipt.
    db.runSync(`WITH exact AS (
        SELECT r.rowid AS seq, r.seen FROM json_each(?) j
        CROSS JOIN receipts r ON r.peer=? AND r.id=j.value
      ), tail AS (
        SELECT rowid AS seq FROM receipts
        WHERE peer=? AND seen=0 AND rowid NOT IN (SELECT seq FROM exact)
        ORDER BY rowid DESC LIMIT ? - json_array_length(?)
      )
      INSERT OR REPLACE INTO unread_counts(peer,total,recent,first_id,last_id)
      SELECT ?, ? - (SELECT count(*) FROM exact WHERE seen=1), ?,
        (SELECT id FROM receipts WHERE rowid=(SELECT min(seq) FROM tail)),
        (SELECT id FROM receipts WHERE peer=? AND seen=0 ORDER BY rowid DESC LIMIT 1)`,
      recent, peer, peer, total, recent, peer, total, recent, peer);
  }

  if (!db.getFirstSync("SELECT 1 FROM sqlite_master WHERE type='table' AND name='unread_counts'")) {
    db.withTransactionSync(() => {
      db.execSync(`
        CREATE TABLE unread_counts (
          peer TEXT PRIMARY KEY, total INTEGER NOT NULL, recent TEXT NOT NULL,
          first_id TEXT, last_id TEXT, dirty INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;
        CREATE TABLE reaction_reads (entry INTEGER PRIMARY KEY, peer TEXT NOT NULL, pending INTEGER NOT NULL);
        CREATE INDEX receipts_unseen ON receipts(peer) WHERE seen=0;
        CREATE INDEX receipts_pending_reads ON receipts(peer) WHERE pending=1 AND seen=1;
        CREATE INDEX receipts_batch ON receipts(peer,seen DESC) WHERE pending=1;
        DROP INDEX IF EXISTS receipts_pending;
        CREATE TRIGGER local_read AFTER UPDATE OF seen ON receipts WHEN old.seen=0 AND new.seen=1 BEGIN
          UPDATE unread_counts SET total=total-1 WHERE peer=old.peer AND total>0 AND
            (old.id IN (SELECT value FROM json_each(recent)) OR old.rowid BETWEEN
              (SELECT rowid FROM receipts WHERE peer=old.peer AND id=first_id) AND
              (SELECT rowid FROM receipts WHERE peer=old.peer AND id=last_id));
        END;
        CREATE TRIGGER local_remove BEFORE DELETE ON receipts BEGIN
          UPDATE unread_counts SET total=total-1 WHERE peer=old.peer AND old.seen=0 AND total>0 AND
            (old.id IN (SELECT value FROM json_each(recent)) OR old.rowid BETWEEN
              (SELECT rowid FROM receipts WHERE peer=old.peer AND id=first_id) AND
              (SELECT rowid FROM receipts WHERE peer=old.peer AND id=last_id));
          -- Keep endpoints resolvable across deletion, rowid reuse and VACUUM.
          UPDATE unread_counts SET
            first_id=CASE WHEN old.id<>first_id THEN first_id WHEN first_id<>last_id THEN
              (SELECT id FROM receipts WHERE peer=old.peer AND seen=0 AND rowid>old.rowid AND
                rowid <= (SELECT rowid FROM receipts WHERE peer=old.peer AND id=last_id) ORDER BY rowid LIMIT 1) END,
            last_id=CASE WHEN old.id<>last_id THEN last_id WHEN first_id<>last_id THEN
              (SELECT id FROM receipts WHERE peer=old.peer AND seen=0 AND rowid<old.rowid AND
                rowid >= (SELECT rowid FROM receipts WHERE peer=old.peer AND id=first_id) ORDER BY rowid DESC LIMIT 1) END
          WHERE peer=old.peer AND old.id IN (first_id,last_id);
        END;
        -- Invalidate the estimated tail when an arrival and a read can
        -- cancel out, even on a node returning only per-peer totals.
        CREATE TRIGGER local_arrival AFTER INSERT ON receipts BEGIN
          UPDATE unread_counts SET dirty=1 WHERE peer=new.peer AND dirty=0;
        END;
        CREATE TRIGGER discard_unread AFTER DELETE ON device BEGIN
          DELETE FROM unread_counts;
          DELETE FROM reaction_reads;
        END;
      `);
      // Legacy clients persisted group counts only. Their unsent reads
      // already live in receipts, so don't surface those messages again.
      const rows = db.getAllSync<{peer: string; total: number}>(`
        SELECT j.key AS peer, j.value - (SELECT count(*) FROM receipts
          WHERE peer=j.key AND pending=1 AND seen=1) AS total
        FROM group_state, json_each(group_state.unread) j WHERE j.type='integer'`);
      for (const { peer, total } of rows) if (peer && total > 0) project(peer, total, '[]');
    });
  }

  function rows() {
    return db.getAllSync<Row>('SELECT peer,total,CASE WHEN dirty=0 THEN recent END AS recent FROM unread_counts');
  }

  function unreadState() {
    const unreadByPeer: Record<string, number> = {};
    let extra: number | undefined;
    let known = 0;
    for (const { peer, total } of rows()) {
      if (peer === account) extra = total;
      else if (total > 0) {
        unreadByPeer[peer] = total;
        known += total;
      }
    }
    return { unreadCount: extra === undefined ? undefined : known + extra, unreadByPeer };
  }

  // Called after both logs catch up. Compare compact per-chat metadata so
  // an ordinary poll neither scans the archive nor starts a write transaction.
  function reconcileUnread(counts: Record<string, number>, total: number, unreadIds?: Record<string, string[]>) {
    const prior = new Map(rows().map(row => [row.peer, row]));
    const changes: { peer: string; total: number; recent: string }[] = [];
    function compare(peer: string, count: number, recent: string) {
      const old = prior.get(peer);
      if (!old || old.total !== count || old.recent !== recent) changes.push({ peer, total: count, recent });
      prior.delete(peer);
    }
    let extra = total;
    for (const [peer, count] of Object.entries(counts)) {
      if (!peer || !count) continue;
      extra -= count;
      const ids = unreadIds?.[peer];
      const valid = Array.isArray(ids) && ids.length <= Math.min(count, 128) &&
        ids.every(id => typeof id === 'string' && !!id) && new Set(ids).size === ids.length;
      compare(peer, count, valid ? JSON.stringify(ids) : '[]');
    }
    compare(account, Math.max(0, extra), '[]');
    if (changes.length || prior.size) {
      db.withTransactionSync(() => {
        for (const peer of prior.keys()) project(peer, 0, '[]');
        for (const row of changes) project(row.peer, row.total, row.recent);
      });
    }
    return unreadState();
  }

  return { unreadState, reconcileUnread };
}
