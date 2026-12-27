import { openDatabaseSync } from 'expo-sqlite';
import { useSyncExternalStore } from 'react';

// Like appearance, this preference belongs to the installation, even in demo mode.
const db = openDatabaseSync('passkey-mailbox.db');
db.execSync('CREATE TABLE IF NOT EXISTS show_timestamps (slot INTEGER PRIMARY KEY CHECK(slot=1))');
let enabled = !!db.getFirstSync('SELECT 1 FROM show_timestamps WHERE slot=1');
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useShowTimestamps(): boolean {
  return useSyncExternalStore(subscribe, () => enabled);
}

export function setShowTimestamps(value: boolean) {
  if (enabled === value) return;
  if (value) db.runSync('INSERT OR IGNORE INTO show_timestamps (slot) VALUES (1)');
  else db.runSync('DELETE FROM show_timestamps');
  enabled = value;
  for (const listener of listeners) listener();
}
