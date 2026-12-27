//! One process serves multiple independent accounts. Each account has
//! its own Iroh endpoint and archive. A member's first contact comes from the server, never a link field.
use crate::{
    contact, federation,
    store::{Denied, NewAccount, Person, SessionFinish, Shared, Store},
};
use anyhow::{Context, Result, bail, ensure};
use pepper_relays::Relays;
use iroh::EndpointId;
use std::{
    collections::HashMap,
    fs::{self, DirBuilder, File},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::JoinSet,
};
use uuid::Uuid;

// Each identity has its own live endpoint and delivery workers.
const MAX_PEOPLE: usize = 32;

pub fn account(data: &Path, id: Option<EndpointId>) -> Result<Store> {
    let Some(id) = id else {
        return Store::open(data, None);
    };
    let store = Store::open(&data.join("people").join(id.to_string()), None)?;
    ensure!(
        id == store.account.id,
        "member directory does not match its identity"
    );
    Ok(store)
}

fn members(data: &Path) -> Result<Vec<EndpointId>> {
    let dir = data.join("people");
    if !dir.try_exists()? {
        return Ok(Vec::new());
    }
    let meta = fs::symlink_metadata(&dir)?;
    ensure!(
        meta.is_dir() && meta.permissions().mode() & 0o077 == 0,
        "use a private people directory"
    );
    let mut ids = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_str().context("invalid member directory")?;
        // A crash after removing a retired endpoint from service can leave
        // its already-cleared archive awaiting filesystem cleanup.
        if name
            .strip_prefix(".retired-")
            .is_some_and(|id| id.parse::<EndpointId>().is_ok())
            && entry.file_type()?.is_dir()
        {
            fs::remove_dir_all(entry.path())?;
            continue;
        }
        if name.starts_with('.') {
            continue;
        }
        let id: EndpointId = name.parse().context("invalid member identity")?;
        ensure!(
            entry.file_type()?.is_dir() && name == id.to_string(),
            "invalid member directory"
        );
        ids.push(id);
    }
    ids.sort();
    Ok(ids)
}

pub fn list(data: &Path) -> Result<()> {
    let owner = account(data, None)?;
    if !owner.is_deleted()? {
        println!("{}\towner\t{}", owner.account.id, owner.account.name);
    }
    for id in members(data)? {
        let store = account(data, Some(id))?;
        if store.is_deleted()? {
            continue;
        }
        println!("{id}\tmember\t{}", store.account.name);
    }
    Ok(())
}

