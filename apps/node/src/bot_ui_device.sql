-- This revision is for the account's devices. Never advance a transcript
-- cursor for a tab update or a view acknowledgement.
CREATE TABLE IF NOT EXISTS bot_ui_clock(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL
) STRICT;
INSERT OR IGNORE INTO bot_ui_clock VALUES(1,0);
CREATE TABLE IF NOT EXISTS bot_ui_selected(
 peer TEXT PRIMARY KEY, id TEXT NOT NULL
) STRICT;
-- Only the group creator's archive ever stores this choice. The prior
-- personal tab selection remains available when conversation mode returns.
CREATE TABLE IF NOT EXISTS bot_ui_group_app(
 peer TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE,
 id TEXT NOT NULL REFERENCES bot_ui_views(id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS bot_ui_drop_app AFTER UPDATE OF state,grant,creator ON group_chats
 WHEN NEW.state<>'joined' OR NEW.grant<>OLD.grant OR NEW.creator<>OLD.creator BEGIN
 DELETE FROM bot_ui_group_app WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_drop_app_seat AFTER UPDATE OF active,status,epoch ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status NOT IN ('connected','offline') BEGIN
 DELETE FROM bot_ui_group_app WHERE peer=OLD.group_id AND id IN
  (SELECT id FROM bot_ui_views WHERE peer=OLD.group_id AND bot=OLD.id);
END;
CREATE TABLE IF NOT EXISTS bot_ui_acks(
 device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 peer TEXT NOT NULL, ack INTEGER NOT NULL, PRIMARY KEY(device,peer)
) STRICT, WITHOUT ROWID;
-- IDs are immutable per publishing grant; different actors' copies are separate.
-- Null alerts and approval use the surface's default.
CREATE TABLE IF NOT EXISTS bot_ui_preferences(
 peer TEXT NOT NULL, id TEXT NOT NULL, alerts INTEGER, approved INTEGER,
 event INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(peer,id)
) STRICT, WITHOUT ROWID;
-- One account-local receipt per current view. Match the event revision too,
-- so a downgrade that records a newer event cannot reuse an old timestamp.
CREATE TABLE IF NOT EXISTS bot_ui_activity(
 peer TEXT NOT NULL, id TEXT NOT NULL, event INTEGER NOT NULL, received_ms INTEGER NOT NULL,
 PRIMARY KEY(peer,id), FOREIGN KEY(peer,id) REFERENCES bot_ui_preferences(peer,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
-- Recover older local events only while the exact notifying revision is
-- available. A later quiet revision or the first sync time is not an alert.
INSERT INTO bot_ui_activity(peer,id,event,received_ms)
 SELECT p.peer,p.id,p.event,v.updated FROM bot_ui_preferences p
 JOIN bot_ui_views v ON v.id=p.id AND v.peer=p.peer AND v.revision=p.event
 WHERE p.event>0 AND v.notify
 ON CONFLICT(peer,id) DO UPDATE SET event=excluded.event,received_ms=excluded.received_ms
 WHERE bot_ui_activity.event<excluded.event;
-- Account-local, independent of the publication and unread clocks.
CREATE TABLE IF NOT EXISTS bot_ui_interactions(
 peer TEXT NOT NULL, id TEXT NOT NULL, interacted_ms INTEGER NOT NULL,
 PRIMARY KEY(peer,id), FOREIGN KEY(peer,id) REFERENCES bot_ui_preferences(peer,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
-- Remove account-local activity before the seat's replicas disappear.
CREATE TRIGGER IF NOT EXISTS bot_ui_forget_interactions BEFORE UPDATE OF active,status,epoch ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status NOT IN ('connected','offline') BEGIN
 DELETE FROM bot_ui_interactions WHERE peer=OLD.group_id AND id IN
  (SELECT id FROM group_ui_views WHERE group_id=OLD.group_id AND grant=OLD.grant);
 DELETE FROM group_ui_submissions WHERE group_id=OLD.group_id AND grant=OLD.grant;
END;
-- A content position is independent of both alert revision and Chat's read
-- receipts. Older archives start at zero without rewriting preferences.
CREATE TABLE IF NOT EXISTS bot_ui_seen_cursors(
 peer TEXT NOT NULL, id TEXT NOT NULL, bot TEXT NOT NULL, cursor INTEGER NOT NULL,
 PRIMARY KEY(peer,id), FOREIGN KEY(peer,id) REFERENCES bot_ui_preferences(peer,id) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS bot_ui_forget_cursor_seat AFTER UPDATE OF active,status,epoch ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status NOT IN ('connected','offline') BEGIN
 DELETE FROM bot_ui_seen_cursors WHERE peer=OLD.group_id AND bot=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_retire AFTER INSERT ON retirement BEGIN
 DELETE FROM bot_ui_selected;
 DELETE FROM bot_ui_preferences;
 DELETE FROM bot_ui_acks;
END;
-- A worker withdrawal, bounded history eviction or deletion of an archived
-- story must not leave orphaned preferences. Archived DMs may be deleted
-- without a new worker publication, so wake the account in that case too.
CREATE TRIGGER IF NOT EXISTS bot_ui_forget_view AFTER DELETE ON bot_ui_views BEGIN
 DELETE FROM bot_ui_preferences WHERE peer=OLD.peer AND id=OLD.id;
 DELETE FROM bot_ui_selected WHERE peer=OLD.peer AND id=OLD.id;
 UPDATE bot_ui_clock SET revision=revision+1
 WHERE OLD.surface='message' AND OLD.destination='owner' AND OLD.actor='';
END;
-- Ignore old device retries via the retained ack, even across a membership
-- change. A rejoin must not restore last visit or personal event state.
CREATE TRIGGER IF NOT EXISTS bot_ui_membership AFTER UPDATE OF grant,state ON group_chats
 WHEN (NEW.grant<>OLD.grant OR NEW.state<>OLD.state)
 AND EXISTS(SELECT 1 FROM group_bots WHERE group_id=OLD.id) BEGIN
 DELETE FROM bot_ui_selected WHERE peer=OLD.id;
 DELETE FROM bot_ui_preferences WHERE peer=OLD.id;
 UPDATE bot_ui_clock SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_leave AFTER DELETE ON group_chats BEGIN
 DELETE FROM bot_ui_selected WHERE peer=OLD.id;
 DELETE FROM bot_ui_preferences WHERE peer=OLD.id;
 UPDATE bot_ui_clock SET revision=revision+1;
END;
-- Bot access and profile changes also invalidate the clients' snapshots.
CREATE TRIGGER IF NOT EXISTS bot_ui_seat AFTER UPDATE ON group_bots
 WHEN NEW.active<>OLD.active OR NEW.name<>OLD.name OR NEW.epoch<>OLD.epoch OR
 ((NEW.status IN ('offline','connected'))<>(OLD.status IN ('offline','connected'))) BEGIN
 UPDATE bot_ui_clock SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_destination AFTER DELETE ON group_bot_destinations BEGIN
 UPDATE bot_ui_clock SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_contact AFTER UPDATE ON bot_contacts
 WHEN NEW.blocked<>OLD.blocked OR NEW.assigned<>OLD.assigned OR NEW.name<>OLD.name OR
 ((NEW.status IN ('offline','connected'))<>(OLD.status IN ('offline','connected'))) BEGIN
 UPDATE bot_ui_clock SET revision=revision+1;
END;
-- A rapid unblock must not revive personal alerts that were pending or
-- arrived while blocked. Group-wide announcements remain unchanged.
CREATE TRIGGER IF NOT EXISTS bot_ui_personal_block AFTER UPDATE OF blocked ON bot_contacts
 WHEN NEW.blocked<>OLD.blocked BEGIN
 UPDATE bot_ui_preferences SET seen=event WHERE event>seen AND (peer,id) IN (
   SELECT peer,id FROM bot_ui_views WHERE bot=NEW.id AND actor<>''
   UNION ALL
   SELECT v.group_id,v.id FROM group_ui_views v JOIN group_bots b USING(group_id,grant)
   WHERE b.id=NEW.id AND json_extract(v.projection,'$.view.private')=1
 );
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_access AFTER UPDATE OF revision ON bot_access
 WHEN NEW.revision<>OLD.revision BEGIN
 UPDATE bot_ui_clock SET revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS bot_ui_unassign AFTER DELETE ON bot_access BEGIN
 DELETE FROM bot_ui_selected WHERE peer=OLD.id;
 DELETE FROM bot_ui_preferences WHERE peer=OLD.id;
 UPDATE bot_ui_clock SET revision=revision+1;
END;
