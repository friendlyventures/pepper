use super::*;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::{sync::mpsc, task::JoinSet};

const MAX_SLOTS: usize = 64;
const MAX_HANDSHAKES: usize = 16;
const MAX_RATE: usize = 256 * 1024;

/// Construct only after checking the operator policy, both users and the
/// device bindings. Use fresh leg keys for every grant. Never renew in place.
pub struct Grant {
    home: EndpointId,
    binding: [u8; 24],
    devices: [DeviceIds; 2],
    expires: Instant,
    rate: usize,
}

impl Grant {
    /// Bytes per second per direction, including inner QUIC overhead.
    pub fn new(
        home: EndpointId,
        call_id: &str,
        generation: u64,
        devices: [DeviceIds; 2],
        expires: Instant,
        bytes_per_second: usize,
    ) -> Result<Self> {
        live(expires)?;
        if !(1..=MAX_RATE).contains(&bytes_per_second) {
            return Err(ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            home,
            binding: binding(call_id, generation)?,
            devices,
            expires,
            rate: bytes_per_second,
        })
    }
}

struct Entry {
    media: EndpointId,
    binding: [u8; 24],
    deadline: Instant,
    pending: Option<mpsc::Sender<Leg>>,
}
type Registry = Arc<Mutex<HashMap<EndpointId, Entry>>>;

/// Use one dedicated persistent key and one configured direct UDP socket per
/// approved home. Admission never takes an existing chat or media connection.
pub struct HomeListener {
    pub(super) endpoint: Endpoint,
    registry: Registry,
    _cancel: oneshot::Sender<()>,
}

impl HomeListener {
    pub async fn bind(socket: SocketAddr, key: SecretKey) -> Result<Self> {
        if socket.port() == 0 || socket.ip().is_loopback() || socket.ip().is_multicast() {
            return Err(ErrorKind::InvalidInput.into());
        }
        Ok(Self::start(endpoint(key, Some(socket)).await?))
    }

    /// Synthetic integration tests only. Never opens a routable socket.
    #[cfg(any(test, feature = "approved-home-loopback"))]
    pub async fn bind_loopback(key: SecretKey) -> Result<(Self, iroh::EndpointAddr)> {
        let ep = endpoint(key, Some(([127, 0, 0, 1], 0).into())).await?;
        let addr = ep.addr();
        Ok((Self::start(ep), addr))
    }

    fn start(endpoint: Endpoint) -> Self {
        let registry = Registry::default();
        let (cancel, dropped) = oneshot::channel();
        tokio::spawn(dispatch(endpoint.clone(), registry.clone(), dropped));
        Self {
            endpoint,
            registry,
            _cancel: cancel,
        }
    }

    pub fn id(&self) -> EndpointId {
        self.endpoint.id()
    }

    /// Install before disclosing admission to the devices. Immediately run
    /// or drop the slot. Dropping it removes both reservations.
    pub fn admit(&self, grant: Grant) -> Result<Slot> {
        live(grant.expires)?;
        if grant.home != self.id() {
            return Err(ErrorKind::PermissionDenied.into());
        }
        validate_ids(self.id(), grant.devices)?;
        if self.endpoint.is_closed() {
            return Err(ErrorKind::NotConnected.into());
        }
        let deadline = grant.expires.min(Instant::now() + SETUP);
        let (tx, rx) = mpsc::channel(2);
        let mut active = self.registry.lock().map_err(|_| ErrorKind::Other)?;
        if active.len() >= MAX_SLOTS * 2 {
            return Err(ErrorKind::WouldBlock.into());
        }
        if grant.devices.iter().any(|d| {
            active.contains_key(&d.leg)
                || active.contains_key(&d.media)
                || active
                    .values()
                    .any(|seat| seat.media == d.media || seat.media == d.leg)
        }) || active.values().any(|e| e.binding == grant.binding)
        {
            return Err(ErrorKind::AlreadyExists.into());
        }
        for device in grant.devices {
            active.insert(
                device.leg,
                Entry {
                    media: device.media,
                    binding: grant.binding,
                    deadline,
                    pending: Some(tx.clone()),
                },
            );
        }
        Ok(Slot {
            registry: self.registry.clone(),
            grant,
            rx,
            deadline,
        })
    }

    pub async fn close(&self) {
        self.endpoint.close().await;
    }
}

