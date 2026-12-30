//! A peer may request only our acknowledged messages to that same peer.
//! A missing suffix can be filled. A conflicting log cannot be merged by
//! treating a contact's copy as proof that we authored a particular message.
use super::{Denied, Store, deletions, edits, event_bytes, link_previews, next_sequence};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[path = "federation_files.rs"]
pub(crate) mod files;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS dm_conflicts(
 peer TEXT PRIMARY KEY REFERENCES peers(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE IF NOT EXISTS peer_file_progress(
 transfer BLOB PRIMARY KEY CHECK(length(transfer)=32),
 next INTEGER NOT NULL CHECK(next BETWEEN 1 AND 4096), touched INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS peer_file_expiry ON peer_file_progress(touched);";

pub(super) fn blocked(db: &Connection, peer: EndpointId) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM dm_conflicts WHERE peer=?)",
        [peer.to_string()],
        |row| row.get(0),
    )?)
}

// Only a prefix can exist: receive_event requires exactly the next seq, and
// messages are immutable, including attachment bytes. Edits live outside this log.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Tip {
    sequence: i64,
    digest: [u8; 32],
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Metadata {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mentions: Vec<super::Mention>,
    edit: Option<edits::Change>,
    preview: Option<link_previews::Change>,
}

impl Metadata {
    pub(super) fn apply(
        self,
        db: &Connection,
        me: EndpointId,
        peer: EndpointId,
        id: Uuid,
    ) -> Result<()> {
        if let Some(edit) = self.edit {
            ensure!(edit.id == id, Denied::Invalid);
            edit.receive(db, me, peer)?;
        }
        if let Some(change) = self.preview {
            ensure!(change.id == id, Denied::Invalid);
            change.apply(db, me, peer, false)?;
        }
        Ok(())
    }
}

const LIMIT: usize = 64;
pub const MAX_RESPONSE: usize = super::images::MAX_MEDIA_REPLY;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Item {
    original: String,
    metadata: Metadata,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    // Exchange both checkpoints even if the requester has nothing to fetch:
    // after a sender-only rollback, the recipient may never need to restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) media: Option<super::peer_media::MediaSupport>,
    reverse: Option<Tip>,
    items: Vec<Item>,
    more: bool,
}

impl Batch {
    pub(crate) fn strip_mentions(&mut self) {
        for item in &mut self.items {
            item.metadata.mentions.clear();
            if let Some(edit) = &mut item.metadata.edit {
                edit.mentions.clear();
            }
        }
    }

    // Large files occupy a page of their own so a claimed manifest is
    // always checked against the next expected direct-message sequence.
    pub(crate) fn transfer(&self) -> Result<Option<std::sync::Arc<files::Transfer>>> {
        ensure!(self.items.len() <= LIMIT);
        for item in &self.items {
            if let Some(file) = files::Transfer::direct(&STANDARD.decode(&item.original)?)? {
                ensure!(self.items.len() == 1);
                return Ok(Some(file));
            }
        }
        Ok(None)
    }

    pub(crate) fn downgrade_previews(&mut self, level: super::LegacyPreview) {
        for item in &mut self.items {
            item.metadata.preview = item
                .metadata
                .preview
                .as_ref()
                .and_then(|change| change.compatible(level));
        }
    }
}

impl Store {
    pub fn repair_targets(&mut self, sweep: bool) -> Result<Vec<EndpointId>> {
        if !sweep {
            return Ok(self.repair_due.drain().collect());
        }
        self.repair_due.clear();
        self.db
            .prepare("SELECT id FROM peers ORDER BY id")?
            .query_map([], |row| row.get::<_, String>(0))?
            .map(|id| Ok(id?.parse()?))
            .collect()
    }

    pub fn received_tip(&self, peer: EndpointId) -> Result<Option<Tip>> {
        ensure!(self.trusted(peer)?, Denied::Unknown);
        Ok(self
            .db
            .query_row(
                "SELECT wire,jpeg,original_digest,seq FROM messages LEFT JOIN message_images USING(sender,id)
             LEFT JOIN dm_deletions USING(sender,id)
             WHERE sender=? AND recipient=? ORDER BY seq DESC LIMIT 1",
                params![peer.to_string(), self.account.id.to_string()],
                |row| {
                    Ok(Tip {
                        sequence: row.get(3)?,
                        digest: deletions::checkpoint(row)?,
                    })
                },
            )
            .optional()?)
    }

