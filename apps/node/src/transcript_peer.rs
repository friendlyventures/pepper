//! Only the author sends a transcript. It is never a group post, a bot
//! command, or part of history replay for members who join later.
use super::{Store, now, repair, transcripts};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS transcript_outbox(
 generation INTEGER PRIMARY KEY AUTOINCREMENT,
 sender TEXT NOT NULL, id TEXT NOT NULL, recipient TEXT NOT NULL, peer TEXT NOT NULL,
 legacy_since INTEGER, legacy_version TEXT,
 UNIQUE(sender,id,recipient,peer),
 FOREIGN KEY(sender,id,recipient) REFERENCES voice_transcripts(sender,id,recipient) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS transcript_destination ON transcript_outbox(peer);
CREATE TRIGGER IF NOT EXISTS forget_retired_transcripts AFTER INSERT ON retired_peers BEGIN
 DELETE FROM transcript_outbox WHERE peer=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS drop_revoked_transcript_jobs AFTER INSERT ON group_revoked BEGIN
 DELETE FROM transcript_outbox WHERE recipient=NEW.group_id AND EXISTS(
   SELECT 1 FROM group_receipts WHERE message=transcript_outbox.id
   AND peer=transcript_outbox.peer AND peer_grant=NEW.grant);
END;

-- group_receipts records both grants from the verified roster at authoring
-- time. group_routes contains only active grants. Require their intersection
-- on both homes, even after a delayed post, leave or re-invitation.
CREATE VIEW IF NOT EXISTS transcript_routes AS
 SELECT m.sender,m.id,m.group_id AS recipient,r.peer,p.digest
 FROM group_messages m JOIN group_receipts r ON r.message=m.id
 JOIN group_routes a ON a.chat=m.group_id AND a.peer=r.peer
   AND a.local_grant=r.local_grant AND a.peer_grant=r.peer_grant
 JOIN group_posts p ON p.group_id=m.group_id AND p.author=m.sender AND p.operation=m.operation;

CREATE VIEW IF NOT EXISTS transcript_ready AS
 SELECT o.* FROM transcript_outbox o
 WHERE peer NOT IN (SELECT id FROM retired_peers)
 AND peer NOT IN (SELECT peer FROM dm_conflicts)
 AND ((recipient=peer AND peer IN (SELECT id FROM peers)
   AND EXISTS(SELECT 1 FROM messages m WHERE m.sender=o.sender AND m.id=o.id
     AND m.recipient=o.peer AND m.status='delivered'))
 OR EXISTS(SELECT 1 FROM transcript_routes r WHERE r.sender=o.sender AND r.id=o.id
   AND r.recipient=o.recipient AND r.peer=o.peer));";

pub(super) fn enqueue(db: &Connection, me: EndpointId, id: Uuid, recipient: &str) -> Result<()> {
    if recipient != me.to_string() {
        db.execute(
            "INSERT INTO transcript_outbox(sender,id,recipient,peer)
             SELECT ?1,?2,?3,id FROM peers WHERE id=?3
             UNION ALL SELECT sender,id,recipient,peer FROM transcript_routes
               WHERE sender=?1 AND id=?2 AND recipient=?3 AND peer<>?1
               AND peer NOT IN (SELECT id FROM retired_peers)",
            params![me.to_string(), id.to_string(), recipient],
        )?;
    }
    Ok(())
}

// The authenticated transport supplies the author. For DMs bind to the
// original media hash. For groups bind to the signed post digest, including
// the voice bytes, author grant and the digest of the original roster.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Transcript {
    id: Uuid,
    recipient: String,
    original: [u8; 32],
    text: String,
}

fn original(
    db: &Connection,
    peer: EndpointId,
    sender: EndpointId,
    id: Uuid,
    recipient: &str,
) -> Result<Option<[u8; 32]>> {
    Ok(db.query_row(
        "SELECT digest FROM transcript_routes WHERE sender=?1 AND id=?2 AND recipient=?3 AND peer=?4
         UNION ALL SELECT hash FROM messages m JOIN message_media USING(sender,id)
         WHERE m.sender=?1 AND m.id=?2 AND m.recipient=?3 AND ?4 IN (SELECT id FROM peers)
         AND NOT EXISTS(SELECT 1 FROM dm_deletions WHERE sender=?1 AND id=?2)",
        params![sender.to_string(), id.to_string(), recipient, peer.to_string()],
        |r| r.get(0),
    ).optional()?)
}

