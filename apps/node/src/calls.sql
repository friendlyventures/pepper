-- No credentials, signaling payloads or peer network addresses belong here.
CREATE TABLE IF NOT EXISTS call_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  peer TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
  started INTEGER NOT NULL,
  answered INTEGER,
  ended INTEGER,
  mode TEXT NOT NULL DEFAULT 'voice' CHECK(mode IN ('voice','video')),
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

-- Group voice is negotiated independently. Older clients must never
-- mistake a group invitation for a direct contact.
CREATE TABLE IF NOT EXISTS group_call_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL, starter TEXT NOT NULL,
  started INTEGER NOT NULL, joined INTEGER, ended INTEGER,
  outcome TEXT CHECK(outcome IN ('completed','missed','declined','canceled','interrupted'))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_group_call ON group_call_history((1)) WHERE ended IS NULL;
CREATE TRIGGER IF NOT EXISTS retire_group_calls AFTER INSERT ON retirement BEGIN
  DELETE FROM group_call_history;
END;

-- Keep group and direct alerts independent. Older group writers also finish
-- an invitation by updating its pending history row.
CREATE INDEX IF NOT EXISTS missed_group_calls ON group_call_history(seq) WHERE outcome='missed';
CREATE TABLE IF NOT EXISTS group_call_cursor (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  seen INTEGER NOT NULL CHECK(seen>=0),
  missed INTEGER NOT NULL CHECK(missed>=0)
) STRICT;
CREATE TRIGGER IF NOT EXISTS retire_group_cursor AFTER INSERT ON retirement BEGIN
  DELETE FROM group_call_cursor;
END;
CREATE TRIGGER IF NOT EXISTS missed_group_invitation AFTER UPDATE OF outcome ON group_call_history
WHEN OLD.outcome IS NULL AND NEW.outcome='missed' BEGIN
  UPDATE group_call_cursor SET missed=missed+1 WHERE singleton=1 AND seen<NEW.seq;
END;
-- Count pre-cursor history only when installing the singleton.
INSERT INTO group_call_cursor(singleton,seen,missed)
  SELECT 1,0,(SELECT count(*) FROM group_call_history WHERE outcome='missed')
  WHERE NOT EXISTS(SELECT 1 FROM group_call_cursor) AND NOT EXISTS(SELECT 1 FROM retirement);