async fn dispatch(endpoint: Endpoint, registry: Registry, dropped: oneshot::Receiver<()>) {
    let mut tasks = JoinSet::new();
    tokio::pin!(dropped);
    loop {
        tokio::select! {
            biased;
            _ = &mut dropped => break,
            _ = tasks.join_next(), if !tasks.is_empty() => {},
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                if tasks.len() >= MAX_HANDSHAKES {
                    incoming.refuse();
                    continue;
                }
                let registry = registry.clone();
                tasks.spawn(async move {
                    let Ok(Ok(leg)) = timeout_at(Instant::now() + SETUP, incoming).await else { return };
                    if direct(&leg)
                        && let Ok(mut active) = registry.lock()
                        && let Some(entry) = active.get_mut(&leg.remote_id())
                        && Instant::now() < entry.deadline
                        && let Some(tx) = entry.pending.take()
                        && tx.try_send(Leg(leg.clone())).is_ok() {
                        return;
                    }
                    leg.close(1u32.into(), b"");
                });
            }
        }
    }
    tasks.shutdown().await;
    if let Ok(mut active) = registry.lock() {
        for entry in active.values_mut() {
            entry.pending = None;
        }
    }
    endpoint.close().await;
}

#[derive(Debug, PartialEq, Eq)]
pub enum Stop {
    Expired,
    Cancelled,
    Lost,
    Quota,
    Invalid,
}

pub struct Slot {
    registry: Registry,
    grant: Grant,
    rx: mpsc::Receiver<Leg>,
    deadline: Instant,
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut active) = self.registry.lock() {
            for device in self.grant.devices {
                active.remove(&device.leg);
            }
        }
    }
}

impl Slot {
    /// Revocation (including a dropped sender) interrupts setup and forwarding.
    pub async fn run(mut self, mut revoke: oneshot::Receiver<()>) -> Result<Stop> {
        tokio::select! {
            biased;
            _ = &mut revoke => Ok(Stop::Cancelled),
            _ = sleep_until(self.grant.expires) => Ok(Stop::Expired),
            result = self.serve() => result,
        }
    }

    async fn serve(&mut self) -> Result<Stop> {
        let legs = timeout_at(self.deadline, async {
            let a = self.rx.recv().await.ok_or(ErrorKind::NotConnected)?;
            let b = self.rx.recv().await.ok_or(ErrorKind::NotConnected)?;
            let legs = [a, b];
            let authenticate = async |leg: &Connection| {
                bind_call(leg, false, &self.grant.binding).await?;
                ready(leg).await
            };
            tokio::try_join!(authenticate(&legs[0]), authenticate(&legs[1]))?;
            Ok::<_, std::io::Error>(legs)
        })
        .await
        .map_err(|_| ErrorKind::TimedOut)??;
        let [a, b] = &legs;
        let rate = self.grant.rate;
        let mut budget = [rate; 2];
        let mut reset = Instant::now() + Duration::from_secs(1);
        loop {
            let (index, received) = tokio::select! {
                _ = a.closed() => return Ok(Stop::Lost),
                _ = b.closed() => return Ok(Stop::Lost),
                data = a.read_datagram() => (0, data),
                data = b.read_datagram() => (1, data),
            };
            let Ok(packet) = received else {
                return Ok(Stop::Lost);
            };
            #[cfg(test)]
            assert!(
                !packet
                    .windows(super::tests::CANARY.len())
                    .any(|w| w == super::tests::CANARY)
            );
            if packet.is_empty() || packet.len() > INNER_MTU {
                return Ok(Stop::Invalid);
            }
            let now = Instant::now();
            if now >= self.grant.expires {
                return Ok(Stop::Expired);
            }
            if now >= reset {
                budget = [rate; 2];
                reset = now + Duration::from_secs(1);
            }
            // Charge tiny packets too, bounding packet rate. Never buffer
            // media at the home or let a datagram select its own destination.
            let Some(left) = budget[index].checked_sub(packet.len().max(64)) else {
                return Ok(Stop::Quota);
            };
            budget[index] = left;
            let dst = &legs[1 - index];
            if dst.max_datagram_size().unwrap_or_default() < INNER_MTU
                || dst.send_datagram(packet).is_err()
            {
                return Ok(Stop::Lost);
            }
        }
    }
}
