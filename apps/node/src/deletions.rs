//! Preserve each stream position and the digest used by repair, but erase
//! content. Only "me" on an unacknowledged send retains a delivery copy.
use super::{
    Denied, MessageRef, Store, activity::Update, digest, event_bytes, next_sequence, now, push,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS dm_deletions(
 sender TEXT NOT NULL, id TEXT NOT NULL,
 original_digest BLOB NOT NULL CHECK(length(original_digest)=32),
 everyone INTEGER NOT NULL, pending_peer TEXT REFERENCES peers(id) ON DELETE SET NULL,
 delivery BLOB,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS pending_dm_deletions ON dm_deletions(pending_peer) WHERE pending_peer IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS release_delivery_copy AFTER UPDATE OF status ON messages
 WHEN NEW.status='delivered' BEGIN
    UPDATE dm_deletions SET delivery=NULL WHERE sender=NEW.sender AND id=NEW.id AND delivery IS NOT NULL;
 END;";

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Me,
    Everyone,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DeleteRequest {
    sender: EndpointId,
    id: Uuid,
    scope: Scope,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    pub(super) sender: EndpointId,
    pub(super) id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) submission_id: Option<String>,
}

// The sender may need to fill a gap without sending the deleted original.
// This shape is disjoint from an Event. It never leaves node-to-node transport.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Marker {
    sender: EndpointId,
    recipient: EndpointId,
    id: Uuid,
    sequence: i64,
    created_at: i64,
    redacted: [u8; 32],
}

pub(super) fn hidden(db: &Connection, sender: EndpointId, id: Uuid) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM dm_deletions WHERE sender=? AND id=?)",
        params![sender.to_string(), id.to_string()],
        |r| r.get(0),
    )?)
}

pub(super) fn checkpoint(row: &rusqlite::Row<'_>) -> rusqlite::Result<[u8; 32]> {
    Ok(match row.get::<_, Option<[u8; 32]>>(2)? {
        Some(original) => original,
        None => digest(&event_bytes(row)?),
    })
}

fn erase(
    db: &Connection,
    me: EndpointId,
    target: MessageRef,
    everyone: bool,
    remote: Option<EndpointId>,
) -> Result<()> {
    let sender = target.sender.to_string();
    let id = target.id.to_string();
    let (recipient, sequence, created_at, saved, prior) = db.query_row(
        "SELECT m.recipient,m.seq,json_extract(CAST(m.wire AS TEXT),'$.createdAt'),m.status='saved',d.everyone
         FROM messages m LEFT JOIN dm_deletions d USING(sender,id) WHERE m.sender=? AND m.id=?",
        params![sender, id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get::<_, bool>(3)?,
                r.get::<_, Option<bool>>(4)?,
            ))
        },
    ).optional()?.ok_or(Denied::Invalid)?;
    let recipient: EndpointId = recipient.parse()?;
    let peer = if target.sender == me {
        recipient
    } else {
        ensure!(recipient == me, Denied::Invalid);
        target.sender
    };
    ensure!(remote.is_none_or(|p| p == peer), Denied::Invalid);
    if prior.is_some_and(|both| both || !everyone) {
        return Ok(());
    }
    let trusted = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?)",
        [peer.to_string()],
        |r| r.get::<_, bool>(0),
    )?;
    let pending = (everyone && remote.is_none() && trusted).then(|| peer.to_string());
    if prior.is_some() {
        db.execute(
            "UPDATE dm_deletions SET everyone=1,pending_peer=?,delivery=NULL WHERE sender=? AND id=?",
            params![pending, sender, id],
        )?;
        return Ok(());
    }
    let original = db.query_row(
        "SELECT wire,jpeg FROM messages LEFT JOIN message_images USING(sender,id)
         WHERE sender=? AND id=?",
        params![sender, id],
        event_bytes,
    )?;
    let marker = Marker {
        sender: target.sender,
        recipient,
        id: target.id,
        sequence,
        created_at,
        redacted: digest(&original),
    };
    // Preserve just the header for an outstanding delivery. Its media
    // reference is hidden now and released when the delivery is cleared.
    let delivery = (saved && !everyone && trusted).then_some(super::split_event(&original)?.0);
    db.execute(
        "INSERT INTO dm_deletions VALUES(?,?,?,?,?,?)",
        params![sender, id, marker.redacted, everyone, pending, delivery],
    )?;
    db.execute(
        "UPDATE messages SET wire=?, changed=(SELECT MAX(changed)+1 FROM messages)
         WHERE sender=? AND id=?",
        params![serde_json::to_vec(&marker)?, sender, id],
    )?;
    let key = params![sender, id];
    if delivery.is_none() {
        db.execute("DELETE FROM message_mentions WHERE sender=? AND id=?", key)?;
        db.execute("DELETE FROM message_media WHERE sender=? AND id=?", key)?;
    }
    db.execute("DELETE FROM message_edits WHERE sender=? AND id=?", key)?;
    db.execute("DELETE FROM link_previews WHERE sender=? AND id=?", key)?;
    db.execute("DELETE FROM receipts WHERE sender=? AND id=?", key)?;
    db.execute("DELETE FROM reactions WHERE sender=? AND id=?", key)?;
    db.execute("DELETE FROM caption_reactions WHERE sender=? AND id=?", key)?;
    let removed = target.sender == me
        && db.execute(
            "DELETE FROM reaction_alerts WHERE peer=?1 AND message IN (?2,'caption:'||?2)",
            params![peer.to_string(), id],
        )? > 0;
    if db.execute("DELETE FROM unread WHERE sender=? AND id=?", key)? > 0 || removed {
        push::queue_refresh(db, now())?;
    }
    Ok(())
}

