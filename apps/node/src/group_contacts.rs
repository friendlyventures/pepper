//! Direct connections between two human members of the same signed roster.
//! Group grants authorize asking once. They are never contact-link secrets.
use super::{
    ContactState, Denied, PendingContact, Store,
    contact_store::{DAY, LIMIT},
    now,
};
use crate::contact::GroupClaim;
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use uuid::Uuid;

pub(super) const SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS group_contact_requests (
        peer TEXT PRIMARY KEY, group_id TEXT NOT NULL, local_grant TEXT NOT NULL,
        peer_grant TEXT NOT NULL, request TEXT NOT NULL, name TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','sent','incoming','approved','declined')),
        expires INTEGER NOT NULL
    ) STRICT;
    CREATE VIEW IF NOT EXISTS group_contact_members AS
        SELECT c.id AS group_id,c.grant AS local_grant,m.id AS peer,m.grant AS peer_grant,
               coalesce(n.name,m.name) AS name
        FROM group_chats c
        JOIN group_members m ON m.group_id=c.id AND m.pending=0
        LEFT JOIN member_names n ON n.id=m.id
        WHERE c.state='joined' AND m.grant!=c.grant
        AND EXISTS(SELECT 1 FROM group_members me WHERE me.group_id=c.id
                   AND me.grant=c.grant AND me.pending=0)
        AND NOT EXISTS(SELECT 1 FROM retired_peers WHERE id=m.id)
        AND NOT EXISTS(SELECT 1 FROM bot_contacts WHERE id=m.id)
        AND NOT EXISTS(SELECT 1 FROM group_bots WHERE id=m.id AND group_id=c.id AND active);
    CREATE VIEW IF NOT EXISTS active_group_contacts AS
        SELECT r.peer,r.group_id,r.state,r.expires,m.name FROM group_contact_requests r
        JOIN group_contact_members m USING(peer,group_id,peer_grant,local_grant)
        WHERE r.peer NOT IN (SELECT id FROM peers);";

fn link_or_contact(db: &Connection, id: &str, time: i64) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)
         OR EXISTS(SELECT 1 FROM contact_invites WHERE peer=?1 AND expires>?2)
         OR EXISTS(SELECT 1 FROM contact_requests WHERE peer=?1 AND expires>?2)",
        params![id, time],
        |r| r.get(0),
    )?)
}

