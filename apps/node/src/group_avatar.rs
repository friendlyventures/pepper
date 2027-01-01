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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
}

// Profiles arrive directly from the group creator, sometimes after the avatar.
// Never replace a newer snapshot with an older cached profile in the meantime.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    grant: Uuid,
    epoch: i64,
    version: i64,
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
        linked: Option<Uuid>,
    ) -> Result<Option<Signed<Snapshot>>> {
        let local = stamp(&self.db, g)?;
        if local.clock == 0 || remote > local || (remote == local && linked.is_none()) {
            return Ok(None);
        }
        let source = if linked.is_some() {
            self.avatar_source(g)?
        } else {
            None
        };
        if remote == local && source.as_ref().map(|s| s.grant) <= linked {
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
            source,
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
        let current = stamp(&self.db, g)?;
        let received = s
            .source
            .map(|source| -> Result<_> {
                ensure!(source.epoch > 0 && source.version > 0, Denied::Invalid);
                Ok((source, digest(&serde_json::to_vec(&(s.clock, &s.photo))?)))
            })
            .transpose()?;
        self.merge_avatar(g, current, s.clock, s.photo)?;
        if let Some((source, hash)) = received
            && stamp(&self.db, g)?.hash == hash
            && source.grant > self.avatar_grant(g)?
        {
            // A stale snapshot may arrive on a newer roster. Ignore obsolete
            // sources, and never allow a relay to attach an unrelated seat.
            let stored = self.db.execute(
                "INSERT OR REPLACE INTO group_avatar_sources(group_id,grant,epoch,version)
             SELECT group_id,grant,?3,?4 FROM group_bots WHERE group_id=?1 AND grant=?2 AND active
             AND (epoch=?3 OR version=0) AND status NOT IN ('paused','removed')",
                params![g, source.grant.to_string(), source.epoch, source.version],
            )?;
            if stored > 0 && current.hash == hash {
                schedule(&self.db, g, self.account.id)?;
            }
        }
        Ok(())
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

impl Store {
    fn avatar_source(&self, g: &str) -> Result<Option<Source>> {
        let row=self.db.prepare_cached("SELECT grant,epoch,version FROM group_avatar_sources WHERE group_id=? AND grant IS NOT NULL")?
            .query_row([g], |r| Ok((r.get::<_,String>(0)?,r.get(1)?,r.get(2)?))).optional()?;
        row.map(|(grant, epoch, version)| {
            Ok(Source {
                grant: grant.parse()?,
                epoch,
                version,
            })
        })
        .transpose()
    }
    pub(super) fn avatar_grant(&self, g: &str) -> Result<Uuid> {
        Ok(self.avatar_source(g)?.map(|s| s.grant).unwrap_or_default())
    }

    pub(in crate::store) fn group_photo_revision(&self, g: &str) -> Result<String> {
        let current = stamp(&self.db, g)?;
        Ok(
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest(&serde_json::to_vec(
                &(current.hash, self.avatar_grant(g)?),
            )?)),
        )
    }

    pub(in crate::store) fn group_photo_source(&self, g: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT b.id FROM group_avatar_sources s JOIN group_bots b USING(group_id,grant)
             WHERE s.group_id=? AND b.active",
            )?
            .query_row([g], |r| r.get(0))
            .optional()?)
    }

    pub(in crate::store) fn use_bot_photo(
        &self,
        g: &str,
        id: EndpointId,
        roster: &str,
        revision: &str,
    ) -> Result<()> {
        let tx = self.db.unchecked_transaction()?;
        self.joined(g)?;
        ensure!(
            roster == self.bot_addition_revision(g)?,
            Denied::GroupBotStale
        );
        let (grant, photo): (String, Option<String>) = tx
            .query_row(
                "SELECT grant,photo FROM group_bots WHERE group_id=? AND id=? AND active
             AND status IN ('new','offline','connected')",
                params![g, id.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(Denied::GroupBotStale)?;
        // The photo is already visible to every joined member. This action
        // confers no bot access; a peer only uses its current signed roster.
        if self.account.id == key_creator(g)? {
            let hub = self.bots.as_ref().ok_or(Denied::BotUnavailable)?;
            let _allowed = hub.seat_grant(id, self.account.id, g)?;
        }
        // Retrying a successful selection never increments the avatar clock.
        // A subsequent clear, even of an already-empty photo, changes the
        // revision and must prevent a delayed retry from restoring the link.
        if self.group_photo_source(g)?.as_deref() == Some(&id.to_string()) {
            return Ok(());
        }
        ensure!(
            photo.is_some() && revision == self.group_photo_revision(g)?,
            Denied::GroupBotStale
        );
        self.write_followed_photo(g, Some(grant), photo)?;
        tx.commit()?;
        Ok(())
    }

    fn write_followed_photo(
        &self,
        g: &str,
        grant: Option<String>,
        photo: Option<String>,
    ) -> Result<()> {
        self.write_group_photo(g, photo)?;
        if let Some(grant) = grant {
            self.db.execute(
                "INSERT INTO group_avatar_sources(group_id,grant,epoch,version)
                 SELECT group_id,grant,epoch,version FROM group_bots WHERE group_id=? AND grant=? AND active",
                params![g, grant],
            )?;
        }
        Ok(())
    }

    // Called within the roster/profile transaction, including the first sync
    // after an upgrade. A temporarily missing portrait is still a live source.
    pub(super) fn refresh_bot_avatars(&self, only: Option<&str>) -> Result<()> {
        let changes = self
            .db
            .prepare_cached(
                "SELECT s.group_id,s.grant,b.photo FROM group_avatar_sources s
             JOIN group_avatars a USING(group_id)
             LEFT JOIN group_bots b USING(group_id,grant)
             WHERE (?1 IS NULL OR s.group_id=?1) AND
              (s.grant IS NULL OR (b.version>=s.version AND b.epoch=s.epoch AND a.photo IS NOT b.photo))",
            )?
            .query_map([only], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (g, grant, photo) in changes {
            self.write_followed_photo(&g, grant, photo)?;
        }
        Ok(())
    }
}
