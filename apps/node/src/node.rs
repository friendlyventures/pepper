//! One process serves multiple independent accounts. Each account has
//! its own Iroh endpoint and archive. A member's first contact comes from the server, never a link field.
use crate::{
    contact, federation,
    store::{Denied, NewAccount, Person, SessionFinish, Shared, Store},
};
use anyhow::{Context, Result, bail, ensure};
use iroh::EndpointId;
use pepper_relays::Relays;
use std::{
    collections::HashMap,
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    net::SocketAddrV4,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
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
// Keep a slot for members awaiting retirement as well as active accounts.
const MEMBER_PORT_SLOTS: u16 = (2 * MAX_PEOPLE) as u16;
const MEMBER_PORT_FILE: &str = ".iroh-port";

fn occupied_ports(
    data: &Path,
    primary: SocketAddrV4,
) -> Result<(std::collections::HashSet<u16>, HashMap<EndpointId, u16>)> {
    ensure!(
        primary.port() <= u16::MAX - MEMBER_PORT_SLOTS,
        "published Iroh port leaves no room for member accounts"
    );
    let mut used = std::collections::HashSet::new();
    let mut assignments = HashMap::new();
    for member in members(data)? {
        let path = data
            .join("people")
            .join(member.to_string())
            .join(MEMBER_PORT_FILE);
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        ensure!(metadata.is_file(), "invalid member Iroh port file");
        let port: u16 = fs::read_to_string(path)?.trim().parse()?;
        ensure!(
            (primary.port() + 1..=primary.port() + MEMBER_PORT_SLOTS).contains(&port)
                && used.insert(port),
            "invalid or duplicate member Iroh port"
        );
        assignments.insert(member, port);
    }
    Ok((used, assignments))
}

fn member_addr(data: &Path, id: EndpointId, primary: SocketAddrV4) -> Result<SocketAddrV4> {
    let (used, assignments) = occupied_ports(data, primary)?;
    let port = match assignments.get(&id).copied() {
        Some(port) => port,
        None => {
            let port = (primary.port() + 1..=primary.port() + MEMBER_PORT_SLOTS)
                .find(|port| !used.contains(port))
                .context("no published Iroh member ports available")?;
            let dir = data.join("people").join(id.to_string());
            ensure!(dir.is_dir(), "member account is missing");
            // The node serializes startup and joins. Persist before binding so
            // a restart cannot advertise a different port for this identity.
            let tmp = dir.join(format!("{MEMBER_PORT_FILE}-{}", Uuid::new_v4()));
            let result = (|| -> Result<()> {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&tmp)?;
                writeln!(file, "{port}")?;
                file.sync_all()?;
                fs::rename(&tmp, dir.join(MEMBER_PORT_FILE))?;
                File::open(&dir)?.sync_all()?;
                Ok(())
            })();
            if result.is_err() {
                let _ = fs::remove_file(&tmp);
            }
            result?;
            port
        }
    };
    Ok(SocketAddrV4::new(*primary.ip(), port))
}

