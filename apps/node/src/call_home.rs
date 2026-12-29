//! Private, operator-enabled forwarding. Authorization belongs to the two
//! accepted devices. A hosting account uses its own separate UDP identity.
use super::*;
use crate::federation::connect_peer;
use iroh::{SecretKey, endpoint::Connection};
use pepper_relays::voice::home::{DeviceIds, Grant, HomeListener};
use serde::Serialize;
use std::net::SocketAddr;
use tokio::{
    sync::{oneshot, watch},
    time::{Instant, sleep_until, timeout},
};

#[path = "call_home_peer.rs"]
mod wire;
pub(crate) use wire::accept;
pub(super) use wire::{dispatch, dispatch_device};

pub(crate) const PROTOCOL: &[u8] = b"pepper/call-home/1";
const LEASE: Duration = Duration::from_secs(15);
const MAX_LIFE: Duration = Duration::from_secs(4 * 3600);
const RATE: usize = 64 * 1024;

fn usable(addr: SocketAddr) -> bool {
    let ip = addr.ip();
    addr.port() != 0
        && !ip.is_unspecified()
        && !ip.is_multicast()
        && (cfg!(test) || !ip.is_loopback())
        && match addr {
            SocketAddr::V4(a) => !a.ip().is_link_local() && !a.ip().is_broadcast(),
            SocketAddr::V6(a) => {
                a.ip().to_ipv4().is_none() && !a.ip().is_unicast_link_local() && a.scope_id() == 0
            }
        }
}

pub(crate) fn configuration() -> Result<Option<(EndpointId, Vec<SocketAddr>)>> {
    let Some(value) = std::env::var_os("PEPPER_CALL_HOME") else {
        return Ok(None);
    };
    if value.is_empty() {
        return Ok(None);
    }
    let (id, addr) = value
        .to_str()
        .and_then(|s| s.split_once('@'))
        .ok_or_else(|| anyhow::anyhow!("expected participant@ip:port for PEPPER_CALL_HOME"))?;
    let addresses = addr
        .split(',')
        .map(str::parse::<SocketAddr>)
        .collect::<Result<Vec<_>, _>>()?;
    ensure!(
        valid_addresses(&addresses),
        "expected one to four reachable dedicated UDP addresses"
    );
    Ok(Some((id.parse()?, addresses)))
}

fn valid_addresses(addrs: &[SocketAddr]) -> bool {
    (1..=4).contains(&addrs.len())
        && addrs
            .iter()
            .all(|a| usable(*a) && a.is_ipv4() == addrs[0].is_ipv4())
}

pub(crate) fn configured_for(account: EndpointId) -> Result<bool> {
    Ok(configuration()?.is_some_and(|(id, _)| id == account))
}

pub(super) struct Operator {
    host: EndpointId,
    addresses: Vec<SocketAddr>,
    listener: HomeListener,
}

