//! A private, short-lived system message for the node administrator's devices.
//! The PIN and its browser binding live only in this process. The CLI can
//! still reset access from another process while a browser is signing in.
use super::{
    Hub, State, digest, now,
    roles::{Role, role},
    secrets,
};
use anyhow::{Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;
use uuid::Uuid;

pub(crate) const LIFETIME: u64 = 300;
pub(crate) const COOLDOWN: u64 = 60;
const MAX_REQUESTS: usize = 6;
const HOUR: Duration = Duration::from_secs(3600);

#[derive(Debug, thiserror::Error)]
#[error("try later")]
pub(crate) struct RetryAfter(pub u64);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AdminSignIn {
    pub id: Uuid,
    code: String,
    origin: String,
    issued_at: i64,
    expires_at: i64,
}

struct Pending {
    message: AdminSignIn,
    browser: [u8; 32],
    console: Option<[u8; 32]>,
    deadline: Instant,
    attempts: u8,
}

impl Pending {
    fn matches(&self, browser: &str, origin: &str) -> bool {
        self.message.origin == origin && self.browser.ct_eq(&digest(browser.as_bytes())).into()
    }
}

#[derive(Default)]
pub(super) struct SignIns {
    pending: Option<Pending>,
    issued: Vec<Instant>,
    lockout: Option<Instant>,
}

fn console(db: &Connection) -> Result<Option<[u8; 32]>> {
    Ok(db
        .query_row(
            "SELECT proof FROM admin_access WHERE kind='generation'",
            [],
            |row| row.get(0),
        )
        .optional()?)
}

fn pin() -> Result<String> {
    // Rejection sampling avoids modulo bias and preserves leading zeroes.
    let mut digits = String::with_capacity(8);
    while digits.len() < 8 {
        let mut bytes = [0; 8];
        getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("random source unavailable"))?;
        for b in bytes {
            if b < 250 && digits.len() < 8 {
                digits.push(char::from(b'0' + b % 10));
            }
        }
    }
    Ok(digits)
}

impl SignIns {
    fn refresh(&mut self, db: &Connection) -> Result<()> {
        if let Some(p) = &self.pending
            && (Instant::now() >= p.deadline
                || now() >= p.message.expires_at
                || console(db)? != p.console)
        {
            self.pending = None;
        }
        Ok(())
    }

    fn allowed(&mut self, browser: &str, origin: &str) -> Result<()> {
        let time = Instant::now();
        self.issued.retain(|t| time.duration_since(*t) < HOUR);
        let mut next = self.lockout.unwrap_or(time);
        if let Some(last) = self.issued.last() {
            next = next.max(*last + Duration::from_secs(COOLDOWN));
        }
        if self.issued.len() >= MAX_REQUESTS {
            next = next.max(self.issued[0] + HOUR);
        }
        if let Some(p) = &self.pending
            && !p.matches(browser, origin)
        {
            next = next.max(p.deadline);
        }
        if next > time {
            return Err(RetryAfter((next - time).as_millis().div_ceil(1000) as u64).into());
        }
        Ok(())
    }

    fn verify(&mut self, browser: &str, origin: &str, code: &str) -> Result<()> {
        let Some(p) = &mut self.pending else {
            anyhow::bail!("missing code")
        };
        ensure!(p.matches(browser, origin), "invalid browser");
        if !bool::from(code.as_bytes().ct_eq(p.message.code.as_bytes())) {
            p.attempts -= 1;
            if p.attempts == 0 {
                self.pending = None;
                self.lockout = Some(Instant::now() + Duration::from_secs(COOLDOWN));
                return Err(RetryAfter(COOLDOWN).into());
            }
            anyhow::bail!("invalid code");
        }
        Ok(())
    }
}

impl Hub {
    // Bound lookup work independently of per-account PIN throttling.
    // Unknown, member and admin names consume the same allowance.
    pub(crate) fn admit_name_request(&self) -> Result<()> {
        let mut state = self.state()?;
        let time = Instant::now();
        state
            .name_requests
            .retain(|t| time.duration_since(*t) < Duration::from_secs(60));
        if state.name_requests.len() >= 32 {
            return Err(
                RetryAfter(60 - time.duration_since(state.name_requests[0]).as_secs()).into(),
            );
        }
        state.name_requests.push(time);
        Ok(())
    }