impl Store {
    pub(crate) fn waiting_transcripts(&self) -> Result<HashSet<EndpointId>> {
        if self.is_deleted()? {
            return Ok(HashSet::new());
        }
        let t = now();
        let mut stmt = self.db.prepare_cached(
            "SELECT DISTINCT peer FROM transcript_ready r
             WHERE sender=?1 AND (legacy_since IS NULL OR legacy_since NOT BETWEEN ?2 AND ?3
             OR EXISTS(SELECT 1 FROM peer_media m WHERE m.peer=r.peer AND m.version IS NOT r.legacy_version))",
        )?;
        let peers = stmt.query_map(
            params![self.account.id.to_string(), t - 86_400_000, t],
            |r| r.get::<_, String>(0),
        )?;
        peers.map(|p| Ok(p?.parse()?)).collect()
    }

    // A legacy attachment handshake carries no application data. Park the
    // backlog until another memo, a version change, or a daily recheck.
    pub(crate) fn park_transcripts(&self, peer: EndpointId) -> Result<()> {
        self.db.execute(
            "UPDATE transcript_outbox SET legacy_since=?2,
             legacy_version=(SELECT version FROM peer_media WHERE peer=?1) WHERE peer=?1",
            params![peer.to_string(), now()],
        )?;
        Ok(())
    }

    pub(crate) fn next_transcript(&self, peer: EndpointId) -> Result<Option<(i64, Transcript)>> {
        if self.is_deleted()? || self.is_bot(peer)? {
            return Ok(None);
        }
        let me = self.account.id;
        let item = self.db.query_row(
            "SELECT generation,id,recipient,text FROM transcript_ready JOIN voice_transcripts USING(sender,id,recipient)
             WHERE sender=?1 AND peer=?2 ORDER BY generation LIMIT 1",
            params![me.to_string(), peer.to_string()],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get(3)?)),
        ).optional()?;
        let Some((generation, id, recipient, text)) = item else {
            return Ok(None);
        };
        let id = id.parse()?;
        let Some(original) = original(&self.db, peer, me, id, &recipient)? else {
            return Ok(None);
        };
        Ok(Some((
            generation,
            Transcript {
                id,
                recipient,
                original,
                text,
            },
        )))
    }

    pub(crate) fn transcript_ack(&self, peer: EndpointId, generation: i64) -> Result<()> {
        self.db.execute(
            "DELETE FROM transcript_outbox WHERE generation=?1 AND peer=?2",
            params![generation, peer.to_string()],
        )?;
        Ok(())
    }

    pub(crate) fn can_receive_transcripts(&self, peer: EndpointId) -> Result<bool> {
        Ok(peer != self.account.id
            && !self.is_deleted()?
            && !self.retired(peer)?
            && !repair::blocked(&self.db, peer)?
            && (self.trusted(peer)?
                || self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM group_routes WHERE peer=?)",
                    [peer.to_string()],
                    |r| r.get::<_, bool>(0),
                )?)
            && !self.is_bot(peer)?)
    }

    pub(crate) fn receive_transcript(&self, peer: EndpointId, record: Transcript) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        ensure!(self.can_receive_transcripts(peer)?);
        let Transcript {
            id,
            recipient,
            original: expected,
            text,
        } = record;
        ensure!(recipient == self.account.id.to_string() || recipient.starts_with("group:"));
        // A private deletion consumes a late retry without disclosing the
        // deletion. An original that has not arrived yet must be retried.
        let hidden: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM dm_deletions WHERE sender=?1 AND id=?2 AND ?3=?4
             UNION ALL SELECT 1 FROM group_deletions WHERE sender=?1 AND id=?2 AND group_id=?3)",
            params![
                peer.to_string(),
                id.to_string(),
                recipient,
                self.account.id.to_string()
            ],
            |r| r.get(0),
        )?;
        if !hidden {
            ensure!(original(&tx, peer, peer, id, &recipient)? == Some(expected));
            transcripts::accept(&tx, peer, id, &recipient, &text)?;
        }
        tx.commit()?;
        Ok(())
    }
}
