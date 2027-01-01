//! The private owner registry has no messages. Each human archive owns its own
//! grants, blocks and event queue. Never call into a Store while holding State.
mod access;
pub(crate) use access::{Access, InitialBot};
mod admin;
pub(crate) mod profiles;
pub(crate) mod protocol;
pub(crate) mod roles;
mod secrets;
pub(crate) use secrets::secret as challenge_key;
pub(crate) mod sign_in;
pub(crate) use admin::issue_code;

use crate::store::{Shared, WeakShared, digest};
use anyhow::{Context, Result, ensure};
use iroh::EndpointId;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, DirBuilder, OpenOptions},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;
use uuid::Uuid;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct BotProfile {
    pub id: EndpointId,
    pub name: String,
    pub description: String,
    pub operator: String,
    pub status: String,
    pub photo: Option<String>,
    pub version: i64,
    pub generation: i64,
}

#[derive(Clone)]
pub(crate) struct Hub(Arc<Inner>);

struct Inner {
    remotes: profiles::Remotes,
    owner: EndpointId,
    relays: Vec<String>,
    keys: PathBuf,
    state: Mutex<State>,
    accounts: Mutex<BTreeMap<EndpointId, WeakShared>>,
    changes: watch::Sender<()>,
    retired: watch::Sender<bool>,
    events: watch::Sender<u64>,
}

struct Consumer {
    live: watch::Sender<bool>,
    reactions: bool,
}

struct State {
    sign_ins: BTreeMap<EndpointId, sign_in::SignIns>,
    name_requests: Vec<std::time::Instant>,
    db: Connection,
    operator: String,
    retired: bool,
    active: BTreeMap<EndpointId, Consumer>,
}