// Only fully initialized archives are discoverable after a crash. A display
// name is never part of the filesystem path.
fn create<T>(
    data: &Path,
    initialize: impl FnOnce(&Path) -> Result<(EndpointId, T)>,
) -> Result<(EndpointId, T)> {
    let dir = data.join("people");
    DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
    let tmp = dir.join(format!(".creating-{}", Uuid::new_v4()));
    DirBuilder::new().mode(0o700).create(&tmp)?;
    let result = (|| {
        let (id, result) = initialize(&tmp)?;
        let dest = dir.join(id.to_string());
        ensure!(!dest.try_exists()?, "duplicate member identity");
        fs::rename(&tmp, dest)?;
        Ok((id, result))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(tmp);
    }
    result
}

enum Request {
    Available(String, oneshot::Sender<Result<()>>),
    Rename(EndpointId, String, String, oneshot::Sender<Result<()>>),
    Join(Box<NewAccount>, oneshot::Sender<Result<(Person, String)>>),
    Delete(
        EndpointId,
        String,
        SessionFinish,
        oneshot::Sender<Result<()>>,
    ),
    Lookup(EndpointId, oneshot::Sender<Option<Shared>>),
}

#[derive(Clone)]
pub struct People(mpsc::Sender<Request>);

impl People {
    pub async fn rename(&self, id: EndpointId, token: String, name: String) -> Result<()> {
        let (send, recv) = oneshot::channel();
        self.0.send(Request::Rename(id, token, name, send)).await?;
        recv.await?
    }

    pub async fn available(&self, name: String) -> Result<()> {
        let (send, recv) = oneshot::channel();
        self.0.send(Request::Available(name, send)).await?;
        recv.await?
    }

    pub async fn join(&self, account: NewAccount) -> Result<(Person, String)> {
        let (send, recv) = oneshot::channel();
        self.0.send(Request::Join(Box::new(account), send)).await?;
        recv.await?
    }

    pub async fn delete(&self, id: EndpointId, token: String, finish: SessionFinish) -> Result<()> {
        let (send, recv) = oneshot::channel();
        self.0
            .send(Request::Delete(id, token, finish, send))
            .await?;
        recv.await?
    }

    pub async fn lookup(&self, id: EndpointId) -> Result<Option<Shared>> {
        let (send, recv) = oneshot::channel();
        self.0.send(Request::Lookup(id, send)).await?;
        Ok(recv.await?)
    }
}

pub struct Node {
    pub(crate) bots: crate::bots::Hub,
    data: PathBuf,
    relay: Relays,
    owner: Person,
    claimed: bool,
    owner_deleted: bool,
    owner_db: Shared,
    names: HashMap<String, EndpointId>,
    accounts: HashMap<EndpointId, Shared>,
    workers: JoinSet<Result<EndpointId>>,
    active: tokio::sync::watch::Sender<bool>,
    requests: mpsc::Receiver<Request>,
}

impl Node {
    pub async fn open(data: PathBuf, relay: Relays, owner_db: Shared) -> Result<(Self, People)> {
        let (tx, requests) = mpsc::channel(32);
        let owner = owner_db.run(|s| Ok(s.account.clone())).await?;
        let urls = if relay.urls() == Relays::default().urls() {
            Vec::new()
        } else {
            relay.urls().iter().map(ToString::to_string).collect()
        };
        let bots = crate::bots::Hub::open(&data, owner.id, &owner.name, urls)?;
        bots.attach(&owner_db).await?;
        let mut node = Node {
            bots,
            data,
            relay,
            owner,
            claimed: owner_db
                .run(|s| Ok(s.has_passkey()? || s.is_deleted()?))
                .await?,
            owner_deleted: owner_db
                .run(|s| {
                    s.reap_retirement()?;
                    s.is_deleted()
                })
                .await?,
            owner_db,
            requests,
            names: HashMap::new(),
            accounts: HashMap::new(),
            workers: JoinSet::new(),
            active: tokio::sync::watch::channel(false).0,
        };
        if node.owner_deleted {
            node.bots.retire(node.owner.id)?;
        }
        for id in members(&node.data)? {
            ensure!(node.claimed, "unclaimed node with members");
            node.start(id).await?;
        }
        Ok((node, People(tx)))
    }

    async fn start(&mut self, id: EndpointId) -> Result<Shared> {
        ensure!(
            id != self.owner.id && !self.accounts.contains_key(&id),
            "duplicate identity"
        );
        let data = self.data.clone();
        let (lock, mut store, deleted) = tokio::task::spawn_blocking(move || -> Result<_> {
            let lock = File::create(data.join("people").join(id.to_string()).join("serve.lock"))?;
            lock.try_lock()
                .context("another writer holds the member lock")?;
            let mut db = account(&data, Some(id))?;
            db.check_writable()?;
            let deleted = db.is_deleted()?;
            if deleted {
                db.reap_retirement()?;
            }
            Ok((lock, db, deleted))
        })
        .await??;
        store.set_inviter(self.owner.id, self.owner_db.clone());
        let relay = self.relay.clone();
        let endpoint = federation::bind(store.key.clone(), relay.clone(), true).await?;
        let name = store.account.name.trim().to_lowercase();
        if !deleted {
            ensure!(
                *self.names.entry(name).or_insert(id) == id,
                "duplicate member name"
            );
        }
        let db = Shared::new(store).with_federation(endpoint.clone(), relay.clone());
        if !deleted {
            self.bots.attach(&db).await?;
        } else {
            self.bots.retire(id)?;
        }
        self.accounts.insert(id, db.clone());
        let worker = db.clone();
        let mut active = self.active.subscribe();
        self.workers.spawn(async move {
            let _lock = lock;
            // No deliveries or outbound jobs until every member has opened.
            active.wait_for(|ready| *ready).await?;
            tokio::select! {
                _=federation::listen(worker.clone(),endpoint.clone())=>bail!("member listener stopped"),
                result=contact::dispatch(worker.clone(),endpoint.clone(),relay.clone())=>result?,
                result=federation::dispatch(worker.clone(),endpoint.clone(),relay)=>result?,
                result=await_cleanup(worker.clone())=>{
                    result?;
                    endpoint.close().await;
                    return Ok(id)
                },
            }
            bail!("member worker stopped")
        });
        Ok(db)
    }

    fn available(&self, name: &str) -> Result<()> {
        if !self.claimed {
            return Ok(());
        }
        ensure!(self.name_owner(name).is_none(), Denied::NameTaken);
        // Also bound the workers for recently retired accounts awaiting ACKs.
        ensure!(
            self.names.len() + usize::from(!self.owner_deleted) < MAX_PEOPLE
                && self.accounts.len() < 2 * MAX_PEOPLE,
            Denied::Capacity
        );
        Ok(())
    }

    fn name_owner(&self, name: &str) -> Option<EndpointId> {
        let key = name.to_lowercase();
        if key == self.owner.name.trim().to_lowercase() {
            Some(self.owner.id)
        } else {
            self.names.get(&key).copied()
        }
    }

    // Serialized with joins and retirement. A rename uses no extra account slot.
    async fn rename(&mut self, id: EndpointId, token: String, name: String) -> Result<()> {
        ensure!(
            self.name_owner(&name).is_none_or(|account| account == id),
            Denied::NameTaken
        );
        let owner = id == self.owner.id;
        let db = if owner {
            &self.owner_db
        } else {
            self.accounts.get(&id).ok_or(Denied::Auth)?
        };
        let updated = db.run(move |s| s.rename(&token, name)).await?;
        if owner {
            self.bots.rename(updated.clone())?;
            self.owner.name = updated;
        } else {
            self.names.retain(|_, member| *member != id);
            self.names.insert(updated.to_lowercase(), id);
        }
        Ok(())
    }

    // Only the recipient's verified passkey can initialize a new identity.
    // Serialize name reservations and recheck the grant
    // here so cancellation during an open passkey prompt takes effect.
    async fn join(&mut self, account: NewAccount) -> Result<(Person, String)> {
        if !self.claimed {
            let result = self.owner_db.run(move |s| s.claim_owner(account)).await?;
            self.owner = result.0.clone();
            self.bots.rename(self.owner.name.clone())?;
            self.claimed = true;
            return Ok(result);
        }
        ensure!(account.key.public() != self.owner.id, Denied::Invite);
        let NewAccount {
            name,
            key,
            grant,
            credential,
        } = account;
        self.available(&name)?;
        self.owner_db.run(move |s| s.consume_guest(grant)).await?;
        let owner = (!self.owner_deleted).then(|| self.owner.clone());
        let data = self.data.clone();
        let person = Person {
            id: key.public(),
            name: name.clone(),
        };
        let (id, token) = tokio::task::spawn_blocking(move || {
            create(&data, |tmp| {
                let mut store = Store::open_with_key(tmp, Some((&name, key)))?;
                let token = store.initialize_guest(owner.as_ref(), &credential)?;
                Ok((store.account.id, token))
            })
        })
        .await??;
        self.names.insert(person.name.to_lowercase(), id);
        let member = self.start(id).await?;
        if member.finish_join().await.is_err() {
            eprintln!("Owner contact pending, will retry");
        }
        Ok((person, token))
    }

    async fn delete(&mut self, id: EndpointId, token: String, proof: SessionFinish) -> Result<()> {
        let owner = id == self.owner.id;
        let db = if owner {
            &self.owner_db
        } else {
            self.accounts.get(&id).ok_or(Denied::Auth)?
        };
        db.run(move |s| s.delete(&token, proof)).await?;
        self.bots.retire(id)?;
        if owner {
            self.owner_deleted = true;
            self.owner.name.clear();
        } else {
            self.names.retain(|_, member| *member != id);
        }
        Ok(())
    }

    // Serialize reservation and provisioning so two requests cannot race for
    // the same name. Supervise all workers, including after setup is disabled.
    pub async fn serve(mut self) -> Result<()> {
        self.active.send_replace(true);
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tokio::select! {
                Some(result) = self.workers.join_next(), if !self.workers.is_empty() => {
                    let id = result??;
                    self.accounts.remove(&id);
                    let dir = self.data.join("people");
                    tokio::task::spawn_blocking(move || -> Result<()> {
                        let retired = dir.join(format!(".retired-{id}"));
                        fs::rename(dir.join(id.to_string()), &retired)?;
                        fs::remove_dir_all(retired)?;
                        Ok(())
                    }).await??;
                }
                _ = tick.tick() => {
                    if self.owner_deleted {
                        // The node endpoint itself stays online for setup and recovery.
                        self.owner_db.run(|s|s.reap_retirement()).await?;
                    }
                    for db in std::iter::once(&self.owner_db).chain(self.accounts.values()) {
                        db.with_store(Store::maintain_media).await?;
                    }
                }
                Some(request) = self.requests.recv(), if !self.requests.is_closed() => match request {
                    Request::Rename(id, token, name, reply) => {
                        let _ = reply.send(self.rename(id, token, name).await);
                    }
                    Request::Delete(id, token, proof, reply) => {
                        let _ = reply.send(self.delete(id, token, proof).await);
                    }
                    Request::Available(name, reply) => {
                        let _ = reply.send(self.available(&name));
                    }
                    Request::Join(account, reply) => {
                        let _ = reply.send(self.join(*account).await);
                    }
                    Request::Lookup(id, reply) => {
                        let _ = reply.send(self.accounts.get(&id).cloned());
                    }
                },
                else => return std::future::pending().await,
            }
        }
    }
}

async fn await_cleanup(db: Shared) -> Result<()> {
    loop {
        tokio::time::sleep(Duration::from_secs(60)).await;
        if db.run(|s| s.reap_retirement()).await? {
            return Ok(());
        }
    }
}
