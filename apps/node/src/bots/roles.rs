//! Local authority never confers access to a different human archive.
//! The root key owns the registry. Only delegated grants live in node_admins.
use super::{Hub, digest, now};
use crate::store::{Denied, Store};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Role {
    Owner,
    Admin,
    Member,
}

impl Role {
    pub(crate) fn can_update(self, action: &str) -> bool {
        match self {
            Self::Owner => true,
            Self::Admin => matches!(action, "status" | "check" | "install"),
            Self::Member => false,
        }
    }
}

pub(super) fn role(db: &Connection, owner: EndpointId, actor: EndpointId) -> Result<Role> {
    if actor == owner {
        return Ok(Role::Owner);
    }
    let granted: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM node_admins WHERE person=?)",
        [actor.to_string()],
        |r| r.get(0),
    )?;
    Ok(if granted { Role::Admin } else { Role::Member })
}

// The local people command may inspect a node created before delegated
// access was available. Never initialize or migrate a registry on a read.
pub(crate) fn delegated_accounts(data: &std::path::Path) -> Result<Vec<String>> {
    let path = data.join("bots.sqlite");
    if !path.try_exists()? {
        return Ok(vec![]);
    }
    let db = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    if !db.table_exists(None, "node_admins")? {
        return Ok(vec![]);
    }
    Ok(db
        .prepare("SELECT person FROM node_admins")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

pub(super) fn revoke(db: &Connection, id: EndpointId) -> Result<bool> {
    db.execute("DELETE FROM web_sessions WHERE person=?", [id.to_string()])?;
    Ok(db.execute("DELETE FROM node_admins WHERE person=?", [id.to_string()])? > 0)
}

fn log(db: &Connection, actor: EndpointId, target: Option<EndpointId>, action: &str) -> Result<()> {
    db.execute(
        "INSERT INTO node_access_log(actor,target,at,action) VALUES (?,?,?,?)",
        params![
            actor.to_string(),
            target.map(|p| p.to_string()),
            now(),
            action
        ],
    )?;
    Ok(())
}

#[derive(Clone)]
pub(crate) struct Session {
    proof: [u8; 32],
    pub actor: EndpointId,
    pub remaining: i64,
}

impl Session {
    fn verify(&self, db: &Connection) -> Result<()> {
        let valid: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM web_sessions WHERE proof=? AND person=? AND expires>?)",
            params![self.proof, self.actor.to_string(), now()],
            |r| r.get(0),
        )?;
        ensure!(valid, Denied::NodeOwner);
        Ok(())
    }
}

impl Store {
    pub(crate) fn node_role(&self) -> Result<Role> {
        let Some(hub) = &self.bots else {
            return Ok(Role::Member);
        };
        if self.is_deleted()? || !self.has_passkey()? {
            return Ok(Role::Member);
        }
        hub.role(self.account.id)
    }
}

impl Hub {
    pub(crate) fn role(&self, id: EndpointId) -> Result<Role> {
        let state = self.state()?;
        if state.retired {
            return Ok(Role::Member);
        }
        role(&state.db, self.owner(), id)
    }

    pub(crate) fn authorize_admin(&self, key: &str, origin: &str, logout: bool) -> Result<Session> {
        let state = self.state()?;
        ensure!(!state.retired, "retired owner");
        let proof = digest(key.as_bytes());
        let (person, expires): (String, i64) = state.db.query_row(
            "SELECT person,expires FROM web_sessions WHERE proof=? AND origin=? AND expires>?",
            params![proof, origin, now()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let actor = person.parse()?;
        ensure!(
            role(&state.db, self.owner(), actor)? != Role::Member,
            "no access"
        );
        if logout {
            state
                .db
                .execute("DELETE FROM web_sessions WHERE proof=?", [proof])?;
        }
        Ok(Session {
            actor,
            proof,
            remaining: (expires - now()).max(0) / 1000,
        })
    }

    // Called with the target archive locked and verified live. No caller
    // can turn an arbitrary remote contact ID into a local grant.
    pub(crate) fn set_admin(&self, session: &Session, target: &Store, grant: bool) -> Result<()> {
        let id = target.account.id;
        ensure!(
            session.actor == self.owner()
                && id != self.owner()
                && !target.is_deleted()?
                && target.has_passkey()?
                && target
                    .bots
                    .as_ref()
                    .is_some_and(|b| std::sync::Arc::ptr_eq(&b.0, &self.0)),
            Denied::NodeOwner
        );
        let mut state = self.state()?;
        ensure!(!state.retired, Denied::NodeOwner);
        let tx = state
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        session.verify(&tx)?;
        let changed = if grant {
            tx.execute(
                "INSERT OR IGNORE INTO node_admins VALUES(?)",
                [id.to_string()],
            )? > 0
        } else {
            revoke(&tx, id)?
        };
        if changed {
            log(
                &tx,
                session.actor,
                Some(id),
                if grant { "grant" } else { "revoke" },
            )?;
        }
        tx.commit()?;
        if !grant {
            state.sign_ins.remove(&id);
        }
        drop(state);
        if changed {
            target.notify_devices();
        }
        Ok(())
    }

    pub(crate) fn access_log(&self, session: &Session) -> Result<Value> {
        let state = self.state()?;
        ensure!(
            !state.retired && session.actor == self.owner(),
            Denied::NodeOwner
        );
        session.verify(&state.db)?;
        let mut query = state.db.prepare(
            "SELECT actor,target,at,action FROM node_access_log ORDER BY seq DESC LIMIT 200",
        )?;
        let entries = query
            .query_map([], |r| {
                Ok(json!({
                    "actorId":r.get::<_,String>(0)?,
                    "targetId":r.get::<_,Option<String>>(1)?,
                    "at":r.get::<_,i64>(2)?,
                    "action":r.get::<_,String>(3)?
                }))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"entries":entries}))
    }

    pub(crate) fn authorize_update(
        &self,
        actor: EndpointId,
        session: Option<&Session>,
        action: &str,
    ) -> Result<()> {
        let mut state = self.state()?;
        ensure!(!state.retired, Denied::NodeOwner);
        let tx = state
            .db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if let Some(session) = session {
            ensure!(actor == session.actor, Denied::NodeOwner);
            session.verify(&tx)?;
        }
        ensure!(
            role(&tx, self.owner(), actor)?.can_update(action),
            Denied::NodeOwner
        );
        if action != "status" {
            log(&tx, actor, None, action)?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admin_upgrade_drops_actorless_sessions_and_retains_explicit_grants() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let owner = iroh::SecretKey::generate().public();
        let person = iroh::SecretKey::generate().public();
        let open = || Hub::open(dir.path(), owner, "Owner", vec![]);
        let hub = open()?;
        let origin = "https://node.example";
        let db = &hub.state()?.db;
        db.execute(
            "INSERT INTO admin_access VALUES ('session',?,?,?)",
            params![digest(b"legacy"), now() + 60000, origin],
        )?;
        db.execute("INSERT INTO node_admins VALUES (?)", [person.to_string()])?;
        let updated = open()?;
        assert!(updated.authorize_admin("legacy", origin, false).is_err());
        assert!(updated.role(person)? == Role::Admin);
        assert_eq!(delegated_accounts(dir.path())?, vec![person.to_string()]);
        for _ in 0..32 {
            updated.admit_name_request()?;
        }
        assert!(updated.admit_name_request().is_err());
        updated.retire(owner)?;
        assert!(open()?.role(person)? == Role::Member);
        assert!(delegated_accounts(dir.path())?.is_empty());
        Ok(())
    }
}