impl Store {
    pub fn delete_message(&mut self, request: DeleteRequest) -> Result<()> {
        let tx = self.db.transaction()?;
        let target = MessageRef {
            sender: request.sender,
            id: request.id,
        };
        erase(
            &tx,
            self.account.id,
            target,
            matches!(request.scope, Scope::Everyone),
            None,
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(super) fn receive_marker(
        &mut self,
        peer: EndpointId,
        marker: Marker,
        history: bool,
    ) -> Result<Uuid> {
        let me = self.account.id;
        ensure!(
            marker.sender == peer
                && marker.recipient == me
                && marker.sequence > 0
                && (1..=253402300799999).contains(&marker.created_at),
            Denied::Invalid
        );
        let tx = self.db.transaction()?;
        let sender = peer.to_string();
        let recipient = me.to_string();
        let id = marker.id.to_string();
        let existing = tx.query_row(
            "SELECT wire,jpeg,original_digest,seq FROM messages LEFT JOIN message_images USING(sender,id)
             LEFT JOIN dm_deletions USING(sender,id) WHERE sender=? AND id=? AND recipient=?",
            params![sender, id, recipient],
            |r| Ok((checkpoint(r)?, r.get::<_, i64>(3)?)),
        ).optional()?;
        if let Some((digest, seq)) = existing {
            ensure!(
                digest == marker.redacted && seq == marker.sequence,
                Denied::Conflict
            );
            // A live marker can race an original whose ACK was lost. A
            // historical skip must never erase a peer's existing local copy.
            if !history {
                erase(
                    &tx,
                    me,
                    MessageRef {
                        sender: peer,
                        id: marker.id,
                    },
                    true,
                    Some(peer),
                )?;
            }
        } else {
            if next_sequence(&tx, &sender, &recipient)? != marker.sequence {
                if !history {
                    self.repair_due.insert(peer);
                }
                anyhow::bail!("sequence gap");
            }
            tx.execute(
                "INSERT INTO messages VALUES(?,?,?,?,?,NULL,'received',
                 (SELECT COALESCE(MAX(changed),0)+1 FROM messages))",
                params![
                    id,
                    sender,
                    recipient,
                    marker.sequence,
                    serde_json::to_vec(&marker)?
                ],
            )?;
            tx.execute(
                "INSERT INTO dm_deletions VALUES(?,?,?,?,NULL,NULL)",
                params![sender, id, marker.redacted, !history],
            )?;
        }
        tx.commit()?;
        Ok(marker.id)
    }

    pub fn waiting_deletes(&self) -> Result<HashSet<EndpointId>> {
        self.db
            .prepare(
                "SELECT DISTINCT pending_peer FROM dm_deletions JOIN messages USING(sender,id)
        WHERE pending_peer IS NOT NULL AND status<>'saved'",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|peer| Ok(peer?.parse()?))
            .collect()
    }

    pub fn next_delete(&self, peer: EndpointId) -> Result<Option<Update>> {
        let row = self
            .db
            .query_row(
                "SELECT sender,id FROM dm_deletions JOIN messages USING(sender,id)
             WHERE pending_peer=? AND status<>'saved' ORDER BY changed LIMIT 1",
                [peer.to_string()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        row.map(|(sender, id)| {
            Ok(Update::delete(MessageRef {
                sender: sender.parse()?,
                id: id.parse()?,
            }))
        })
        .transpose()
    }

    pub(super) fn receive_delete(&mut self, peer: EndpointId, target: MessageRef) -> Result<()> {
        let tx = self.db.transaction()?;
        erase(&tx, self.account.id, target, true, Some(peer))?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lost_ack_retraction_preserves_sequence_and_repair_without_restoring_content() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut alice = Store::open(&root.path().join("a"), Some("Alice"))?;
        let mut bob = Store::open(&root.path().join("b"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let first = alice.submit(b, Uuid::new_v4(), "original".into(), None)?;
        let original = alice.pending(b)?.unwrap();
        bob.receive(a, &original)?;
        let reference = MessageRef {
            sender: a,
            id: first.id,
        };
        let second = alice.submit(b, Uuid::new_v4(), "second".into(), Some(reference))?;
        alice.delete_message(DeleteRequest {
            sender: a,
            id: first.id,
            scope: Scope::Everyone,
        })?;
        let withdrawn = alice.pending(b)?.unwrap();
        assert!(!String::from_utf8_lossy(&withdrawn).contains("original"));
        bob.receive(a, &withdrawn)?;
        bob.receive(a, &withdrawn)?;
        bob.receive(a, &original)?;
        let mut conflicting: super::super::Event = serde_json::from_slice(&original)?;
        conflicting.body = "not the original".into();
        assert!(bob.receive(a, &serde_json::to_vec(&conflicting)?).is_err());
        assert_eq!(bob.sync(0)?.unread_count, 0);
        assert!(bob.sync(0)?.messages.is_empty());
        alice.delivered(first.id)?;
        alice.repair_batch(b, bob.received_tip(a)?)?;
        assert_eq!(bob.receive(a, &alice.pending(b)?.unwrap())?, second.id);
        alice.delivered(second.id)?;

        // A replacement archive fills the missing sequence with a skip.
        let mut fresh =
            Store::open_with_key(&root.path().join("backup"), Some(("Bob", bob.key.clone())))?;
        fresh.peer(a, "Alice")?;
        fresh.apply_repair(a, alice.repair_batch(b, None)?)?;
        let page = fresh.sync(0)?;
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.messages[0].reply_to, Some(reference));
        assert_eq!(page.deletions[0].id, first.id);
        assert_eq!(page.unread_count, 0);
        // Rebuilding a derived index must not resurrect a deleted notification.
        bob.db
            .execute_batch("DROP TABLE push_jobs; DROP TABLE push_routes; DROP TABLE unread;")?;
        drop(bob);
        let reopened = Store::open(&root.path().join("b"), None)?;
        assert_eq!(reopened.sync(0)?.unread_count, 1);
        Ok(())
    }

    #[test]
    fn only_participants_can_retract_and_late_activity_cannot_repopulate_deleted_content()
    -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut alice = Store::open(&root.path().join("a"), Some("Alice"))?;
        let mut bob = Store::open(&root.path().join("b"), Some("Bob"))?;
        let (a, b) = (alice.account.id, bob.account.id);
        alice.peer(b, "Bob")?;
        bob.peer(a, "Alice")?;
        let outsider = iroh::SecretKey::generate().public();
        alice.peer(outsider, "Carol")?;
        let sent = alice.submit(b, Uuid::new_v4(), "https://example.org/".into(), None)?;
        let id = sent.id;
        bob.receive(a, &alice.pending(b)?.unwrap())?;
        alice.delivered(id)?;
        assert!(
            alice
                .receive_activity(outsider, Update::delete(MessageRef { sender: a, id }))
                .is_err()
        );
        alice.device_activity(
            "/v1/activity",
            json!({"peer":b,"reaction":{"id":id,"sender":a,"emoji":"🔥"},
            "linkPreview":{"id":id,"preview":{"href":"https://example.org/","title":"Preview"}}}),
        )?;
        let preview = alice.next_previews(b)?.unwrap();
        let reaction = alice.next_activity(b)?.unwrap();
        let edit = json!({"id":id,"body":"new body","expectedEditedAt":0});
        alice.edit_message(serde_json::from_value(edit.clone())?)?;
        let pending = alice.next_edit(b)?.unwrap();

        bob.delete_message(DeleteRequest {
            sender: a,
            id,
            scope: Scope::Everyone,
        })?;
        alice.receive_activity(b, bob.next_delete(a)?.unwrap())?;
        assert!(alice.edit_message(serde_json::from_value(edit)?).is_err());
        for update in [pending, preview, reaction] {
            bob.receive_activity(a, update)?;
        }
        for store in [&alice, &bob] {
            assert!(store.sync(0)?.messages.is_empty());
            assert_eq!(store.sync(0)?.deletions.len(), 1);
            for table in [
                "reactions",
                "receipts",
                "message_edits",
                "link_previews",
                "unread",
            ] {
                assert_eq!(
                    store
                        .db
                        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                            .get::<_, i64>(0))?,
                    0
                );
            }
        }
        Ok(())
    }
}
