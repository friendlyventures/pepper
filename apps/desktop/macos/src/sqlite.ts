import { storage, unwrap } from './secureStore';

type Bind = string | number | null;

function execSync(sql: string) {
  unwrap(storage.exec(sql));
}

function getAllSync<T>(sql: string, ...args: Bind[]): T[] {
  return unwrap<{ rows: T[] }>(storage.query(sql, args)).rows;
}

export function openDatabaseSync(name: string) {
  if (name !== 'passkey-mailbox.db') throw new Error('Unknown mailbox');
  unwrap(storage.openMailbox());
  return {
    execSync,
    getAllSync,
    getFirstSync<T>(sql: string, ...args: Bind[]): T | null {
      return getAllSync<T>(sql, ...args)[0] ?? null;
    },
    runSync(sql: string, ...args: Bind[]) {
      return unwrap<{ changes: number }>(storage.query(sql, args));
    },
    withTransactionSync(work: () => void) {
      execSync('BEGIN IMMEDIATE');
      try {
        work();
        execSync('COMMIT');
      } catch (error) {
        // SQLite may already have rolled back after an I/O error.
        try { execSync('ROLLBACK'); } catch {}
        throw error;
      }
    },
  };
}