    pub(crate) fn request_code(
        &self,
        actor: EndpointId,
        origin: &str,
        browser: &str,
    ) -> Result<(String, Uuid)> {
        let mut state = self.state()?;
        ensure!(!state.retired, "retired owner");
        let State { db, sign_ins, .. } = &mut *state;
        ensure!(role(db, self.owner(), actor)? != Role::Member, "no access");
        let sign_ins = sign_ins.entry(actor).or_default();
        sign_ins.refresh(db)?;
        sign_ins.allowed(browser, origin)?;
        let key = secrets::secret()?;
        let id = Uuid::new_v4();
        let issued_at = now();
        let time = Instant::now();
        sign_ins.pending = Some(Pending {
            message: AdminSignIn {
                id,
                code: pin()?,
                origin: origin.to_owned(),
                issued_at,
                expires_at: issued_at + LIFETIME as i64 * 1000,
            },
            browser: digest(key.as_bytes()),
            console: console(db)?,
            deadline: time + Duration::from_secs(LIFETIME),
            attempts: 5,
        });
        sign_ins.issued.push(time);
        Ok((key, id))
    }

    pub(crate) fn pending_code(&self, actor: EndpointId) -> Result<Option<AdminSignIn>> {
        let mut state = self.state()?;
        if state.retired {
            return Ok(None);
        }
        let State { db, sign_ins, .. } = &mut *state;
        ensure!(role(db, self.owner(), actor)? != Role::Member, "no access");
        let sign_ins = sign_ins.entry(actor).or_default();
        sign_ins.refresh(db)?;
        Ok(sign_ins.pending.as_ref().map(|p| p.message.clone()))
    }

    pub(crate) fn expire_code(&self, actor: EndpointId, id: Uuid) -> Result<bool> {
        let mut state = self.state()?;
        let Some(entry) = state.sign_ins.get_mut(&actor) else {
            return Ok(false);
        };
        let pending = &mut entry.pending;
        if pending.as_ref().is_some_and(|p| p.message.id == id) {
            *pending = None;
            return Ok(true);
        }
        Ok(false)
    }

    pub(crate) fn login(
        &self,
        code: &str,
        origin: &str,
        browser: &str,
    ) -> Result<(String, EndpointId)> {
        let session = secrets::secret()?;
        let mut state = self.state()?;
        ensure!(!state.retired, "retired owner");
        let State { db, sign_ins, .. } = &mut *state;
        // Serialize console recovery with checking the PIN and minting a session.
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let actor = if code.len() == 8 && code.bytes().all(|b| b.is_ascii_digit()) {
            let (&actor, entry) = sign_ins
                .iter_mut()
                .find(|(_, s)| {
                    s.pending
                        .as_ref()
                        .is_some_and(|p| p.matches(browser, origin))
                })
                .ok_or_else(|| anyhow::anyhow!("missing code"))?;
            ensure!(role(&tx, self.owner(), actor)? != Role::Member, "no access");
            entry.refresh(&tx)?;
            if let Err(err) = entry.verify(browser, origin, code) {
                if err.is::<RetryAfter>() {
                    return Err(err.context(actor));
                }
                return Err(err);
            }
            actor
        } else {
            ensure!(
                tx.execute(
                    "DELETE FROM admin_access WHERE kind='code' AND proof=? AND expires>?",
                    params![digest(code.as_bytes()), now()]
                )? == 1,
                "invalid code"
            );
            self.owner()
        };
        tx.execute("DELETE FROM web_sessions WHERE expires<=?", [now()])?;
        tx.execute(
            "INSERT INTO web_sessions(proof,person,expires,origin) VALUES (?,?,?,?)",
            params![
                digest(session.as_bytes()),
                actor.to_string(),
                now() + 28_800_000,
                origin
            ],
        )?;
        tx.commit()?;
        if let Some(entry) = sign_ins.get_mut(&actor) {
            entry.pending = None;
        }
        Ok((session, actor))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{bots, store::Store};

    #[test]
    fn challenges_are_origin_bound_limited_and_expire_on_the_node() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let owner = iroh::SecretKey::generate().public();
        let hub = Hub::open(dir.path(), owner, "Owner", vec![])?;
        let origin = "https://node.example";
        let (browser, _) = hub.request_code(hub.owner(), origin, "")?;
        let code = hub.pending_code(hub.owner())?.unwrap().code;
        let wrong = if code == "00000000" {
            "11111111"
        } else {
            "00000000"
        };
        for _ in 0..5 {
            assert!(
                hub.login(&code, "https://another.example", &browser)
                    .is_err()
            );
            assert!(hub.login(&code, origin, "other").is_err());
        }
        for attempt in 1..=5 {
            let err = hub.login(wrong, origin, &browser).err().unwrap();
            assert_eq!(err.is::<RetryAfter>(), attempt == 5);
        }
        assert!(hub.login(&code, origin, &browser).is_err());
        assert!(hub.pending_code(hub.owner())?.is_none());
        assert!(hub.request_code(hub.owner(), origin, &browser).is_err());
        hub.state()?.sign_ins.get_mut(&owner).unwrap().lockout = None;
        for _ in 1..MAX_REQUESTS {
            *hub.state()?
                .sign_ins
                .get_mut(&owner)
                .unwrap()
                .issued
                .last_mut()
                .unwrap() -= Duration::from_secs(COOLDOWN);
            let (key, _) = hub.request_code(hub.owner(), origin, "")?;
            let code = hub.pending_code(hub.owner())?.unwrap().code;
            hub.state()?
                .sign_ins
                .get_mut(&owner)
                .unwrap()
                .pending
                .as_mut()
                .unwrap()
                .deadline = Instant::now();
            assert!(hub.login(&code, origin, &key).is_err());
            assert!(hub.pending_code(hub.owner())?.is_none());
        }
        *hub.state()?
            .sign_ins
            .get_mut(&owner)
            .unwrap()
            .issued
            .last_mut()
            .unwrap() -= Duration::from_secs(COOLDOWN);
        assert!(hub.request_code(hub.owner(), origin, "").is_err());
        Ok(())
    }