fn connect(data: &Path) -> Result<Connection> {
    let path = data.join("bots.sqlite");
    let file = OpenOptions::new()
        .mode(0o600)
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)?;
    ensure!(
        file.metadata()?.permissions().mode() & 0o077 == 0,
        "use a private bot registry"
    );
    let db = Connection::open(path)?;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
        PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON;
        CREATE TABLE IF NOT EXISTS bot_owner (singleton INTEGER PRIMARY KEY CHECK(singleton=1),owner TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS bot_retirement (singleton INTEGER PRIMARY KEY CHECK(singleton=1));
        CREATE TABLE IF NOT EXISTS bots (
            id TEXT PRIMARY KEY, creation TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
            description TEXT NOT NULL, photo TEXT, version INTEGER NOT NULL DEFAULT 1,
            generation INTEGER NOT NULL DEFAULT 1, epoch INTEGER NOT NULL DEFAULT 1,
            paused INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0,
            first_connected INTEGER, route TEXT, waiting INTEGER NOT NULL DEFAULT 0,
            verifier BLOB UNIQUE, sealed BLOB, key_id BLOB,
            shared INTEGER NOT NULL DEFAULT 0, external TEXT, external_status TEXT
        );
        CREATE TABLE IF NOT EXISTS bot_policies (
            bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE, policy TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bot_pending_group_access (
            group_id TEXT NOT NULL, bot TEXT NOT NULL REFERENCES bot_policies(bot) ON DELETE CASCADE,
            was_none INTEGER NOT NULL, PRIMARY KEY(group_id,bot)
        );
        CREATE TABLE IF NOT EXISTS bot_pending_seat_access (
            group_id TEXT NOT NULL, bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
            grant TEXT PRIMARY KEY, revision INTEGER NOT NULL, review BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bot_personal_apps (
            bot TEXT PRIMARY KEY REFERENCES bot_policies(bot) ON DELETE CASCADE,
            revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bot_owner_voice (
            bot TEXT PRIMARY KEY REFERENCES bot_policies(bot) ON DELETE CASCADE,
            revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pilot_bots (
            bot TEXT PRIMARY KEY REFERENCES bots(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS assignments (
            epoch INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL,
            bot TEXT REFERENCES bots(id) ON DELETE CASCADE, UNIQUE(person,bot)
        );
        CREATE TABLE IF NOT EXISTS rotations (
            bot TEXT REFERENCES bots(id) ON DELETE CASCADE, request TEXT NOT NULL, PRIMARY KEY(bot,request)
        );
        CREATE TABLE IF NOT EXISTS admin_access (
            kind TEXT PRIMARY KEY, proof BLOB NOT NULL, expires INTEGER NOT NULL, origin TEXT
        );
        DELETE FROM admin_access WHERE kind='session';
        CREATE TABLE IF NOT EXISTS node_admins (person TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS web_sessions (
            proof BLOB PRIMARY KEY, person TEXT NOT NULL, expires INTEGER NOT NULL, origin TEXT NOT NULL
        );
        -- An older console command can issue a recovery code during rollback.
        -- Reset browsers here so recovery still holds when the node upgrades.
        -- Keep the generation after redemption to invalidate pending app PINs.
        CREATE TRIGGER IF NOT EXISTS reset_web_access AFTER INSERT ON admin_access
        WHEN NEW.kind='code' BEGIN
            DELETE FROM web_sessions;
            INSERT OR REPLACE INTO admin_access VALUES ('generation',randomblob(32),0,NULL);
        END;
        CREATE TABLE IF NOT EXISTS node_access_log (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, target TEXT,
            at INTEGER NOT NULL, action TEXT NOT NULL
        );")?;
    profiles::initialize(&db)?;
    Ok(db)
}

impl State {
    fn profile(&self, id: EndpointId) -> Result<Option<BotProfile>> {
        let mut query = self.db.prepare_cached(
            "SELECT name,description,photo,version,generation,
                CASE WHEN removed THEN 'removed'
                     WHEN external IS NOT NULL THEN external_status
                     WHEN paused THEN 'paused'
                     WHEN first_connected IS NULL OR waiting THEN 'new'
                     WHEN ? THEN 'connected' ELSE 'offline' END, external
             FROM bots WHERE id=?",
        )?;
        Ok(query
            .query_row(
                params![self.active.contains_key(&id), id.to_string()],
                |row| {
                    Ok(BotProfile {
                        id,
                        name: row.get(0)?,
                        description: row.get(1)?,
                        photo: row.get(2)?,
                        version: row.get(3)?,
                        generation: row.get(4)?,
                        status: if self.retired {
                            "removed".to_owned()
                        } else {
                            row.get(5)?
                        },
                        operator: row
                            .get::<_, Option<String>>(6)?
                            .unwrap_or_else(|| self.operator.clone()),
                    })
                },
            )
            .optional()?)
    }

    fn disconnect(&mut self, id: EndpointId) {
        if let Some(active) = self.active.remove(&id) {
            active.live.send_replace(false);
        }
    }
}

impl Hub {
    pub(crate) fn open(
        data: &Path,
        owner: EndpointId,
        operator: &str,
        relays: Vec<String>,
    ) -> Result<Self> {
        let keys = data.join("bot-keys");
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&keys)?;
        let meta = fs::symlink_metadata(&keys)?;
        ensure!(
            meta.is_dir() && meta.permissions().mode() & 0o077 == 0,
            "use a private bot key directory"
        );
        let db = connect(data)?;
        db.execute(
            "INSERT OR IGNORE INTO bot_owner VALUES (1,?)",
            [owner.to_string()],
        )?;
        ensure!(
            db.query_row("SELECT owner=? FROM bot_owner", [owner.to_string()], |r| {
                r.get::<_, bool>(0)
            })?,
            "bot registry belongs to another node"
        );
        let retired = db.query_row("SELECT EXISTS(SELECT 1 FROM bot_retirement)", [], |r| {
            r.get::<_, bool>(0)
        })?;
        Ok(Self(Arc::new(Inner {
            retired: watch::Sender::new(retired),
            owner,
            keys,
            relays,
            remotes: Default::default(),
            state: Mutex::new(State {
                sign_ins: Default::default(),
                name_requests: Vec::new(),
                db,
                operator: operator.to_owned(),
                retired,
                active: BTreeMap::new(),
            }),
            accounts: Mutex::new(BTreeMap::new()),
            changes: watch::Sender::new(()),
            events: watch::Sender::new(0),
        })))
    }
    fn state(&self) -> Result<MutexGuard<'_, State>> {
        self.0
            .state
            .lock()
            .map_err(|_| anyhow::anyhow!("registry unavailable"))
    }

    pub(crate) fn owner(&self) -> EndpointId {
        self.0.owner
    }

    pub(crate) fn profile(&self, id: EndpointId) -> Result<Option<BotProfile>> {
        self.state()?.profile(id)
    }

    pub(crate) fn profiles(&self, person: EndpointId) -> Result<Vec<BotProfile>> {
        let state = self.state()?;
        let mut stmt = state
            .db
            .prepare("SELECT bot FROM assignments WHERE person=? ORDER BY epoch")?;
        stmt.query_map([person.to_string()], |r| r.get::<_, String>(0))?
            .map(|id| state.profile(id?.parse()?)?.context("unknown bot"))
            .collect()
    }

    // An exact name at creation is the opt-in. A rename never grants it.
    pub(crate) fn is_private_pilot(&self, id: EndpointId) -> Result<bool> {
        Ok(self.state()?.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pilot_bots p JOIN bots b ON p.bot=b.id
               WHERE b.id=? AND b.name='Bot pilot ' || b.creation AND b.external IS NULL
                 AND NOT b.shared AND NOT b.removed)",
            [id.to_string()],
            |r| r.get(0),
        )?)
    }

    pub(crate) fn assigned(&self, person: EndpointId, bot: EndpointId) -> Result<bool> {
        Ok(self.state()?.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM assignments WHERE person=? AND bot=?)",
            params![person.to_string(), bot.to_string()],
            |r| r.get(0),
        )?)
    }

    // The registry and owner archive are separate databases. Hold the grant
    // through the archive COMMIT so revocation cannot race the final check.
    pub(crate) fn owner_alert_grant(&self, session: &Session) -> Result<impl Drop + '_> {
        let state = self.active_lease(session)?;
        ensure!(
            Access::read(&state.db, session.id)?.owner_alerts,
            crate::store::Denied::BotUnavailable
        );
        ensure!(
            state.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM assignments WHERE bot=? AND person=?)",
                params![session.id.to_string(), self.owner().to_string()],
                |r| r.get::<_, bool>(0)
            )?,
            crate::store::Denied::BotUnavailable
        );
        Ok(state)
    }

    pub(crate) fn is_local_bot(&self, id: EndpointId) -> Result<bool> {
        let state = self.state()?;
        Ok(!state.retired
            && state.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM bots WHERE id=? AND external IS NULL AND NOT removed)",
                [id.to_string()],
                |r| r.get(0),
            )?)
    }

    pub(crate) fn worker_grant(&self, session: &Session) -> Result<impl Drop + '_> {
        self.active_lease(session)
    }

    fn active_lease(&self, session: &Session) -> Result<MutexGuard<'_, State>> {
        let state = self.state()?;
        // Pausing and resuming keeps the token generation. A queued write
        // from the old stream must not borrow its replacement's authority.
        ensure!(
            !state.retired
                && Arc::ptr_eq(&self.0, &session.hub.0)
                && session.valid()
                && state.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM bots b
                     WHERE b.id=? AND b.generation=? AND b.external IS NULL
                     AND NOT b.paused AND NOT b.removed)",
                    params![session.id.to_string(), session.generation],
                    |r| r.get::<_, bool>(0)
                )?,
            crate::store::Denied::BotUnavailable
        );
        Ok(state)
    }

    pub(crate) fn epoch(&self, person: EndpointId, bot: EndpointId) -> Result<(i64, i64)> {
        Ok(self.state()?.db.query_row(
            "SELECT b.epoch,coalesce(a.epoch,0) FROM bots b
            LEFT JOIN assignments a ON b.id=a.bot AND a.person=? WHERE b.id=?",
            params![person.to_string(), bot.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    pub(crate) fn store(&self, person: EndpointId) -> Option<Shared> {
        self.0.accounts.lock().ok()?.get(&person)?.upgrade()
    }

    pub(crate) fn stores(&self) -> Vec<Shared> {
        self.0
            .accounts
            .lock()
            .expect("account registry")
            .values()
            .filter_map(WeakShared::upgrade)
            .collect()
    }

    pub(crate) async fn attach(&self, db: &Shared) -> Result<()> {
        let hub = self.clone();
        let id = db
            .run(move |s| {
                s.bots = Some(hub);
                if !s.is_deleted()? {
                    s.sync_bots()?;
                }
                Ok(s.account.id)
            })
            .await?;
        self.0
            .accounts
            .lock()
            .expect("account registry")
            .insert(id, db.downgrade());
        // A worker may already have a snapshot without this archive.
        self.notify_bots();
        Ok(())
    }

    pub(crate) fn retire(&self, id: EndpointId) -> Result<()> {
        self.0
            .accounts
            .lock()
            .expect("account registry")
            .remove(&id);
        let mut state = self.state()?;
        if id == self.owner() {
            // The home node can outlive its operator. No local or imported
            // program may continue to send under the former owner's authority.
            state.retired = true;
            state.sign_ins = Default::default();
            self.0.retired.send_replace(true);
            self.changed();
            for (_, sender) in std::mem::take(&mut state.active) {
                sender.live.send_replace(false);
            }
            let tx = state.db.transaction()?;
            let ids = tx
                .prepare("SELECT id FROM bots WHERE external IS NULL AND NOT removed")?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for bot in ids {
                secrets::remove(&self.0.keys, bot.parse()?)?;
            }
            tx.execute_batch("INSERT OR IGNORE INTO bot_retirement VALUES(1);
                 DELETE FROM admin_access; DELETE FROM web_sessions; DELETE FROM node_admins; DELETE FROM assignments; DELETE FROM bot_policies;
                 UPDATE bots SET removed=1,epoch=epoch+1,version=version+1,
                   verifier=NULL,key_id=NULL,sealed=NULL,photo=NULL,description='' WHERE NOT removed;")?;
            tx.commit()?;
        } else {
            state.sign_ins.remove(&id);
            let tx = state.db.transaction()?;
            tx.execute("DELETE FROM assignments WHERE person=?", [id.to_string()])?;
            roles::revoke(&tx, id)?;
            tx.commit()?;
        }
        self.changed();
        Ok(())
    }

    pub(crate) fn retired(&self) -> bool {
        *self.0.retired.borrow()
    }

    pub(crate) async fn wait_retired(&self) {
        let _ = self
            .0
            .retired
            .subscribe()
            .wait_for(|retired| *retired)
            .await;
    }

    pub(crate) fn rename(&self, operator: String) -> Result<()> {
        self.state()?.operator = operator;
        self.changed();
        Ok(())
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<u64> {
        self.0.events.subscribe()
    }

    pub(crate) fn notify_bots(&self) {
        self.0
            .events
            .send_modify(|version| *version = version.wrapping_add(1));
    }
    fn changed(&self) {
        self.0.changes.send_replace(());
        self.notify_bots();
    }

    pub(crate) async fn refresh(&self) -> Result<()> {
        // An unavailable archive must not starve the other accounts.
        let mut outcome = Ok(());
        for account in self.stores() {
            let result = account.run(|s| s.sync_bots()).await;
            if result.is_err() {
                outcome = result;
            }
        }
        outcome
    }

    pub(crate) async fn watch_profiles(&self) {
        let mut rx = self.0.changes.subscribe();
        loop {
            rx.borrow_and_update();
            if self.refresh().await.is_err() {
                eprintln!("Bot profile sync pending, will retry");
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            } else if rx.changed().await.is_err() {
                break;
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn authenticate(&self, token: &str, route: &str) -> Result<Session, &'static str> {
        self.authenticate_worker(token, route, false)
    }

    fn authenticate_worker(
        &self,
        token: &str,
        route: &str,
        reactions: bool,
    ) -> Result<Session, &'static str> {
        let mut state = self.state().map_err(|_| "unavailable")?;
        if state.retired {
            return Err("revoked");
        }
        let record = state
            .db
            .query_row(
                "SELECT id,generation,paused,key_id FROM bots
             WHERE verifier=? AND NOT removed AND external IS NULL",
                [digest(token.as_bytes())],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, bool>(2)?,
                        row.get::<_, [u8; 32]>(3)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| "unavailable")?;
        let (id, generation, paused, key_id) = record.ok_or("invalid_token")?;
        let id: EndpointId = id.parse().map_err(|_| "unavailable")?;
        if paused {
            return Err("paused");
        }
        if state.active.contains_key(&id) {
            return Err("already_connected");
        }
        secrets::load(&self.0.keys, id, key_id).map_err(|_| "revoked")?;
        state.db.execute("UPDATE bots SET first_connected=coalesce(first_connected,?),waiting=0,route=? WHERE id=?",
            params![now(),route,id.to_string()]).map_err(|_|"unavailable")?;
        let (tx, rx) = watch::channel(true);
        state.active.insert(
            id,
            Consumer {
                live: tx,
                reactions,
            },
        );
        self.changed();
        Ok(Session {
            hub: self.clone(),
            id,
            generation,
            live: rx,
            reactions,
            direct_cards: false,
        })
    }
}

pub(crate) struct Session {
    hub: Hub,
    pub id: EndpointId,
    pub generation: i64,
    live: watch::Receiver<bool>,
    reactions: bool,
    pub(crate) direct_cards: bool,
}
impl Session {
    pub(crate) fn valid(&self) -> bool {
        *self.live.borrow()
    }

    pub(crate) async fn cancelled(&self) {
        let _ = self.live.clone().wait_for(|valid| !*valid).await;
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        if let Ok(mut state) = self.hub.state() {
            // A previously revoked consumer must never disconnect its successor.
            if self.valid() {
                state.disconnect(self.id);
                self.hub.changed();
            }
        }
    }
}

pub(crate) fn verify_pilot(
    data: &Path,
    owner: EndpointId,
    id: EndpointId,
    pilot: Uuid,
) -> Result<()> {
    let db = connect(data)?;
    let valid = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM bots
         WHERE id=? AND creation=? AND name=? AND external IS NULL
           AND id IN (SELECT bot FROM pilot_bots)
           AND NOT shared AND paused AND NOT removed
           AND NOT EXISTS(SELECT 1 FROM assignments WHERE bot=bots.id)
           AND (SELECT owner FROM bot_owner)=?)",
        params![
            id.to_string(),
            pilot.to_string(),
            format!("Bot pilot {pilot}"),
            owner.to_string()
        ],
        |r| r.get::<_, bool>(0),
    )?;
    ensure!(valid, "invalid or active pilot");
    Ok(())
}

pub(crate) fn purge(data: &Path, id: EndpointId) -> Result<()> {
    let mut db = connect(data)?;
    let tx = db.transaction()?;
    let count = tx.execute(
        "DELETE FROM bots WHERE id=? AND name='Bot pilot ' || creation AND external IS NULL
          AND id IN (SELECT bot FROM pilot_bots)
          AND paused AND NOT shared AND NOT removed
          AND NOT EXISTS(SELECT 1 FROM assignments WHERE bot=bots.id)",
        [id.to_string()],
    )?;
    ensure!(count == 1, "invalid pilot");
    secrets::remove(&data.join("bot-keys"), id)?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod registry_tests;
