CREATE TABLE IF NOT EXISTS group_chats(
 id TEXT PRIMARY KEY, creator TEXT NOT NULL, title TEXT, state TEXT NOT NULL,
 grant TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, head BLOB NOT NULL DEFAULT (zeroblob(32)),
 clock INTEGER NOT NULL DEFAULT 0, rename_clock INTEGER NOT NULL DEFAULT 0, rename_author TEXT NOT NULL DEFAULT ''
) STRICT;
-- Keep a removal's clock even after discarding the image. Nothing in this
-- table needs to be replayed as a message or included in device history.
CREATE TABLE IF NOT EXISTS group_avatars(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE,
 clock INTEGER NOT NULL, hash BLOB NOT NULL, version INTEGER NOT NULL, photo TEXT
) STRICT;
-- A local delete can hide file metadata without removing the signed
-- post from history that must be replayed to every new member.
CREATE TABLE IF NOT EXISTS group_attachment_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_large_video_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_paired_media_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_extended_media_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_png_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_caption_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_forward_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_members(
 group_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, pending INTEGER NOT NULL,
 position INTEGER NOT NULL, grant TEXT NOT NULL, expires INTEGER, PRIMARY KEY(group_id,id)
) STRICT;
CREATE TABLE IF NOT EXISTS group_rosters(
 group_id TEXT NOT NULL, revision INTEGER NOT NULL, digest BLOB NOT NULL, wire BLOB NOT NULL,
 PRIMARY KEY(group_id,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS group_cancelled(group_id TEXT NOT NULL, grant TEXT NOT NULL, PRIMARY KEY(group_id,grant)) STRICT;
CREATE TABLE IF NOT EXISTS group_revoked(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, cutoff INTEGER NOT NULL, PRIMARY KEY(group_id,grant)
) STRICT;
CREATE TABLE IF NOT EXISTS group_posts(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0),
 author TEXT NOT NULL, operation TEXT NOT NULL, digest BLOB NOT NULL, wire BLOB NOT NULL, clock INTEGER NOT NULL,
 PRIMARY KEY(group_id,grant,seq), UNIQUE(group_id,author,operation)
) STRICT;
-- A signed extension to a legacy scalar reaction, never a replacement post.
CREATE TABLE IF NOT EXISTS group_reaction_sets(
 group_id TEXT NOT NULL, author TEXT NOT NULL, operation TEXT NOT NULL, signed TEXT NOT NULL,
 PRIMARY KEY(group_id,author,operation),
 FOREIGN KEY(group_id,author,operation) REFERENCES group_posts(group_id,author,operation) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_messages(
 cursor INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, sender TEXT NOT NULL,
 id TEXT NOT NULL UNIQUE, operation TEXT NOT NULL, created INTEGER NOT NULL, body TEXT NOT NULL,
 reply TEXT, image TEXT, unread INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'sent', UNIQUE(group_id,sender,operation)
) STRICT;
CREATE INDEX IF NOT EXISTS group_unread ON group_messages(group_id,unread);
-- Deletions and visible rows share one device cursor. The proof is absent
-- for an account-only delete and must never be forwarded in that case.
CREATE TABLE IF NOT EXISTS group_deletions(
 cursor INTEGER PRIMARY KEY, group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 sender TEXT NOT NULL, id TEXT NOT NULL, operation TEXT, proof BLOB,
 UNIQUE(group_id,sender,id)
) STRICT;
CREATE VIEW IF NOT EXISTS group_high AS
 SELECT max(coalesce((SELECT max(cursor) FROM group_messages),0),
            coalesce((SELECT max(cursor) FROM group_deletions),0)) AS cursor;
CREATE TABLE IF NOT EXISTS group_payloads(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL, id TEXT NOT NULL,
 PRIMARY KEY(group_id,grant,seq),
 FOREIGN KEY(group_id,grant,seq) REFERENCES group_posts ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS group_payload_target ON group_payloads(group_id,sender,id);
-- A legacy chain can retain scalar reactions that only their own author
-- signed. Always purge the detachable extras on global deletion, including
-- an upsert after a private hide or a deletion made by an older binary.
CREATE TRIGGER IF NOT EXISTS erase_reaction_sets BEFORE INSERT ON group_deletions
 WHEN NEW.proof IS NOT NULL BEGIN
 DELETE FROM group_reaction_sets WHERE (group_id,author,operation) IN (
   SELECT p.group_id,p.author,p.operation FROM group_payloads i JOIN group_posts p USING(group_id,grant,seq)
   WHERE i.group_id=NEW.group_id AND i.sender=NEW.sender AND i.id=NEW.id
 );
END;
-- Index archives from before detachable payloads once. New posts are
-- indexed in the same transaction as the stream append.
CREATE TABLE IF NOT EXISTS group_payload_migration(done INTEGER PRIMARY KEY) STRICT;
INSERT OR IGNORE INTO group_payloads
 SELECT group_id,grant,seq,author,
        CASE WHEN json_extract(CAST(wire AS TEXT),'$.data.kind')='Message'
             THEN json_extract(CAST(wire AS TEXT),'$.data.id')
             ELSE coalesce(json_extract(CAST(wire AS TEXT),'$.data.kind.Change.Edit.id'),
                           json_extract(CAST(wire AS TEXT),'$.data.kind.Change.Card.id')) END
 FROM (SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM group_payload_migration)) CROSS JOIN group_posts;
INSERT OR IGNORE INTO group_payload_migration VALUES(1);
-- A reaction can arrive before its target, particularly during catch-up.
CREATE TABLE IF NOT EXISTS group_changes(
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 sender TEXT NOT NULL, id TEXT NOT NULL, actor TEXT NOT NULL,
 kind TEXT NOT NULL, clock INTEGER NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(group_id,sender,id,actor,kind)
) STRICT;
CREATE TABLE IF NOT EXISTS group_work(
 id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, peer TEXT NOT NULL, signal BLOB,
 due INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS group_sync ON group_work(group_id,peer) WHERE signal IS NULL;
CREATE INDEX IF NOT EXISTS group_expiry ON group_members(expires) WHERE pending=1;
CREATE INDEX IF NOT EXISTS group_due ON group_work(due);
CREATE TRIGGER IF NOT EXISTS erase_groups AFTER INSERT ON retirement BEGIN
 DELETE FROM group_work;
 DELETE FROM group_messages;
 DELETE FROM group_posts;
 DELETE FROM group_members;
 DELETE FROM group_chats;
 DELETE FROM group_revoked;
 DELETE FROM group_cancelled;
 DELETE FROM group_rosters;
END;
CREATE TABLE IF NOT EXISTS group_device_cursors(device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,issued INTEGER NOT NULL) STRICT;

-- Bot grants never join group_members. Thus they cannot be replication
-- destinations or participate in activity, search, or history exchange.
CREATE TABLE IF NOT EXISTS group_bots(
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 id TEXT NOT NULL, grant TEXT NOT NULL, active INTEGER NOT NULL,
 name TEXT NOT NULL, operator TEXT NOT NULL, description TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'offline', version INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 0,
 photo TEXT, photo_version INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(group_id,grant)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS active_group_bot ON group_bots(group_id,id) WHERE active;
-- Follow the exact seat. Replacing the current avatar, including
-- on a downgraded node, cascades the link away. Mark an ended grant so
-- reopening after a downgrade also clears its last image, even on re-add.
CREATE TABLE IF NOT EXISTS group_avatar_sources(
 group_id TEXT PRIMARY KEY REFERENCES group_avatars(group_id) ON DELETE CASCADE,
 grant TEXT, epoch INTEGER NOT NULL, version INTEGER NOT NULL,
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS end_group_avatar_source AFTER UPDATE OF active,status,epoch ON group_bots
 WHEN NOT NEW.active OR NEW.status IN ('paused','removed') OR NEW.epoch<>OLD.epoch BEGIN
 UPDATE group_avatar_sources SET grant=NULL WHERE group_id=NEW.group_id AND grant=NEW.grant
   AND (NOT NEW.active OR NEW.status IN ('paused','removed') OR epoch<>NEW.epoch);
END;
-- Only the creator's archive maps public destinations to bot memberships.
CREATE TABLE IF NOT EXISTS group_bot_destinations(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, destination TEXT NOT NULL UNIQUE,
 PRIMARY KEY(group_id,grant),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS end_group_bot_posting AFTER UPDATE OF active ON group_bots
 WHEN NOT NEW.active BEGIN
 DELETE FROM group_bot_destinations WHERE group_id=NEW.group_id AND grant=NEW.grant;
END;
-- Compatibility must survive removal of the bot and deletion of a message.
CREATE TABLE IF NOT EXISTS group_bot_post_history(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
-- Keep a creation receipt even after a leave, so retries never recreate seats.
CREATE TABLE IF NOT EXISTS group_creation_receipts(
 request TEXT PRIMARY KEY, payload BLOB NOT NULL, group_id TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS group_bot_creations(
 request TEXT PRIMARY KEY, bot TEXT NOT NULL, name_digest BLOB NOT NULL,
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE
) STRICT;
-- A compatibility wait is private to the owner, never a roster entry or a
-- replication job. Revoking posting or deleting the contact ends it for good.
CREATE TABLE IF NOT EXISTS group_bot_invitation_waits(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE,
 request TEXT NOT NULL UNIQUE, bot TEXT NOT NULL, grant TEXT NOT NULL,
 destination TEXT NOT NULL REFERENCES group_bot_destinations(destination) ON DELETE CASCADE,
 contact TEXT NOT NULL REFERENCES peers(id) ON DELETE CASCADE,
 expires INTEGER NOT NULL, due INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','legacy','unconfirmed'))
) STRICT;
-- Either a normal invitation or promotion of the wait consumes this shortcut.
-- A later decline, cancellation or bot removal must not re-arm it.
CREATE TRIGGER IF NOT EXISTS end_wait_on_invite AFTER INSERT ON group_members
 WHEN NEW.pending BEGIN
 DELETE FROM group_bot_invitation_waits WHERE group_id=NEW.group_id;
END;
CREATE TRIGGER IF NOT EXISTS end_wait_on_bot_add AFTER INSERT ON group_bots BEGIN
 DELETE FROM group_bot_invitation_waits WHERE group_id=NEW.group_id;
END;
-- Receipts survive deletion of a message. Do not store a second copy of its text.
CREATE TABLE IF NOT EXISTS group_bot_receipts(
 bot TEXT NOT NULL REFERENCES bot_contacts(id) ON DELETE CASCADE,
 request_digest BLOB NOT NULL, payload_digest BLOB NOT NULL,
 PRIMARY KEY(bot,request_digest)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_bot_requests(
 request TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 bot TEXT NOT NULL, grant TEXT NOT NULL
) STRICT;
-- Preserve the old four-column request table for rollback. A reviewed
-- invitation binds retries to the exact approved profile, policy and roster.
CREATE TABLE IF NOT EXISTS group_bot_reviews(
 request TEXT PRIMARY KEY REFERENCES group_bot_requests(request) ON DELETE CASCADE,
 payload BLOB NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS group_bot_posts(
 message TEXT PRIMARY KEY REFERENCES group_messages(id) ON DELETE CASCADE,
 grant TEXT NOT NULL, bot TEXT NOT NULL, notice INTEGER NOT NULL, name TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS group_bot_triggers(
 event TEXT NOT NULL UNIQUE REFERENCES bot_events(event) ON DELETE CASCADE,
 sender_grant TEXT NOT NULL, message TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
 group_id TEXT NOT NULL, grant TEXT NOT NULL,
 destination TEXT REFERENCES group_bot_destinations(destination) ON DELETE SET NULL,
 PRIMARY KEY(message,grant),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;

-- A capability belongs to one admitted member, never to its next invitation.
CREATE TABLE IF NOT EXISTS group_bot_edit_peers(
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 grant TEXT NOT NULL, PRIMARY KEY(group_id,grant)
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS group_bot_edit_page ON group_changes(group_id,clock)
 WHERE kind='bot-edit';
-- The creator retains just the most recent alert per report. Like the edit
-- itself it survives a private hide, but never a global deletion.
CREATE TABLE IF NOT EXISTS group_bot_edit_alerts(
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 sender TEXT NOT NULL, id TEXT NOT NULL, clock INTEGER NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(group_id,sender,id)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS forget_bot_edit_alert AFTER DELETE ON group_changes
 WHEN OLD.kind='bot-edit' BEGIN
 DELETE FROM group_bot_edit_alerts WHERE group_id=OLD.group_id AND sender=OLD.sender AND id=OLD.id;
END;

-- UI never joins the transferable post log. One projection per current seat,
-- with callbacks addressed exclusively to the creator on the reverse route.
-- A projection can repeat exactly when the creator toggles a mode off.
-- A per-group revision prevents a delayed earlier activation from replaying.
CREATE TABLE IF NOT EXISTS group_ui_versions(
 group_id TEXT PRIMARY KEY REFERENCES group_chats(id) ON DELETE CASCADE,
 version TEXT NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_ui_views(
 group_id TEXT NOT NULL, grant TEXT NOT NULL, id TEXT NOT NULL,
 projection TEXT NOT NULL, PRIMARY KEY(group_id,id),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS group_app_packs(
 group_id TEXT NOT NULL,grant TEXT NOT NULL,pack TEXT NOT NULL,
 size INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(group_id,grant,pack),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER IF NOT EXISTS forget_pack_membership AFTER UPDATE OF state,grant ON group_chats
 WHEN NEW.state!='joined' OR NEW.grant!=OLD.grant BEGIN
 DELETE FROM group_app_packs WHERE group_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_pack_bot AFTER UPDATE OF active,epoch,status ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status NOT IN ('connected','offline') BEGIN
 DELETE FROM group_app_packs WHERE group_id=NEW.group_id AND grant=NEW.grant;
END;
CREATE TABLE IF NOT EXISTS group_ui_actions(
 group_id TEXT NOT NULL, request TEXT NOT NULL, grant TEXT NOT NULL,
 body TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(group_id,request),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT;
-- Keep the actor's original submission time until the creator confirms it.
-- Request digests (never input fields) fence retries after the queue drains.
CREATE TABLE IF NOT EXISTS group_ui_submissions(
 group_id TEXT NOT NULL, request TEXT NOT NULL, grant TEXT NOT NULL, id TEXT NOT NULL,
 payload BLOB NOT NULL, created INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(group_id,request),
 FOREIGN KEY(group_id,grant) REFERENCES group_bots(group_id,grant) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS group_ui_submissions_created ON group_ui_submissions(created);
CREATE TRIGGER IF NOT EXISTS retire_ui_submissions AFTER UPDATE OF state,grant ON group_chats
 WHEN NEW.state!='joined' OR NEW.grant!=OLD.grant BEGIN
 DELETE FROM group_ui_submissions WHERE group_id=OLD.id;
END;
-- Capture progress only at an explicit tap. Existing queued actions remain
-- byte-for-byte valid and a later read cannot change that tap on retry.
CREATE TABLE IF NOT EXISTS group_ui_action_cursors(
 group_id TEXT NOT NULL, request TEXT NOT NULL, cursor INTEGER NOT NULL CHECK(cursor>=0),
 PRIMARY KEY(group_id,request),
 FOREIGN KEY(group_id,request) REFERENCES group_ui_actions(group_id,request) ON DELETE CASCADE
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS group_ui_notifications(
 group_id TEXT NOT NULL REFERENCES group_chats(id) ON DELETE CASCADE,
 member TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(group_id,member,id)
) STRICT, WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS forget_ui_membership AFTER UPDATE OF state,grant ON group_chats
 WHEN NEW.state!='joined' OR NEW.grant!=OLD.grant BEGIN
 DELETE FROM group_ui_views WHERE group_id=OLD.id;
 DELETE FROM group_ui_actions WHERE group_id=OLD.id;
 DELETE FROM group_ui_notifications WHERE group_id=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS forget_ui_bot AFTER UPDATE OF active,epoch,status ON group_bots
 WHEN NOT NEW.active OR NEW.epoch<>OLD.epoch OR NEW.status NOT IN ('connected','offline') BEGIN
 DELETE FROM group_ui_views WHERE group_id=NEW.group_id AND grant=NEW.grant;
 DELETE FROM group_ui_actions WHERE group_id=NEW.group_id AND grant=NEW.grant;
END;
