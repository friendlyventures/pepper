import { runtime, type Bind } from '../bridge';

export function openDatabaseSync(name: string) {
  if (name !== 'passkey-mailbox.db') throw new Error('Unknown mailbox');
  return {
    execSync: runtime.exec,
    getAllSync<T>(sql: string, ...args: Bind[]) {
      return runtime.rows<T>(sql, args);
    },
    getFirstSync<T>(sql: string, ...args: Bind[]): T | null {
      return runtime.rows<T>(sql, args)[0] ?? null;
    },
    runSync(sql: string, ...args: Bind[]) {
      return runtime.run(sql, args);
    },
    withTransactionSync(work: () => void) {
      runtime.exec('BEGIN IMMEDIATE');
      try {
        work();
        runtime.exec('COMMIT');
      } catch (error) {
        // An I/O error can cause SQLite to roll back on its own.
        try { runtime.exec('ROLLBACK'); } catch {}
        throw error;
      }
    },
  };
}
