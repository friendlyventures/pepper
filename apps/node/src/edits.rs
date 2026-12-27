//! Keep only the latest correction alongside the immutable delivery event.
//! Its author resolves concurrent device edits and supplies a monotonic version.
use super::{
    Denied, Message, Store,
    activity::{self, Update},
    now, valid_body,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS message_edits(
 sender TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, edited_at INTEGER NOT NULL,
 pending_peer TEXT REFERENCES peers(id) ON DELETE SET NULL,
 PRIMARY KEY(sender,id), FOREIGN KEY(sender,id) REFERENCES messages(sender,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS pending_edits ON message_edits(pending_peer) WHERE pending_peer IS NOT NULL;";

const LAST_TIMESTAMP: i64 = 253402300799999;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditRequest {
    id: Uuid,
    body: String,
    #[serde(default)]
    mentions: Vec<super::Mention>,
    expected_edited_at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Change {
    pub(super) id: Uuid,
    pub(super) body: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) mentions: Vec<super::Mention>,
    pub(super) edited_at: i64,
}

pub(super) fn lookup(db: &Connection, author: EndpointId, id: Uuid) -> Result<Message> {
    db.query_row(
        &format!(
            "{} WHERE m.sender=? AND m.id=? AND d.id IS NULL",
            activity::MESSAGES
        ),
        params![author.to_string(), id.to_string()],
        Message::from_row,
    )
    .optional()?
    .ok_or_else(|| Denied::Invalid.into())
}

impl Change {
    fn save(&self, db: &Connection, author: EndpointId, pending: Option<EndpointId>) -> Result<()> {
        let sender = author.to_string();
        let id = self.id.to_string();
        db.execute(
            "INSERT INTO message_edits(sender,id,body,edited_at,pending_peer,mentions) VALUES(?,?,?,?,?,?)
             ON CONFLICT(sender,id) DO UPDATE SET body=excluded.body, edited_at=excluded.edited_at,
                pending_peer=excluded.pending_peer, mentions=excluded.mentions",
            params![
                sender,
                id,
                self.body,
                self.edited_at,
                pending.map(|p| p.to_string()),
                (!self.mentions.is_empty()).then(||serde_json::to_string(&self.mentions)).transpose()?
            ],
        )?;
        // Tombstone even an absent card. The original preview might still be
        // fetching on a device or in flight between nodes.
        db.execute(
            "INSERT INTO link_previews(sender,id) VALUES(?,?)
             ON CONFLICT(sender,id) DO UPDATE SET href=NULL,title=NULL,description=NULL,thumbnail=NULL,pending_peer=NULL",
            params![sender,id])?;
        db.execute(
            "UPDATE messages SET changed=(SELECT MAX(changed)+1 FROM messages) WHERE sender=? AND id=?",
            params![sender,id])?;
        Ok(())
    }

    pub(super) fn receive(&self, db: &Connection, me: EndpointId, peer: EndpointId) -> Result<()> {
        // Derive the author solely from the authenticated Iroh connection.
        if super::deletions::hidden(db, peer, self.id)? {
            return Ok(());
        }
        let original = lookup(db, peer, self.id)?;
        ensure!(
            original.forwarded_from.is_none()
                && original.recipient == me
                && self.edited_at > original.created_at
                && self.edited_at <= LAST_TIMESTAMP,
            Denied::Invalid
        );
        ensure!(
            valid_body(&self.body, original.media.is_some()),
            Denied::Body
        );
        super::mentions::validate(&self.body, &self.mentions, |id| id == me)?;
        if let Some(current) = original.edited_at
            && self.edited_at <= current
        {
            ensure!(
                self.edited_at < current || self.body == original.body,
                Denied::Invalid
            );
            return Ok(());
        }
        self.save(db, peer, None)
    }

    pub(super) fn acknowledge(
        &self,
        db: &Connection,
        me: EndpointId,
        peer: EndpointId,
    ) -> Result<()> {
        db.execute(
            "UPDATE message_edits SET pending_peer=NULL
             WHERE sender=? AND id=? AND pending_peer=? AND edited_at=?",
            params![
                me.to_string(),
                self.id.to_string(),
                peer.to_string(),
                self.edited_at
            ],
        )?;
        Ok(())
    }
}

impl Store {
    pub fn edit_message(&mut self, request: EditRequest) -> Result<Message> {
        let me = self.account.id;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let original = lookup(&tx, me, request.id)?;
        ensure!(original.forwarded_from.is_none(), Denied::Invalid);
        let peer = original.recipient;
        ensure!(
            peer == me
                || tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?)",
                    [peer.to_string()],
                    |row| row.get::<_, bool>(0)
                )?,
            Denied::Unknown
        );
        ensure!(
            valid_body(&request.body, original.media.is_some()),
            Denied::Body
        );
        ensure!(
            (0..=LAST_TIMESTAMP).contains(&request.expected_edited_at),
            Denied::Invalid
        );
        super::mentions::validate(&request.body, &request.mentions, |id| {
            peer != me && id == peer
        })?;
        if original.body == request.body && original.mentions == request.mentions {
            return Ok(original);
        }
        let current = original.edited_at.unwrap_or(0);
        ensure!(request.expected_edited_at == current, Denied::StaleEdit);
        let edited_at = now().max(original.created_at.max(current) + 1);
        ensure!(edited_at <= LAST_TIMESTAMP, Denied::Invalid);
        let change = Change {
            id: request.id,
            body: request.body,
            mentions: request.mentions,
            edited_at,
        };
        change.save(&tx, me, (peer != me).then_some(peer))?;
        let updated = lookup(&tx, me, request.id)?;
        tx.commit()?;
        Ok(updated)
    }

    pub fn waiting_edits(&self) -> Result<HashSet<EndpointId>> {
        let mut stmt = self.db.prepare(
            "SELECT DISTINCT pending_peer FROM message_edits JOIN messages USING(sender,id)
             WHERE pending_peer IS NOT NULL AND status='delivered'",
        )?;
        stmt.query_map([], |r| r.get::<_, String>(0))?
            .map(|id| Ok(id?.parse()?))
            .collect()
    }

    pub fn next_edit(&self, peer: EndpointId) -> Result<Option<Update>> {
        let row = self
            .db
            .query_row(
                "SELECT id,body,edited_at,mentions FROM message_edits JOIN messages USING(sender,id)
             WHERE pending_peer=? AND status='delivered' ORDER BY changed LIMIT 1",
                [peer.to_string()],
                |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?, super::mentions::decode(r.get(3)?)?)),
            )
            .optional()?;
        row.map(|(id, body, edited_at, mentions)| {
            Ok(Update::edit(Change {
                id: id.parse()?,
                mentions,
                body,
                edited_at,
            }))
        })
        .transpose()
    }
}
