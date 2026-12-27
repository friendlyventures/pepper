-- References, including those retained solely for replication, are the
-- count. Their owners and the bytes always change in the same transaction.
CREATE TABLE media_blobs(
    hash BLOB PRIMARY KEY CHECK(length(hash)=32),
    bytes BLOB NOT NULL
) STRICT;
CREATE TABLE message_media(
    sender TEXT NOT NULL, id TEXT NOT NULL, hash BLOB NOT NULL REFERENCES media_blobs,
    PRIMARY KEY(sender,id),
    FOREIGN KEY(sender,id) REFERENCES messages ON DELETE CASCADE
) STRICT;
CREATE INDEX message_media_hash ON message_media(hash);
CREATE TABLE group_media(
    group_id TEXT NOT NULL, grant TEXT NOT NULL, seq INTEGER NOT NULL,
    hash BLOB NOT NULL REFERENCES media_blobs,
    PRIMARY KEY(group_id,grant,seq),
    FOREIGN KEY(group_id,grant,seq) REFERENCES group_posts ON DELETE CASCADE
) STRICT;
CREATE INDEX group_media_hash ON group_media(hash);

CREATE TRIGGER release_message_media AFTER DELETE ON message_media BEGIN
    DELETE FROM media_blobs WHERE hash=OLD.hash
        AND NOT EXISTS(SELECT 1 FROM message_media WHERE hash=OLD.hash)
        AND NOT EXISTS(SELECT 1 FROM group_media WHERE hash=OLD.hash);
END;
CREATE TRIGGER release_group_media AFTER DELETE ON group_media BEGIN
    DELETE FROM media_blobs WHERE hash=OLD.hash
        AND NOT EXISTS(SELECT 1 FROM message_media WHERE hash=OLD.hash)
        AND NOT EXISTS(SELECT 1 FROM group_media WHERE hash=OLD.hash);
END;
CREATE TRIGGER release_pending_media AFTER UPDATE OF delivery ON dm_deletions
WHEN OLD.delivery IS NOT NULL AND NEW.delivery IS NULL BEGIN
    DELETE FROM message_media WHERE sender=NEW.sender AND id=NEW.id;
END;
