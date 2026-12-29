-- No credentials, signaling payloads or peer network addresses belong here.
CREATE TABLE IF NOT EXISTS call_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  peer TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
  started INTEGER NOT NULL,
  answered INTEGER,
  ended INTEGER,
  outcome TEXT CHECK(outcome IN ('completed','missed','declined','canceled','interrupted'))
) STRICT;
CREATE INDEX IF NOT EXISTS missed_calls ON call_history(seq) WHERE direction='incoming' AND outcome='missed';
CREATE UNIQUE INDEX IF NOT EXISTS one_current_call ON call_history((1)) WHERE ended IS NULL;
CREATE TABLE IF NOT EXISTS call_cursor (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  seen INTEGER NOT NULL
) STRICT;
-- A rollback to a node without calling must still erase these records
-- in the same account-deletion transaction as messages and device keys.
CREATE TRIGGER IF NOT EXISTS retire_calls AFTER INSERT ON retirement BEGIN
  DELETE FROM call_history;
  DELETE FROM call_cursor;
END;
