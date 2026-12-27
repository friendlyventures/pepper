CREATE TABLE account (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    name TEXT NOT NULL,
    secret BLOB NOT NULL CHECK(length(secret) = 32)
) STRICT;
CREATE TABLE peers (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;
CREATE TABLE guest_invites (digest BLOB PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
CREATE TABLE passkey (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    credential BLOB NOT NULL
) STRICT;
CREATE TABLE pending_owner_contact (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    owner TEXT NOT NULL
) STRICT;
CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    digest BLOB NOT NULL UNIQUE
) STRICT;

-- Retries preserve event bytes unless deletion replaces them with a skip marker.
-- The partial index is the durable outbox. Updates move to the end of the sync feed.
CREATE TABLE messages (
    id TEXT NOT NULL,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK(seq > 0),
    wire BLOB NOT NULL,
    submission_id TEXT UNIQUE,
    status TEXT NOT NULL CHECK(status IN ('saved','received','delivered')),
    changed INTEGER NOT NULL UNIQUE,
    PRIMARY KEY(sender,id),
    UNIQUE(sender, recipient, seq)
) STRICT;
CREATE INDEX outbox ON messages(recipient,seq) WHERE status = 'saved';
PRAGMA user_version = 2;
