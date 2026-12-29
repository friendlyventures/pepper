//! Grant bridge. Only the authenticated call controller may supply an approved
//! listener, its literal IPs and accepted peer keys. No network wait on the
//! control thread. A renewal can extend consent, never replace an identity.
use super::*;
use pepper_relays::voice::home::{Device, DeviceIds, HomeSession};
use std::{
    io,
    sync::{OnceLock, atomic::AtomicU8},
    time::Instant,
};
use tokio::time::sleep_until;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Peer {
    leg: String,
    media: String,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Op {
    Prepare {
        slot: u8,
        generation: u64,
        listener: String,
    },
    Allow {
        slot: u8,
        generation: u64,
        listener: String,
        peer: Peer,
        addresses: Vec<SocketAddr>,
        #[serde(rename = "ttlMs")]
        ttl_ms: u64,
    },
    Revoke {
        slot: u8,
        generation: u64,
    },
    Status,
}

#[derive(Default)]
struct Slot {
    generation: u64,
    pending: Option<Proposal>,
}

struct Proposal {
    listener: EndpointId,
    ids: DeviceIds,
    device: Option<Device>,
    lease: Option<Arc<Lease>>,
}

impl Drop for Proposal {
    fn drop(&mut self) {
        if let Some(lease) = &self.lease {
            lease.stop();
        }
    }
}

pub(super) struct Homes {
    slots: Mutex<[Slot; 2]>,
    pub(super) prepared: AtomicBool,
    pub(super) selected: AtomicU8,
}

pub(super) const NONE: u8 = u8::MAX;

impl Homes {
    pub(super) fn new() -> Self {
        Self {
            slots: Mutex::default(),
            prepared: AtomicBool::new(false),
            selected: AtomicU8::new(NONE),
        }
    }

    pub(super) fn leases(&self) -> [Option<Arc<Lease>>; 2] {
        if !self.prepared.load(SeqCst) {
            return [None, None];
        }
        let Ok(slots) = self.slots.lock() else {
            return [None, None];
        };
        slots.each_ref().map(|s| {
            s.pending
                .as_ref()?
                .lease
                .as_ref()
                .filter(|l| l.live())
                .cloned()
        })
    }

    fn status(&self) -> Option<u8> {
        match self.selected.load(SeqCst) {
            0 => Some(0),
            slot @ 1..=2
                if self.leases()[usize::from(slot - 1)]
                    .as_ref()
                    .is_some_and(|l| l.ready()) =>
            {
                Some(slot)
            }
            _ => None,
        }
    }
}

pub(super) struct Lease {
    pub(super) generation: u64,
    peer: DeviceIds,
    home: EndpointAddr,
    deadline: Mutex<Deadline>,
    changed: tokio::sync::Notify,
    cancel: CancellationToken,
    session: OnceLock<HomeSession>,
}

// iOS/Android suspension may pause the monotonic clock. Incoming calls
// also carry a suspension-aware wall deadline on each individual grant.
#[derive(Clone, Copy)]
struct Deadline {
    instant: Instant,
    wall: Option<u64>,
}
impl Deadline {
    fn live(self) -> bool {
        Instant::now() < self.instant
            && self.wall.is_none_or(|limit| super::ring::unix_ms() < limit)
    }
}

impl Lease {
    fn live(&self) -> bool {
        self.deadline
            .lock()
            .is_ok_and(|d| d.live() && !self.cancel.is_cancelled())
    }

    pub(super) fn ready(&self) -> bool {
        self.session.get().is_some() && self.live()
    }

    pub(super) fn stop(&self) {
        // Serialize revocation against the final consent check and datagram enqueue.
        let _guard = self.deadline.lock();
        self.cancel.cancel();
    }

    pub(super) fn send(&self, data: &[u8]) -> io::Result<()> {
        let until = self.deadline.lock().map_err(|_| io::ErrorKind::Other)?;
        if !until.live() || self.cancel.is_cancelled() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.session
            .get()
            .ok_or(io::ErrorKind::NotConnected)?
            .send(data)
    }

    pub(super) async fn recv(&self) -> io::Result<Vec<u8>> {
        let session = self.session.get().ok_or(io::ErrorKind::NotConnected)?;
        let data = session.recv().await?;
        if !self.live() {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(data)
    }

    async fn expired(&self) {
        loop {
            let Ok(deadline) = self.deadline.lock().map(|d| *d) else {
                return;
            };
            if !deadline.live() {
                if self.live() {
                    continue;
                }
                return;
            }
            // A refreshed consent lease can also be shorter.
            tokio::select! {
                _ = sleep_until(deadline.instant.into()) => {},
                _ = self.changed.notified() => {},
            }
        }
    }

    async fn run(self: Arc<Self>, device: Device) {
        #[cfg(test)]
        let dial = device.connect_loopback(self.home.id, self.home.clone(), self.peer);
        #[cfg(not(test))]
        let dial = device.connect(self.home.id, self.home.clone(), self.peer);
        tokio::select! {
            biased;
            _=self.cancel.cancelled()=>{},
            _=self.expired()=>{},
            _=async {
                if let Ok(session)=dial.await {
                    let _=self.session.set(session);
                    std::future::pending::<()>().await;
                }
            }=>{}
        }
        self.stop();
        if let Some(session) = self.session.get() {
            session.close().await;
        }
    }
}

fn index(slot: u8) -> Option<usize> {
    match slot {
        1 | 2 => Some(usize::from(slot - 1)),
        _ => None,
    }
}

const OK: &str = r#"{"ok":true}"#;

/// Call from a control worker. Serialize prepare/allow/revoke per slot.
/// Direct retry preparation and observation may wait for a socket or a
/// response. Never block audio, lease renewals or hangup on these calls. Use
/// the verified listener from local provisioning, never a peer-supplied URL.
pub fn home(handle: u64, json: &str) -> Option<String> {
    if json.len() > 4096 {
        return None;
    }
    let call = lookup(handle)?;
    if call.ring.is_some() || call.cancel.is_cancelled() {
        return None;
    }
    dispatch(&call, json)
}

pub(super) fn dispatch(call: &Arc<Call>, json: &str) -> Option<String> {
    if call.cancel.is_cancelled() || json.len() > 4096 {
        return None;
    }
    let homes = &call.homes;
    let Ok(request) = serde_json::from_str::<Op>(json) else {
        return super::retry::control(call, json);
    };
    if matches!(request, Op::Status) {
        return Some(
            serde_json::json!({"route":homes.status(),"direct":call.retry.status(),"retry":1})
                .to_string(),
        );
    }
    if !call.offered.load(SeqCst) {
        return None;
    }
    let mut slots = homes.slots.lock().ok()?;
    match request {
        Op::Prepare {
            slot,
            generation,
            listener,
        } => {
            let entry = &mut slots[index(slot)?];
            let listener = endpoint_id(&listener)?;
            if generation > entry.generation {
                let device =
                    Device::new(&call.id, generation, call.role, call.expires.into()).ok()?;
                entry.generation = generation;
                entry.pending = Some(Proposal {
                    listener,
                    ids: device.ids(),
                    device: Some(device),
                    lease: None,
                });
                homes.prepared.store(true, SeqCst);
            }
            let proposal = entry.pending.as_ref()?;
            if generation != entry.generation
                || listener != proposal.listener
                || proposal.lease.as_ref().is_some_and(|l| !l.live())
            {
                return None;
            }
            let ids = proposal.ids;
            Some(
                serde_json::json!({"leg":ids.leg.to_string(),"media":ids.media.to_string()})
                    .to_string(),
            )
        }
        Op::Allow {
            slot,
            generation,
            listener,
            peer,
            addresses,
            ttl_ms,
        } => {
            let entry = &mut slots[index(slot)?];
            let p = entry.pending.as_mut()?;
            if generation != entry.generation
                || endpoint_id(&listener)? != p.listener
                || !(1..=15000).contains(&ttl_ms)
                || !(1..=8).contains(&addresses.len())
            {
                return None;
            }
            let peer = DeviceIds {
                leg: endpoint_id(&peer.leg)?,
                media: endpoint_id(&peer.media)?,
            };
            let ids = [p.listener, p.ids.leg, p.ids.media, peer.leg, peer.media];
            if ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id)) {
                return None;
            }
            let mut home = EndpointAddr::new(p.listener);
            for addr in addresses {
                if addr.port() == 0
                    || addr.ip().is_loopback() != cfg!(test)
                    || addr.ip().is_unspecified()
                    || addr.ip().is_multicast()
                {
                    return None;
                }
                home = home.with_ip_addr(addr);
            }
            let until = Deadline {
                instant: (Instant::now() + Duration::from_millis(ttl_ms)).min(call.expires),
                wall: call
                    .ring
                    .as_ref()
                    .map(|_| super::ring::unix_ms().saturating_add(ttl_ms)),
            };
            if let Some(lease) = &p.lease {
                let mut deadline = lease.deadline.lock().ok()?;
                if lease.cancel.is_cancelled()
                    || !deadline.live()
                    || lease.peer != peer
                    || lease.home != home
                {
                    return None;
                }
                *deadline = until;
                lease.changed.notify_one();
            } else {
                let rt = RUNTIME.as_ref().ok()?;
                let device = p.device.take()?;
                let lease = Arc::new(Lease {
                    generation,
                    peer,
                    home,
                    deadline: Mutex::new(until),
                    changed: tokio::sync::Notify::new(),
                    cancel: call.cancel.child_token(),
                    session: OnceLock::new(),
                });
                p.lease = Some(lease.clone());
                rt.spawn(lease.run(device));
            }
            Some(OK.to_owned())
        }
        Op::Revoke { slot, generation } => {
            let entry = &mut slots[index(slot)?];
            if generation == 0 || generation != entry.generation {
                return None;
            }
            entry.pending = None;
            Some(OK.to_owned())
        }
        Op::Status => unreachable!(),
    }
}

/// # Safety
/// Supply a valid nul-terminated control request from authenticated signaling.
/// Release any non-null JSON response with pepper_iroh_free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_home(handle: u64, json: *const c_char) -> *mut c_char {
    catch_unwind(|| {
        if json.is_null() {
            return None;
        }
        let value = unsafe { CStr::from_ptr(json) }.to_str().ok()?;
        Some(CString::new(home(handle, value)?).ok()?.into_raw())
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null_mut())
}