    #[test]
    fn admin_recovery_from_an_older_node_revokes_web_sessions() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let owner = iroh::SecretKey::generate().public();
        let open = || Hub::open(dir.path(), owner, "Owner", vec![]);
        let origin = "https://node.example";
        let hub = open()?;
        let (browser, _) = hub.request_code(owner, origin, "")?;
        let code = hub.pending_code(owner)?.unwrap().code;
        let (session, _) = hub.login(&code, origin, &browser)?;
        hub.authorize_admin(&session, origin, false)?;
        drop(hub);

        // A rollback can run the previous console command, which knows only
        // admin_access. Recovery must still hold on the next upgrade.
        let db = Connection::open(dir.path().join("bots.sqlite"))?;
        db.execute_batch(
            "BEGIN; DELETE FROM admin_access;
             INSERT INTO admin_access VALUES ('code', randomblob(32), 0, NULL);
             COMMIT;",
        )?;
        assert!(open()?.authorize_admin(&session, origin, false).is_err());
        Ok(())
    }

    #[test]
    fn console_recovery_and_restart_invalidate_app_codes() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("node");
        let store = Store::open(&dir, Some("Owner"))?;
        Connection::open(dir.join("node.sqlite"))?
            .execute("INSERT INTO passkey VALUES(1,x'01')", [])?;
        let open = || Hub::open(&dir, store.account.id, "Owner", vec![]);
        let origin = "https://node.example";
        let hub = open()?;
        let (browser, _) = hub.request_code(hub.owner(), origin, "")?;
        let code = hub.pending_code(hub.owner())?.unwrap().code;
        let recovery = bots::issue_code(&dir)?;
        assert!(hub.login(&code, origin, &browser).is_err());
        assert!(hub.pending_code(hub.owner())?.is_none());
        drop(hub);
        let hub = open()?;
        let (browser, _) = hub.request_code(hub.owner(), origin, "")?;
        let code = hub.pending_code(hub.owner())?.unwrap().code;
        drop(hub);
        let restarted = open()?;
        assert!(restarted.login(&code, origin, &browser).is_err());
        restarted.request_code(restarted.owner(), origin, "")?;
        restarted.login(&recovery, origin, "")?;
        assert!(restarted.pending_code(restarted.owner())?.is_none());
        Ok(())
    }
}