    fn check_outgoing(&self, peer: EndpointId, tip: &Tip) -> Result<bool> {
        ensure!(tip.sequence > 0, Denied::Invalid);
        let original = self
            .db
            .query_row(
                "SELECT wire,jpeg,original_digest FROM messages LEFT JOIN message_images USING(sender,id)
             LEFT JOIN dm_deletions USING(sender,id)
             WHERE sender=? AND recipient=? AND seq=?",
                params![self.account.id.to_string(), peer.to_string(), tip.sequence],
                deletions::checkpoint,
            )
            .optional()?;
        if original == Some(tip.digest) {
            return Ok(true);
        }
        // Quarantine only this direction. Never replace conflicting records
        // or acknowledge pending submissions based on a checkpoint.
        if self.db.execute(
            "INSERT OR IGNORE INTO dm_conflicts VALUES(?)",
            [peer.to_string()],
        )? != 0
        {
            eprintln!(
                "Conflicting direct message history. Outbound delivery to the affected contact is paused."
            );
        }
        Ok(false)
    }

    pub fn repair_batch(&self, peer: EndpointId, after: Option<Tip>) -> Result<Batch> {
        let mut batch = Batch {
            media: None,
            reverse: self.received_tip(peer)?,
            items: Vec::new(),
            more: false,
        };
        if let Some(tip) = &after
            && !self.check_outgoing(peer, tip)?
        {
            return Ok(batch);
        }
        if blocked(&self.db, peer)? {
            return Ok(batch);
        }
        let mut seq = after.map_or(0, |tip| tip.sequence);
        let mut stmt = self.db.prepare(
            "SELECT m.wire,i.jpeg,m.seq,m.id,e.body,e.edited_at,l.id,l.href,l.title,l.description,m.status,l.thumbnail,mm.spans,e.mentions
             FROM messages m LEFT JOIN message_mentions mm USING(sender,id) LEFT JOIN message_images i USING(sender,id)
             LEFT JOIN message_edits e USING(sender,id)
             LEFT JOIN link_previews l USING(sender,id)
             WHERE m.sender=? AND m.recipient=? AND m.seq>? ORDER BY m.seq LIMIT ?",
        )?;
        let mut rows = stmt.query(params![
            self.account.id.to_string(),
            peer.to_string(),
            seq,
            crate::sql_numbers::SqlUnsigned(LIMIT + 1)
        ])?;
        let mut bytes = 0;
        while let Some(row) = rows.next()? {
            // The partial outbox still owns every unacknowledged message.
            if row.get::<_, String>(10)? != "delivered" {
                break;
            }
            seq += 1;
            ensure!(row.get::<_, i64>(2)? == seq, "non-contiguous archive");
            let id = row.get::<_, String>(3)?.parse()?;
            let edit = match row.get::<_, Option<String>>(4)? {
                Some(body) => Some(edits::Change {
                    id,
                    body,
                    edited_at: row.get(5)?,
                    mentions: super::mentions::decode(row.get(13)?)?,
                }),
                None => None,
            };
            let preview = if row.get::<_, Option<String>>(6)?.is_some() {
                Some(link_previews::Change {
                    id,
                    preview: link_previews::Preview::from_row(row, 7)?,
                })
            } else {
                None
            };
            let mut item = Item {
                original: String::new(),
                metadata: Metadata {
                    edit,
                    preview,
                    mentions: super::mentions::decode(row.get(12)?)?,
                },
            };
            // Base64 never needs JSON escaping. Measure before encoding so
            // a clip that belongs on the next page doesn't get copied twice.
            let wire = event_bytes(row)?;
            let large = files::Transfer::direct(&wire)?.is_some();
            if large && !batch.items.is_empty() {
                batch.more = true;
                break;
            }
            bytes += wire.len().div_ceil(3) * 4 + serde_json::to_vec(&item)?.len() + 1;
            if batch.items.len() == LIMIT || (!batch.items.is_empty() && bytes > 1024 * 1024 - 512)
            {
                batch.more = true;
                break;
            }
            ensure!(bytes <= MAX_RESPONSE - 512);
            item.original = STANDARD.encode(wire);
            batch.items.push(item);
            if large {
                batch.more = true;
                break;
            }
        }
        Ok(batch)
    }