impl Store {
    pub(super) fn pending_contacts(
        &self,
        time: i64,
        incoming: bool,
    ) -> Result<Vec<PendingContact>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT peer,name,NULL FROM contact_invites WHERE ?2 AND expires>?1
                AND peer IS NOT NULL AND peer NOT IN (SELECT id FROM peers)
             UNION ALL SELECT peer,name,NULL FROM contact_requests WHERE NOT ?2 AND expires>?1
                AND peer NOT IN (SELECT id FROM peers)
             UNION ALL SELECT peer,name,group_id FROM active_group_contacts WHERE expires>?1
                AND ((?2 AND state='incoming') OR (NOT ?2 AND state IN ('queued','sent')))
             ORDER BY name,peer",
        )?;
        let mut rows = stmt.query(params![time, incoming])?;
        let mut contacts = vec![];
        while let Some(row) = rows.next()? {
            contacts.push(PendingContact {
                id: row.get::<_, String>(0)?.parse()?,
                name: row.get(1)?,
                via_group: row.get(2)?,
            });
        }
        Ok(contacts)
    }

    pub fn request_group_contact(&mut self, peer: EndpointId, group: &str) -> Result<()> {
        ensure!(
            peer != self.account.id && !self.is_bot(peer)? && !self.is_deleted()?,
            Denied::Contact
        );
        let id = peer.to_string();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let time = now();
        ensure!(!link_or_contact(&tx, &id, time)?, Denied::Contact);
        tx.execute(
            "DELETE FROM group_contact_requests WHERE expires<=?",
            [time],
        )?;
        let retry: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM active_group_contacts
             WHERE peer=? AND group_id=? AND state IN ('queued','sent'))",
            params![id, group],
            |r| r.get(0),
        )?;
        if retry {
            return Ok(());
        }
        super::contact_store::check_request_capacity(&tx, time)?;
        // Only an explicit request by the person who declined can lift their cooldown.
        let changed = tx.execute(
            "INSERT INTO group_contact_requests
             SELECT peer,group_id,local_grant,peer_grant,?,name,'queued',?
             FROM group_contact_members WHERE peer=? AND group_id=?
             ON CONFLICT(peer) DO UPDATE SET group_id=excluded.group_id,local_grant=excluded.local_grant,
                peer_grant=excluded.peer_grant,request=excluded.request,name=excluded.name,state='queued',
                expires=excluded.expires WHERE state='declined'",
            params![Uuid::new_v4().to_string(), time + DAY, id, group],
        )?;
        ensure!(changed == 1, Denied::Contact);
        tx.commit()?;
        Ok(())
    }

    pub fn group_contact_request(&mut self, peer: EndpointId) -> Result<Option<GroupClaim>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = peer.to_string();
        let next = tx
            .query_row(
                "SELECT group_id,local_grant,peer_grant,request,expires,state='queued',
                        NOT EXISTS(SELECT 1 FROM active_group_contacts WHERE peer=?1)
                 FROM group_contact_requests WHERE peer=?1 AND state IN ('queued','sent')
                 AND expires>?2 AND peer NOT IN (SELECT id FROM peers)",
                params![id, now()],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get::<_, String>(3)?,
                        r.get(4)?,
                        r.get::<_, bool>(5)?,
                        r.get::<_, bool>(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((group, sender_grant, recipient_grant, request, expires, queued, decision_only)) =
            next
        else {
            return Ok(None);
        };
        if queued {
            if decision_only {
                tx.execute("DELETE FROM group_contact_requests WHERE peer=?", [id])?;
                tx.commit()?;
                return Ok(None);
            }
            tx.execute(
                "UPDATE group_contact_requests SET state='sent' WHERE peer=?",
                [id],
            )?;
        }
        tx.commit()?;
        Ok(Some(GroupClaim {
            group,
            sender_grant,
            recipient_grant,
            request: request.parse()?,
            expires,
            decision_only,
        }))
    }

    pub fn claim_group_contact(
        &mut self,
        remote: EndpointId,
        claim: &GroupClaim,
    ) -> Result<ContactState> {
        use ContactState::*;
        if remote == self.account.id
            || self.is_deleted()?
            || self.retired(remote)?
            || self.is_bot(remote)?
        {
            return Ok(Rejected);
        }
        let id = remote.to_string();
        let time = now();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Match the original peer, both grants and nonce. Approval makes an
        // independent contact and survives a later departure or lost ACK.
        let prior: Option<(String, bool)> = tx
            .query_row(
                "SELECT state,group_id=? AND local_grant=? AND peer_grant=? AND request=?
                 FROM group_contact_requests WHERE peer=? AND expires>?",
                params![
                    claim.group,
                    claim.recipient_grant,
                    claim.sender_grant,
                    claim.request.to_string(),
                    id,
                    time
                ],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((state, same)) = &prior {
            match state.as_str() {
                "approved" if *same => return Ok(Approved),
                "incoming" if *same => {
                    let active: bool = tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM active_group_contacts WHERE peer=?)",
                        [&id],
                        |r| r.get(0),
                    )?;
                    if active && !claim.decision_only {
                        return Ok(Pending);
                    }
                    if active {
                        // An authenticated sender cannot alternate withdrawal
                        // and resubmission to keep waking the same person.
                        tx.execute(
                            "UPDATE group_contact_requests SET state='declined',expires=? WHERE peer=?",
                            params![time + DAY, id],
                        )?;
                    } else {
                        tx.execute("DELETE FROM group_contact_requests WHERE peer=?", [id])?;
                    }
                    tx.commit()?;
                    return Ok(Rejected);
                }
                // Crossed requests converge on one prompt, never automatic trust.
                "queued" | "sent" if remote < self.account.id => (),
                _ => return Ok(Rejected),
            }
        }
        // Ignore nearly expired first deliveries. A sender must not be
        // able to force a fresh notification every second using tiny TTLs.
        if claim.decision_only
            || claim.expires < time + 5 * 60 * 1000
            || link_or_contact(&tx, &id, time)?
        {
            return Ok(Rejected);
        }
        let full: bool = tx.query_row(
            "SELECT count(*)>=? FROM group_contact_requests
             WHERE expires>? AND state IN ('incoming','declined')",
            params![LIMIT, time],
            |r| r.get(0),
        )?;
        if full {
            return Ok(Rejected);
        }
        // Do not start another day of pending approval after delayed delivery.
        let changed = tx.execute(
            "INSERT OR REPLACE INTO group_contact_requests
             SELECT peer,group_id,local_grant,peer_grant,?,name,'incoming',?
             FROM group_contact_members
             WHERE peer=? AND group_id=? AND local_grant=? AND peer_grant=?",
            params![
                claim.request.to_string(),
                claim.expires.min(time + DAY),
                id,
                claim.group,
                claim.recipient_grant,
                claim.sender_grant,
            ],
        )?;
        if changed == 0 {
            return Ok(Rejected);
        }
        tx.execute(
            "DELETE FROM group_contact_requests WHERE expires<=?",
            [time],
        )?;
        super::push::request(&tx, &id, time)?;
        tx.commit()?;
        Ok(Pending)
    }

    pub fn finish_group_contact(
        &mut self,
        peer: EndpointId,
        claim: &GroupClaim,
        approved: bool,
    ) -> Result<()> {
        let id = peer.to_string();
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let name: Option<String> = tx
            .query_row(
                "DELETE FROM group_contact_requests WHERE peer=? AND state='sent' AND request=?
                 AND group_id=? AND local_grant=? AND peer_grant=? AND expires>? RETURNING name",
                params![
                    id,
                    claim.request.to_string(),
                    claim.group,
                    claim.sender_grant,
                    claim.recipient_grant,
                    now()
                ],
                |r| r.get(0),
            )
            .optional()?;
        if approved && let Some(name) = name {
            tx.execute("INSERT OR IGNORE INTO peers VALUES(?,?)", params![id, name])?;
        }
        tx.commit()?;
        Ok(())
    }
}

pub(super) fn respond(db: &Connection, id: &str, approve: bool, time: i64) -> Result<bool> {
    let name: Option<String> = db
        .query_row(
            "SELECT name FROM active_group_contacts
             WHERE peer=? AND state='incoming' AND expires>?",
            params![id, time],
            |r| r.get(0),
        )
        .optional()?;
    let Some(name) = name else {
        return Ok(false);
    };
    if approve {
        db.execute("INSERT INTO peers VALUES(?,?)", params![id, name])?;
    }
    db.execute(
        "UPDATE group_contact_requests SET state=?,expires=? WHERE peer=?",
        params![
            if approve { "approved" } else { "declined" },
            time + DAY,
            id
        ],
    )?;
    Ok(true)
}
