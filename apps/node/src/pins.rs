use super::*;

// Account-local state. A NULL position remembers an unpin so an older
// installation importing its local list can't bring the chat back.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS chat_pins(
    peer TEXT PRIMARY KEY, position INTEGER UNIQUE
) STRICT;
CREATE TABLE IF NOT EXISTS device_pin_acks(
    device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
    ack INTEGER NOT NULL
) STRICT;";

#[derive(Serialize)]
pub struct Layout {
    pub rows: bool,
    pub ack: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LayoutUpdate {
    rows: bool,
    seq: i64,
}

#[derive(Serialize)]
pub struct Snapshot {
    pub peers: Vec<String>,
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
    pinned: bool,
    seq: i64,
    #[serde(default)]
    legacy: bool,
    #[serde(rename = "move")]
    movement: Option<PinMove>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PinMove {
    before: Option<String>,
}

// Replay a relative move against the current pins, never a replacement list
// from a possibly stale device. A removed pin or anchor cancels this move.
fn move_pin(db: &Connection, peer: &str, before: Option<&str>) -> Result<()> {
    let pins = db
        .prepare_cached(
            "SELECT peer, position FROM chat_pins WHERE position IS NOT NULL ORDER BY position",
        )?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let Some(from) = pins.iter().position(|(id, _)| id == peer) else {
        return Ok(());
    };
    let to = if let Some(anchor) = before {
        let Some(index) = pins.iter().position(|(id, _)| id == anchor) else {
            return Ok(());
        };
        index - usize::from(index > from)
    } else {
        pins.len() - 1
    };
    if from == to {
        return Ok(());
    }
    // Shift neighbours into the vacated slot inside the transaction. Reuse
    // the existing unique positions, including gaps left by unpins.
    db.execute("UPDATE chat_pins SET position=NULL WHERE peer=?", [peer])?;
    let mut update = db.prepare_cached("UPDATE chat_pins SET position=? WHERE peer=?")?;
    if from < to {
        for i in from..to {
            update.execute(params![pins[i].1, pins[i + 1].0])?;
        }
    } else {
        for i in (to..from).rev() {
            update.execute(params![pins[i + 1].1, pins[i].0])?;
        }
    }
    update.execute(params![pins[to].1, peer])?;
    Ok(())
}

fn ack(db: &Connection, device: &str) -> Result<i64> {
    Ok(db
        .query_row(
            "SELECT ack FROM device_pin_acks WHERE device=?",
            [device],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or_default())
}

#[test]
fn pin_layout_upgrade_preserves_pins_and_starts_with_circles() -> Result<()> {
    let root = tempfile::tempdir()?;
    let path = root.path().join("owner");
    let owner = Store::open(&path, Some("Owner"))?;
    let phone = owner.test_device()?;
    let saved = owner.account.id.to_string();
    owner
        .db
        .execute("INSERT INTO chat_pins VALUES(?,1)", [&saved])?;
    owner.db.execute_batch(
        "ALTER TABLE account DROP COLUMN pins_as_rows;
         ALTER TABLE devices DROP COLUMN pin_layout_ack;",
    )?;
    drop(owner);
    let owner = Store::open(&path, None)?;
    let page = owner.sync_device(&phone, 0)?;
    assert_eq!(page.pins.unwrap().peers, [saved]);
    let layout = page.pin_layout.unwrap();
    assert!(!layout.rows);
    assert_eq!(layout.ack, 0);
    Ok(())
}

impl Store {
    pub(crate) fn update_pin_layout(&mut self, token: &str, update: LayoutUpdate) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let hash = digest(token.as_bytes());
        ensure!(Self::authorized_digest(&tx, &hash)?, Denied::Auth);
        ensure!((1..(1i64 << 53)).contains(&update.seq), Denied::Invalid);
        // A sequence belongs to one device and only this setting. Retrying
        // an offline preference cannot consume or reorder pending pin moves.
        if tx.execute(
            "UPDATE devices SET pin_layout_ack=?1 WHERE digest=?2 AND pin_layout_ack<?1",
            params![update.seq, hash],
        )? != 0
        {
            tx.execute(
                "UPDATE account SET pins_as_rows=? WHERE singleton=1",
                [update.rows],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn pin_snapshot(&self, device: &str) -> Result<Snapshot> {
        let peers = self
            .db
            .prepare_cached(
                "SELECT peer FROM chat_pins WHERE position IS NOT NULL ORDER BY position",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Snapshot {
            peers,
            ack: ack(&self.db, device)?,
        })
    }

    pub(crate) fn update_pins(&mut self, token: &str, request: Request) -> Result<()> {
        let me = self.account.id.to_string();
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
                    && (!change.legacy || change.pinned)
                    && (change.movement.is_none() || (change.pinned && !change.legacy)),
                Denied::Invalid
            );
            last = change.seq;
        }
        for change in request.changes {
            if change.seq <= applied {
                continue;
            }
            if let Some(movement) = change.movement {
                move_pin(&tx, &change.peer, movement.before.as_deref())?;
                continue;
            }
            // Acknowledge stale offline operations without creating rows for
            // arbitrary IDs or blocking subsequent edits on the same device.
            if change.peer != me
                && !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM peers WHERE id=?1)
                     OR EXISTS(SELECT 1 FROM bot_contacts WHERE id=?1 AND assigned)
                     OR EXISTS(SELECT 1 FROM group_chats WHERE id=?1 AND state='joined')",
                    [&change.peer],
                    |r| r.get::<_, bool>(0),
                )?
            {
                continue;
            }
            tx.execute(
                "INSERT INTO chat_pins(peer,position)
                 VALUES(?1,CASE WHEN ?2 THEN (SELECT coalesce(max(position),0)+1 FROM chat_pins) END)
                 ON CONFLICT(peer) DO UPDATE SET position=excluded.position
                 WHERE NOT ?3 AND (chat_pins.position IS NULL) != (excluded.position IS NULL)",
                params![change.peer, change.pinned, change.legacy],
            )?;
        }
        if last > applied {
            tx.execute(
                "INSERT INTO device_pin_acks(device,ack) VALUES(?,?)
                 ON CONFLICT(device) DO UPDATE SET ack=excluded.ack",
                params![device, last],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}