fn published_port_available(data: &Path, primary: SocketAddrV4) -> Result<bool> {
    let (used, _) = occupied_ports(data, primary)?;
    Ok(used.len() < usize::from(MEMBER_PORT_SLOTS))
}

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
    let admins = crate::bots::roles::delegated_accounts(data)?;
    for id in members(data)? {
        let store = account(data, Some(id))?;
        if store.is_deleted()? {
            continue;
        }
        let role = if admins.contains(&id.to_string()) {
            "admin"
        } else {
            "member"
        };
        println!("{id}\t{role}\t{}", store.account.name);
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
    LocalName(String, oneshot::Sender<Option<EndpointId>>),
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

    pub(crate) async fn by_name(&self, name: String) -> Result<Option<EndpointId>> {
        let (send, recv) = oneshot::channel();
        self.0.send(Request::LocalName(name, send)).await?;
        Ok(recv.await?)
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
    external: Option<SocketAddrV4>,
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
    pub async fn open(
        data: PathBuf,
        relay: Relays,
        owner_db: Shared,
        external: Option<SocketAddrV4>,
    ) -> Result<(Self, People)> {
        if let Some(primary) = external {
            published_port_available(&data, primary)?;
        }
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
            external,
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
        if !node.owner_deleted {
            node.owner_db.enable_rings().await?;
        }
        if node.owner_deleted {
            node.bots.retire(node.owner.id)?;
        }
        for id in members(&node.data)? {
            ensure!(node.claimed, "unclaimed node with members");
            node.start(id).await?;
        }
        if let Some((id, addresses)) = crate::store::calls::home::configuration()? {
            let selected = if id == node.owner.id {
                Some(&node.owner_db)
            } else {
                node.accounts.get(&id)
            };
            if let Some(account) = selected
                && !account.with_store(|s| s.is_deleted()).await?
            {
                crate::store::calls::home::enable(account, addresses).await?;
            }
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
        let external = self
            .external
            .map(|primary| member_addr(&self.data, id, primary))
            .transpose()?;
        let endpoint = federation::bind_member(store.key.clone(), relay.clone(), external).await?;
        let name = store.account.name.trim().to_lowercase();
        if !deleted {
            ensure!(
                *self.names.entry(name).or_insert(id) == id,
                "duplicate member name"
            );
        }
        let db = Shared::new(store).with_federation(endpoint.clone(), relay.clone());
        if !deleted {
            db.enable_rings().await?;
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
        if let Some(primary) = self.external {
            ensure!(
                published_port_available(&self.data, primary)?,
                Denied::Capacity
            );
        }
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
        crate::store::calls::home::retire(db, id).await?;
        self.bots.retire(id)?;
        if owner {
            self.owner_deleted = true;
            self.owner.name.clear();
            // Retirement ends every delegated grant, including for members
            // whose chats and bot assignments did not otherwise change.
            for account in self.bots.stores() {
                let _ = account
                    .with_store(|s| {
                        s.notify_devices();
                        Ok(())
                    })
                    .await;
            }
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
                    Request::LocalName(name, reply) => {
                        let _ = reply.send(self.name_owner(&name));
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

#[cfg(test)]
mod port_tests {
    use super::*;
    use iroh::SecretKey;
    use std::net::Ipv4Addr;

    #[test]
    fn member_ports_survive_restart_and_retirement_without_moving_other_accounts() -> Result<()> {
        let root = tempfile::tempdir()?;
        let people = root.path().join("people");
        DirBuilder::new().mode(0o700).create(&people)?;
        let ids: Vec<_> = (0..3).map(|_| SecretKey::generate().public()).collect();
        let primary = SocketAddrV4::new(Ipv4Addr::new(192, 0, 2, 1), 8783);
        for id in &ids[..2] {
            DirBuilder::new()
                .mode(0o700)
                .create(people.join(id.to_string()))?;
        }
        let first = member_addr(root.path(), ids[0], primary)?;
        let second = member_addr(root.path(), ids[1], primary)?;
        assert_eq!(first.port(), 8784);
        assert_eq!(second.port(), 8785);
        assert_eq!(member_addr(root.path(), ids[1], primary)?, second);
        assert_eq!(
            fs::symlink_metadata(people.join(ids[0].to_string()).join(MEMBER_PORT_FILE))?
                .permissions()
                .mode()
                & 0o777,
            0o600
        );

        fs::remove_dir_all(people.join(ids[0].to_string()))?;
        DirBuilder::new()
            .mode(0o700)
            .create(people.join(ids[2].to_string()))?;
        assert_eq!(member_addr(root.path(), ids[2], primary)?.port(), 8784);
        assert_eq!(member_addr(root.path(), ids[1], primary)?, second);
        fs::write(
            people.join(ids[2].to_string()).join(MEMBER_PORT_FILE),
            "8785\n",
        )?;
        assert!(occupied_ports(root.path(), primary).is_err());
        Ok(())
    }

    #[test]
    fn published_port_range_must_fit_all_member_slots() -> Result<()> {
        let root = tempfile::tempdir()?;
        let primary = SocketAddrV4::new(
            Ipv4Addr::new(192, 0, 2, 1),
            u16::MAX - MEMBER_PORT_SLOTS + 1,
        );
        assert!(published_port_available(root.path(), primary).is_err());
        Ok(())
    }
}
