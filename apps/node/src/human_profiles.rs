//! Profile data is outside chat history. Only the authenticated owner can
//! send it. Group authorization is checked against the live roster, never a
//! cached portrait. Keep the wire shape explicit as private fields are added.
use super::*;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Bio {
    pub(super) version: i64,
    text: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Versions {
    name: i64,
    photo: i64,
    bio: i64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::store) struct MemberProfile {
    name: String,
    version: i64,
    portrait: Option<Portrait>,
    bio: Option<Bio>,
}

pub(in crate::store) fn schedule(db: &Connection) -> Result<()> {
    // Group jobs persist even while idle, including across restarts.
    db.execute(
        "UPDATE group_work SET due=0,failures=0,generation=generation+1 WHERE signal IS NULL",
        [],
    )?;
    Ok(())
}

// Only group transfers create member_names entries. Remove their cached
// fields together after the last shared membership, unless also a contact.
pub(in crate::store) fn prune(db: &Connection) -> Result<()> {
    db.execute_batch("
        DELETE FROM portraits WHERE id IN
          (SELECT id FROM member_names EXCEPT SELECT peer FROM group_routes EXCEPT SELECT id FROM peers);
        DELETE FROM bios WHERE id IN
          (SELECT id FROM member_names EXCEPT SELECT peer FROM group_routes EXCEPT SELECT id FROM peers);
        DELETE FROM member_names WHERE id NOT IN (SELECT peer FROM group_routes);
    ")?;
    Ok(())
}

fn check_bio(text: &str) -> Result<()> {
    ensure!(
        text.trim() == text
            && text.chars().count() <= 160
            && !text.chars().any(|c| (c.is_control() && c != '\n')
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')),
        Denied::Invalid
    );
    Ok(())
}

impl Bio {
    pub(super) fn apply(self, db: &Connection, peer: EndpointId) -> Result<()> {
        check_bio(&self.text)?;
        ensure!(
            self.version > 0 && self.version < (1i64 << 53),
            Denied::Invalid
        );
        db.execute("INSERT INTO bios VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
                      SET version=excluded.version,bio=excluded.bio WHERE excluded.version>bios.version",
                   params![peer.to_string(),self.version,self.text])?;
        Ok(())
    }
}

impl Portrait {
    pub(super) fn apply(self, db: &Connection, peer: EndpointId) -> Result<()> {
        ensure!(
            self.version > 0 && self.version < (1i64 << 53),
            Denied::Invalid
        );
        validate_photo(&self.photo)?;
        db.execute("INSERT INTO portraits VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
                   SET version=excluded.version,photo=excluded.photo WHERE excluded.version>portraits.version",
                   params![peer.to_string(),self.version,self.photo])?;
        Ok(())
    }
}

impl MemberProfile {
    // Called only inside the membership-checked transaction and for the
    // transport peer itself. Neither a forwarded identity nor a bot grant fits.
    pub(in crate::store) fn apply(self, db: &Connection, peer: EndpointId) -> Result<()> {
        ensure!(
            self.version >= 0 && super::super::valid_name(&self.name),
            Denied::Invalid
        );
        db.execute("INSERT INTO member_names VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
                       SET version=excluded.version,name=excluded.name WHERE excluded.version>member_names.version",
                    params![peer.to_string(),self.version,self.name])?;
        if let Some(p) = self.portrait {
            p.apply(db, peer)?;
        }
        if let Some(b) = self.bio {
            b.apply(db, peer)?;
        }
        Ok(())
    }
}

impl Store {
    pub(super) fn shares_group(&self, id: EndpointId) -> Result<bool> {
        Ok(self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM group_routes WHERE peer=?1)
                      AND NOT EXISTS(SELECT 1 FROM retired_peers WHERE id=?1)",
            [id.to_string()],
            |r| r.get(0),
        )?)
    }

    pub(in crate::store) fn bios(&self) -> Result<HashMap<String, String>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT id,bio FROM bios WHERE bio<>'' AND
            (id=? OR id IN (SELECT id FROM peers) OR id IN
            (SELECT peer FROM group_routes EXCEPT SELECT id FROM retired_peers))",
        )?;
        Ok(stmt
            .query_map([self.account.id.to_string()], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(super) fn set_bio(&mut self, text: &str) -> Result<()> {
        check_bio(text)?;
        let tx = self.db.transaction()?;
        if tx.execute(
            "INSERT INTO bios VALUES(?,1,?) ON CONFLICT(id) DO UPDATE
                       SET bio=excluded.bio,version=version+1 WHERE bio<>excluded.bio",
            params![self.account.id.to_string(), text],
        )? != 0
        {
            schedule(&tx)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn waiting_bios(&self) -> Result<HashSet<EndpointId>> {
        let mut q = self.db.prepare_cached(
            "SELECT p.id FROM bios mine JOIN peers p ON mine.id=?
          LEFT JOIN shared_bios s ON s.peer=p.id WHERE mine.version>coalesce(s.version,0)",
        )?;
        q.query_map([self.account.id.to_string()], |r| r.get::<_, String>(0))?
            .map(|v| Ok(v?.parse()?))
            .collect()
    }

    pub(crate) fn next_bio(&self, peer: EndpointId) -> Result<Option<Update>> {
        ensure!(self.trusted(peer)?, Denied::Unknown);
        Ok(self
            .db
            .query_row(
                "SELECT version,bio FROM bios WHERE id=?
            AND version>coalesce((SELECT version FROM shared_bios WHERE peer=?),0)",
                params![self.account.id.to_string(), peer.to_string()],
                |r| {
                    Ok(Update {
                        bio: Some(Bio {
                            version: r.get(0)?,
                            text: r.get(1)?,
                        }),
                        ..Update::default()
                    })
                },
            )
            .optional()?)
    }

    pub(in crate::store) fn member_versions(&self, peer: EndpointId) -> Result<Versions> {
        Ok(self
            .db
            .prepare_cached(
                "SELECT
            coalesce((SELECT version FROM member_names WHERE id=?1),-1),
            coalesce((SELECT version FROM portraits WHERE id=?1),0),
            coalesce((SELECT version FROM bios WHERE id=?1),0)",
            )?
            .query_row([peer.to_string()], |r| {
                Ok(Versions {
                    name: r.get(0)?,
                    photo: r.get(1)?,
                    bio: r.get(2)?,
                })
            })?)
    }

    pub(in crate::store) fn member_profile(
        &self,
        known: Versions,
    ) -> Result<Option<MemberProfile>> {
        let me = self.account.id;
        let version = self
            .db
            .prepare_cached("SELECT coalesce((SELECT version FROM name_versions WHERE id=?),0)")?
            .query_row([me.to_string()], |r| r.get::<_, i64>(0))?;
        let portrait = self
            .db
            .prepare_cached("SELECT version,photo FROM portraits WHERE id=? AND version>?")?
            .query_row(params![me.to_string(), known.photo], |r| {
                Ok(Portrait {
                    version: r.get(0)?,
                    photo: r.get(1)?,
                })
            })
            .optional()?;
        let bio = self
            .db
            .prepare_cached("SELECT version,bio FROM bios WHERE id=? AND version>?")?
            .query_row(params![me.to_string(), known.bio], |r| {
                Ok(Bio {
                    version: r.get(0)?,
                    text: r.get(1)?,
                })
            })
            .optional()?;
        if version <= known.name && portrait.is_none() && bio.is_none() {
            return Ok(None);
        }
        Ok(Some(MemberProfile {
            name: self.account.name.clone(),
            version,
            portrait,
            bio,
        }))
    }
}
