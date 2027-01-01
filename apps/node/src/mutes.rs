//! Conversation alerts are a property of this account only. No mute travels
//! in a message, a group roster or a bot event.
use super::*;
use std::collections::BTreeMap;

// Acks outlive individual chats, so a replay after leaving or removing a
// chat cannot restore an old mute. Blocking an assigned bot is reversible
// and independent of muting it.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS chat_mutes(
    peer TEXT PRIMARY KEY, until INTEGER NOT NULL CHECK(until=-1 OR until>0)
) STRICT;
CREATE TABLE IF NOT EXISTS device_mute_acks(
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    ack INTEGER NOT NULL
) STRICT;
-- A device can stay offline across leave/rejoin or loss of a bot assignment.
-- Bind edits to that lifetime without sharing actual grants. An absent token
-- means the original lifetime, so most accounts never need to send one.
CREATE TABLE IF NOT EXISTS chat_mute_scopes(
    peer TEXT PRIMARY KEY, scope TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS mute_drop_peer AFTER DELETE ON peers BEGIN
    DELETE FROM chat_mutes WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS mute_unassign_bot AFTER UPDATE OF assigned ON bot_contacts
 WHEN OLD.assigned AND NOT NEW.assigned BEGIN
    DELETE FROM chat_mutes WHERE peer=OLD.id;
    INSERT INTO chat_mute_scopes VALUES(OLD.id,lower(hex(randomblob(16))))
    ON CONFLICT(peer) DO UPDATE SET scope=excluded.scope;
END;
-- Removal and reassignment between two directory syncs leave assigned=true.
CREATE TRIGGER IF NOT EXISTS mute_reassign_bot AFTER UPDATE OF assignment ON bot_access
 WHEN NEW.assignment<>OLD.assignment BEGIN
    DELETE FROM chat_mutes WHERE peer=OLD.id;
    INSERT INTO chat_mute_scopes VALUES(OLD.id,lower(hex(randomblob(16))))
    ON CONFLICT(peer) DO UPDATE SET scope=excluded.scope;
END;
CREATE TRIGGER IF NOT EXISTS mute_drop_bot AFTER DELETE ON bot_contacts BEGIN
    DELETE FROM chat_mute_scopes WHERE peer=OLD.id;
    DELETE FROM chat_mutes WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS mute_leave_group AFTER UPDATE OF state,grant ON group_chats
 WHEN OLD.state='joined' AND (NEW.state<>'joined' OR NEW.grant<>OLD.grant) BEGIN
    DELETE FROM chat_mutes WHERE peer=OLD.id;
    INSERT INTO chat_mute_scopes VALUES(OLD.id,lower(hex(randomblob(16))))
    ON CONFLICT(peer) DO UPDATE SET scope=excluded.scope;
END;
CREATE TRIGGER IF NOT EXISTS mute_drop_group AFTER DELETE ON group_chats BEGIN
    DELETE FROM chat_mute_scopes WHERE peer=OLD.id;
    DELETE FROM chat_mutes WHERE peer=OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS mute_retire AFTER INSERT ON retirement BEGIN
    DELETE FROM chat_mute_scopes;
    DELETE FROM chat_mutes;
END;";

#[derive(Serialize)]
pub struct Snapshot {
    pub peers: BTreeMap<String, i64>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub scopes: BTreeMap<String, String>,
    pub ack: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    peer: String,
    scope: Option<String>,
    until: i64,
    seq: i64,
}

pub(super) fn is_muted(db: &Connection, peer: &str, now_ms: i64) -> Result<bool> {
    Ok(db
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM chat_mutes WHERE peer=? AND (until=-1 OR until>?))",
        )?
        .query_row(params![peer, now_ms], |row| row.get(0))?)
}

fn ack(db: &Connection, device: &str) -> Result<i64> {
    Ok(db
        .query_row(
            "SELECT ack FROM device_mute_acks WHERE device=?",
            [device],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_default())
}

impl Store {
    pub(super) fn mute_snapshot(&self, device: &str, now_ms: i64) -> Result<Snapshot> {
        let peers = self
            .db
            .prepare_cached("SELECT peer,until FROM chat_mutes WHERE until=-1 OR until>?")?
            .query_map([now_ms], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let scopes = self
            .db
            .prepare_cached(
                "SELECT peer,scope FROM chat_mute_scopes
                 WHERE EXISTS(SELECT 1 FROM group_chats WHERE id=chat_mute_scopes.peer AND state='joined')
                    OR EXISTS(SELECT 1 FROM bot_contacts WHERE id=chat_mute_scopes.peer AND assigned)",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Snapshot {
            peers,
            scopes,
            ack: ack(&self.db, device)?,
        })
    }

    pub(crate) fn update_mutes(&mut self, token: &str, request: Request) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let device: String = tx
            .query_row(
                "SELECT id FROM devices WHERE digest=?",
                [digest(token.as_bytes())],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(Denied::Auth)?;
        let applied = ack(&tx, &device)?;
        ensure!((1..=64).contains(&request.changes.len()), Denied::Invalid);
        let mut last = 0;
        for change in &request.changes {
            ensure!(
                change.seq > last
                    && change.seq < (1i64 << 53)
                    && (-1..=8_640_000_000_000_000).contains(&change.until),
                Denied::Invalid
            );
            last = change.seq;
        }
        if last <= applied {
            return Ok(());
        }
        let time = now();
        for Change {
            peer,
            scope,
            until,
            seq,
        } in request.changes
        {
            // An offline timer already spent is neither a fresh interval nor
            // an unmute that could erase a newer choice on another device.
            if seq <= applied || (until > 0 && until <= time) {
                continue;
            }
            let current: Option<String> = tx
                .prepare_cached("SELECT scope FROM chat_mute_scopes WHERE peer=?")?
                .query_row([&peer], |r| r.get(0))
                .optional()?;
            if current != scope {
                continue;
            }
            let changed = if until == 0 {
                tx.execute("DELETE FROM chat_mutes WHERE peer=?", [&peer])?
            } else {
                // Ack a stale offline edit, but never create a preference
                // for an unknown, departed or unavailable conversation.
                tx.execute(
                    "INSERT INTO chat_mutes(peer,until)
                     SELECT ?1,?2 WHERE EXISTS(SELECT 1 FROM peers WHERE id=?1)
                     OR EXISTS(SELECT 1 FROM bot_contacts WHERE id=?1 AND assigned AND NOT blocked)
                     OR EXISTS(SELECT 1 FROM group_chats WHERE id=?1 AND state='joined')
                     ON CONFLICT(peer) DO UPDATE SET until=excluded.until
                     WHERE until<>excluded.until",
                    params![peer, until],
                )?
            };
            if changed != 0 {
                push::mute_changed(&tx, &peer, time)?;
            }
        }
        tx.execute(
            "INSERT INTO device_mute_acks(device,ack) VALUES(?,?)
             ON CONFLICT(device) DO UPDATE SET ack=excluded.ack",
            params![device, last],
        )?;
        tx.commit()?;
        Ok(())
    }
}
