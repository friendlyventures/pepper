//! A group avatar is current shared state. Any
//! joined member can publish it, including to someone who joined after the
//! original editor left. Each relay attests the snapshot for the current
//! roster, so we never have to trust a former member's old grant.
use super::*;
use crate::protocol::group_v2::AVATAR;

// Concurrent edits converge independently of delivery order. Removal wins
// on an equal clock, then the full digest breaks ties between two photos.
#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) struct Stamp {
    clock: i64,
    removed: bool,
    hash: Hash,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Snapshot {
    group: String,
    head: Hash,
    clock: i64,
    #[serde(deserialize_with = "Option::deserialize")]
    photo: Option<String>,
}

pub(super) fn stamp(db: &Connection, g: &str) -> Result<Stamp> {
    Ok(db
        .query_row(
            "SELECT clock,version=0,hash FROM group_avatars WHERE group_id=?",
            [g],
            |row| {
                Ok(Stamp {
                    clock: row.get(0)?,
                    removed: row.get(1)?,
                    hash: row.get(2)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

impl Store {
    pub(in crate::store) fn group_photo(&self, g: &str) -> Result<(Option<String>, i64)> {
        self.joined(g)?;
        Ok(self
            .db
            .query_row(
                "SELECT photo,version FROM group_avatars WHERE group_id=?",
                [g],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .unwrap_or_default())
    }

    pub(in crate::store) fn set_group_photo(&self, g: &str, photo: Option<String>) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.joined(g)?;
        self.write_group_photo(g, photo)?;
        tx.commit()?;
        Ok(())
    }

    // Both group creation and later edits already hold a transaction.
    pub(super) fn write_group_photo(&self, g: &str, photo: Option<String>) -> Result<()> {
        let current = stamp(&self.db, g)?;
        let next = current.clock.checked_add(1).ok_or(Denied::Invalid)?;
        self.merge_avatar(g, current, next, photo)
    }

    pub(super) fn avatar_for(
        &self,
        g: &str,
        head: Hash,
        remote: Stamp,
        png: bool,
    ) -> Result<Option<Signed<Snapshot>>> {
        let local = stamp(&self.db, g)?;
        if local.clock == 0 || remote >= local {
            return Ok(None);
        }
        let (photo, _) = self.group_photo(g)?;
        if !png && super::super::activity::is_png(&photo) {
            return Ok(None);
        }
        let snapshot = Snapshot {
            group: g.to_owned(),
            head,
            clock: local.clock,
            photo,
        };
        Ok(Some(Signed::new(&self.key, AVATAR, snapshot)?))
    }

    pub(super) fn accept_avatar(
        &self,
        g: &str,
        head: Hash,
        peer: EndpointId,
        signed: Signed<Snapshot>,
    ) -> Result<()> {
        signed.verify(peer, AVATAR)?;
        let s = signed.data;
        ensure!(s.group == g && s.head == head, Denied::Invalid);
        // The logical counter starts at one. Use wall time only as a
        // generous, advancing ceiling on untrusted jumps. An editor cannot
        // exhaust the counter and permanently lock out subsequent changes.
        ensure!((1..=now() + 86_400_000).contains(&s.clock), Denied::Invalid);
        self.merge_avatar(g, stamp(&self.db, g)?, s.clock, s.photo)
    }

    // Called inside the same transaction as the current membership check.
    fn merge_avatar(
        &self,
        g: &str,
        current: Stamp,
        clock: i64,
        photo: Option<String>,
    ) -> Result<()> {
        super::super::activity::validate_photo(&photo)?;
        let hash = digest(&serde_json::to_vec(&(clock, &photo))?);
        let incoming = Stamp {
            clock,
            removed: photo.is_none(),
            hash,
        };
        if incoming <= current {
            return Ok(());
        }
        // The device cache key is opaque and exactly representable in JS.
        let version = if incoming.removed {
            0
        } else {
            1 + (i64::from_be_bytes(hash[..8].try_into()?) & ((1 << 52) - 1))
        };
        self.db.execute(
            "INSERT OR REPLACE INTO group_avatars(group_id,clock,hash,version,photo) VALUES(?,?,?,?,?)",
            params![g, clock, hash, version, photo],
        )?;
        schedule(&self.db, g, self.account.id)
    }
}
