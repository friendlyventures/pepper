-- A worker declaration advertises one shared tab. Only the creator's archive
-- holds permissions, bound to the exact declaration, assignment and seat.
CREATE TABLE IF NOT EXISTS group_app_declarations(
 bot TEXT PRIMARY KEY,generation INTEGER NOT NULL,view_id TEXT NOT NULL,name TEXT NOT NULL,
 description TEXT NOT NULL,instances INTEGER NOT NULL,revision TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS group_app_routes(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, bot TEXT NOT NULL REFERENCES group_app_declarations(bot) ON DELETE CASCADE,
 revision TEXT NOT NULL, destination TEXT UNIQUE, PRIMARY KEY(group_id,grant),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
-- A legacy posting address is disclosed only to its current worker, while
-- both grants still exist. Never accept this address as tab authorization.
CREATE TABLE IF NOT EXISTS group_app_handover(
 destination TEXT PRIMARY KEY REFERENCES group_app_routes(destination) ON DELETE CASCADE,
 previous TEXT NOT NULL REFERENCES group_bot_destinations(destination) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_app_receipts(
 request TEXT PRIMARY KEY,payload BLOB NOT NULL,group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 grant TEXT NOT NULL,revision TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS group_app_retire AFTER INSERT ON retirement BEGIN
 DELETE FROM group_app_declarations;
END;
CREATE TRIGGER IF NOT EXISTS group_app_unassigned AFTER DELETE ON bot_access BEGIN
 DELETE FROM group_app_routes WHERE bot=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS group_app_access AFTER UPDATE OF revision ON bot_access WHEN OLD.revision<>NEW.revision BEGIN
 DELETE FROM group_app_routes WHERE bot=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS group_app_seat AFTER UPDATE OF active,status,epoch ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status IN ('paused','removed') BEGIN
 DELETE FROM group_app_routes WHERE group_id=OLD.group_id AND grant=OLD.grant;
END;
CREATE TRIGGER IF NOT EXISTS group_app_revoke AFTER DELETE ON group_app_routes WHEN OLD.destination IS NOT NULL BEGIN
 DELETE FROM bot_ui_actions WHERE destination=OLD.destination;
 DELETE FROM bot_ui_views WHERE destination=OLD.destination;
 UPDATE bot_ui_clock SET revision=revision+1;
 UPDATE group_work SET due=0,failures=0,generation=generation+1 WHERE group_id=OLD.group_id AND signal IS NULL;
END;

CREATE TABLE IF NOT EXISTS group_app_creation(
 bot TEXT PRIMARY KEY REFERENCES group_app_declarations(bot) ON DELETE CASCADE,
 fields TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS group_app_initial_names(
 destination TEXT PRIMARY KEY REFERENCES group_app_routes(destination) ON DELETE CASCADE,
 initial_name TEXT NOT NULL
) STRICT;

-- Only a callback for this exact, still-published tab may start a change
-- window. Recreating a tab with the same worker key gets a fresh identity.
CREATE TABLE IF NOT EXISTS group_app_change_proofs(
 event TEXT PRIMARY KEY REFERENCES bot_ui_actions(event) ON DELETE CASCADE,
 id TEXT NOT NULL REFERENCES bot_ui_views(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS group_app_proof_view ON group_app_change_proofs(id);
CREATE TABLE IF NOT EXISTS group_app_changes(
 id TEXT PRIMARY KEY REFERENCES bot_ui_views(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,due INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS group_app_due ON group_app_changes(due);
-- Snapshot eligible grants once. Exclude every editor for the entire burst.
CREATE TABLE IF NOT EXISTS group_app_change_members(
 id TEXT NOT NULL REFERENCES group_app_changes(id) ON DELETE CASCADE,
 member TEXT NOT NULL,PRIMARY KEY(id,member)
) STRICT, WITHOUT ROWID;