fn operator_key(s: &mut Store) -> Result<SecretKey> {
    ensure!(!s.is_deleted()?, Denied::Closed);
    let tx = s.db.transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS call_home_key(
       singleton INTEGER PRIMARY KEY CHECK(singleton=1), secret BLOB NOT NULL CHECK(length(secret)=32)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS retire_call_home AFTER INSERT ON retirement BEGIN
       DELETE FROM call_home_key;
    END;")?;
    tx.execute(
        "INSERT OR IGNORE INTO call_home_key VALUES(1,?)",
        [SecretKey::generate().to_bytes()],
    )?;
    let bytes = tx.query_row(
        "SELECT secret FROM call_home_key WHERE singleton=1",
        [],
        |r| r.get(0),
    )?;
    let key = SecretKey::from_bytes(&bytes);
    ensure!(key.public() != s.account.id, Denied::Invalid);
    tx.commit()?;
    Ok(key)
}

pub(crate) async fn enable(account: &Shared, addresses: Vec<SocketAddr>) -> Result<()> {
    #[cfg(test)]
    if addresses[0].ip().is_loopback() {
        return enable_loopback(account).await;
    }
    let mut bind = addresses[0];
    if let Some(port) = std::env::var_os("PEPPER_CALL_HOME_PORT") {
        bind.set_port(port.to_str().ok_or(Denied::Invalid)?.parse()?);
    }
    bind.set_ip(if bind.is_ipv4() {
        std::net::Ipv4Addr::UNSPECIFIED.into()
    } else {
        std::net::Ipv6Addr::UNSPECIFIED.into()
    });
    let key = account.with_store(operator_key).await?;
    let listener = HomeListener::bind(bind, key).await?;
    install(account, listener, addresses).await
}

#[cfg(test)]
pub(crate) async fn enable_loopback(account: &Shared) -> Result<()> {
    let key = account.with_store(operator_key).await?;
    let (listener, addr) = HomeListener::bind_loopback(key).await?;
    install(account, listener, addr.ip_addrs().copied().collect()).await
}

async fn install(
    account: &Shared,
    listener: HomeListener,
    addresses: Vec<SocketAddr>,
) -> Result<()> {
    let host = account.with_store(|s| Ok(s.account.id)).await?;
    account
        .with_calls(move |hub| {
            ensure!(hub.operator.is_none(), Denied::Conflict);
            hub.operator = Some(Operator {
                host,
                addresses,
                listener,
            });
            Ok(())
        })
        .await
}

// A retired account can no longer host, even if the process keeps serving
// other participants. Remove admission under lock and drain UDP outside it.
pub(crate) async fn retire(account: &Shared, id: EndpointId) -> Result<()> {
    let old = account
        .with_calls(move |hub| {
            if let Some(i) = hub.position(id) {
                hub.live[i].routes.local.stop();
            }
            Ok(hub.operator.take_if(|o| o.host == id))
        })
        .await?;
    if let Some(old) = old {
        old.listener.close().await;
    }
    Ok(())
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Keys {
    leg: EndpointId,
    media: EndpointId,
}
impl From<Keys> for DeviceIds {
    fn from(k: Keys) -> Self {
        Self {
            leg: k.leg,
            media: k.media,
        }
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Offer {
    id: Uuid,
    host: EndpointId,
    generation: i64,
    device: Keys,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Agreement {
    id: Uuid,
    host: EndpointId,
    generation: i64,
    listener: EndpointId,
    caller: Keys,
    callee: Keys,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Op {
    Homes { id: Uuid },
    OfferHome(Offer),
    Home(Agreement),
    ReleaseHome(Agreement),
}

impl Op {
    fn id(self) -> Uuid {
        match self {
            Self::Homes { id } => id,
            Self::OfferHome(o) => o.id,
            Self::Home(g) | Self::ReleaseHome(g) => g.id,
        }
    }
    fn host(self) -> Option<EndpointId> {
        match self {
            Self::Homes { .. } => None,
            Self::OfferHome(o) => Some(o.host),
            Self::Home(g) | Self::ReleaseHome(g) => Some(g.host),
        }
    }
}

#[derive(Default)]
pub(super) struct Routes {
    // One participating host per deployment. The other party may independently
    // offer a second trial through its own operator.
    local: Trial,
    proxy: Trial,
    remote: Option<EndpointId>,
    attempts: u8,
    retry: Option<Instant>,
    budget: [Vec<Instant>; 2],
}

#[derive(Default)]
struct Trial {
    generation: i64,
    devices: [Option<Keys>; 2],
    consent: [Option<Instant>; 2],
    lease: Option<watch::Sender<Instant>>,
    stopped: bool,
    used: Vec<EndpointId>,
}

impl Trial {
    fn stop(&mut self) {
        self.stopped = true;
        self.lease = None;
    }

    fn offer(
        &mut self,
        parties: [EndpointId; 2],
        listener: EndpointId,
        side: usize,
        o: Offer,
    ) -> Result<Option<Keys>> {
        ensure!((1..=MAX_SEQ).contains(&o.generation), Denied::Invalid);
        ensure!(o.generation >= self.generation, Denied::CallUnavailable);
        if o.generation == self.generation
            && let Some(previous) = self.devices[side]
        {
            ensure!(
                !self.stopped && previous == o.device,
                Denied::CallUnavailable
            );
            return Ok(self.devices[1 - side]);
        }
        let keys = [o.device.leg, o.device.media];
        ensure!(
            keys[0] != keys[1]
                && keys
                    .iter()
                    .all(|id| !parties.contains(id) && *id != listener && !self.used.contains(id)),
            Denied::Invalid
        );
        ensure!(self.used.len() < 128, Denied::Capacity);
        if o.generation > self.generation {
            self.lease = None;
            self.devices = [None; 2];
            self.consent = [None; 2];
            self.stopped = false;
            self.generation = o.generation;
        }
        ensure!(!self.stopped, Denied::CallUnavailable);
        self.used.extend(keys);
        self.devices[side] = Some(o.device);
        Ok(self.devices[1 - side])
    }

    fn check(&self, pin: EndpointId, a: Agreement) -> Result<()> {
        ensure!(
            a.listener == pin
                && a.generation == self.generation
                && self.devices == [Some(a.caller), Some(a.callee)],
            Denied::CallUnavailable
        );
        Ok(())
    }

    fn consent(
        &mut self,
        operator: &Operator,
        side: usize,
        a: Agreement,
        release: bool,
    ) -> Result<Option<u64>> {
        self.check(operator.listener.id(), a)?;
        if release {
            self.stop();
            return Ok(None);
        }
        let now = Instant::now();
        if self
            .lease
            .as_ref()
            .is_some_and(|l| l.is_closed() || *l.borrow() <= now)
        {
            self.stop();
        }
        ensure!(!self.stopped, Denied::CallUnavailable);
        self.consent[side] = Some(now + LEASE);
        let Some(other) = self.consent[1 - side].filter(|t| *t > now) else {
            return Ok(None);
        };
        let until = other.min(now + LEASE);
        if let Some(lease) = &self.lease {
            lease.send(until).map_err(|_| Denied::CallUnavailable)?;
        } else {
            let keys = [a.caller.into(), a.callee.into()];
            let grant = Grant::new(
                a.listener,
                &a.id.to_string(),
                a.generation as u64,
                keys,
                now + MAX_LIFE,
                RATE,
            )
            .map_err(|_| Denied::Invalid)?;
            let slot = operator
                .listener
                .admit(grant)
                .map_err(|_| Denied::Capacity)?;
            let (tx, mut rx) = watch::channel(until);
            self.lease = Some(tx);
            tokio::spawn(async move {
                let (cancel, stop) = oneshot::channel();
                let task = slot.run(stop);
                tokio::pin!(task);
                loop {
                    let deadline = *rx.borrow_and_update();
                    tokio::select! {
                        biased;
                        _=sleep_until(deadline)=>break,
                        _=&mut task=>return,
                        update=rx.changed()=>if update.is_err(){break},
                    }
                }
                drop(cancel);
                let _ = task.await;
            });
        }
        Ok(Some((until - now).as_millis() as u64))
    }
}

#[cfg(test)]
#[path = "call_home_tests.rs"]
mod tests;