    pub fn apply_repair(&mut self, peer: EndpointId, batch: Batch) -> Result<bool> {
        ensure!(self.trusted(peer)?, Denied::Unknown);
        ensure!(
            batch.items.len() <= LIMIT && (!batch.more || !batch.items.is_empty()),
            Denied::Invalid
        );
        self.observe_media(peer, batch.media)?;
        if let Some(tip) = batch.reverse {
            self.check_outgoing(peer, &tip)?;
        }
        let sender = peer.to_string();
        let recipient = self.account.id.to_string();
        let before = next_sequence(&self.db, &sender, &recipient)?;
        for mut item in batch.items {
            let spans = std::mem::take(&mut item.metadata.mentions);
            self.receive_event(
                peer,
                &STANDARD.decode(item.original)?,
                &spans,
                Some(item.metadata),
            )?;
        }
        // An identical replay is harmless but cannot schedule an endless
        // series of immediate requests by setting the continuation flag.
        Ok(batch.more && next_sequence(&self.db, &sender, &recipient)? > before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::MessageRef;

    #[test]
    fn repair_validates_file_payload_before_restoring_it() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
        let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let upload =
            serde_json::from_str(r#"{"kind":"file","name":"file.txt","size":3,"jpeg":"YWJj"}"#)?;
        let sent = alice.submit_message(b, Uuid::new_v4(), String::new(), None, Some(upload))?;
        alice.delivered(sent.id)?;
        let mut broken = alice.repair_batch(b, None)?;
        let mut bytes = STANDARD.decode(&broken.items[0].original)?;
        bytes.pop();
        broken.items[0].original = STANDARD.encode(bytes);
        assert!(bob.apply_repair(a, broken).is_err());
        assert!(bob.sync(0)?.messages.is_empty());
        bob.apply_repair(a, alice.repair_batch(b, None)?)?;
        assert_eq!(
            bob.message_image(MessageRef {
                sender: a,
                id: sent.id
            })?,
            "YWJj"
        );
        assert_eq!(bob.sync(0)?.unread_count, 0);
        Ok(())
    }

    #[test]
    fn repair_is_peer_scoped_and_never_acks_or_silences_live_delivery() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
        let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        let c = iroh::SecretKey::generate().public();
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let first = alice.submit(b, Uuid::new_v4(), "first".into(), None)?;
        alice.delivered(first.id)?;
        let reply = alice.submit(
            b,
            Uuid::new_v4(),
            "reply".into(),
            Some(MessageRef {
                sender: a,
                id: first.id,
            }),
        )?;
        let live = alice.pending(b)?.unwrap();
        assert!(bob.receive(a, &live).is_err());
        assert_eq!(bob.repair_targets(false)?, vec![a]);

        assert!(alice.repair_batch(c, None).is_err());
        alice.peer(c, "Carol")?;
        assert!(alice.repair_batch(c, None)?.items.is_empty());
        // Metadata for a different message must roll back the original too.
        let mut malformed = alice.repair_batch(b, None)?;
        malformed.items[0].metadata.preview = Some(link_previews::Change {
            id: reply.id,
            preview: None,
        });
        assert!(bob.apply_repair(a, malformed).is_err());
        assert!(bob.sync(0)?.messages.is_empty());
        let history = alice.repair_batch(b, None)?;
        assert_eq!(history.items.len(), 1);
        bob.apply_repair(a, history)?;
        let mut duplicate = alice.repair_batch(b, None)?;
        duplicate.more = true;
        assert!(!bob.apply_repair(a, duplicate)?);
        assert_eq!(bob.sync(0)?.messages.len(), 1);
        assert_eq!(bob.sync(0)?.unread_count, 0);

        assert_eq!(bob.receive(a, &live)?, reply.id);
        assert!(
            alice
                .repair_batch(b, bob.received_tip(a)?)?
                .items
                .is_empty()
        );
        // A matching checkpoint on a saved message is a lost ACK. A retry
        // must still receive its normal byte-for-byte receipt.
        assert_eq!(alice.pending(b)?.unwrap(), live);
        assert_eq!(bob.receive(a, &live)?, reply.id);
        assert_eq!(bob.sync(0)?.unread_count, 1);
        Ok(())
    }

    #[test]
    fn sender_rollback_and_divergence_stop_only_the_affected_stream() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut alice = Store::open(&root.path().join("alice"), Some("Alice"))?;
        let mut bob = Store::open(&root.path().join("bob"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        alice.submit(b, Uuid::new_v4(), "original".into(), None)?;
        bob.receive(a, &alice.pending(b)?.unwrap())?;
        let c = iroh::SecretKey::generate().public();
        for conflict in [false, true] {
            let path = root.path().join(conflict.to_string());
            let mut restored = Store::open_with_key(&path, Some(("Alice", alice.key.clone())))?;
            restored.peer(b, "Bob")?;
            restored.peer(c, "Carol")?;
            if conflict {
                restored.submit(b, Uuid::new_v4(), "different".into(), None)?;
                assert!(bob.receive(a, &restored.pending(b)?.unwrap()).is_err());
                assert!(
                    restored
                        .repair_batch(b, bob.received_tip(a)?)?
                        .items
                        .is_empty()
                );
            } else {
                // A sender that comes back first learns it is behind from
                // the reverse checkpoint, even if nobody has sent again.
                restored.apply_repair(b, bob.repair_batch(a, None)?)?;
            }
            drop(restored);
            let mut restored = Store::open(&path, None)?;
            assert!(restored.pending(b)?.is_none());
            assert!(restored.waiting()?.is_empty());
            assert!(
                restored
                    .submit(b, Uuid::new_v4(), "next".into(), None)
                    .is_err()
            );
            restored.submit(c, Uuid::new_v4(), "unrelated".into(), None)?;
            assert_eq!(restored.waiting()?, vec![c]);
            assert_eq!(bob.sync(0)?.messages[0].body, "original");
        }
        Ok(())
    }
}
