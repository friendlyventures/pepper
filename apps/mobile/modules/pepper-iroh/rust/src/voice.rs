//! Native audio bridge. Offer, probe and connect operations run on control workers. Never
//! share this endpoint, its candidates or its call-scoped handles across users.
mod discovery;
pub mod group;
pub mod ring;
pub use discovery::{confirm, pepper_voice_confirm, pepper_voice_probe, probe};
mod home;
pub use home::{home, pepper_voice_home};
mod media;
mod retry;
mod routes;
mod visual;
pub use visual::{
    Metadata, pepper_voice_video, pepper_voice_video_read, pepper_voice_video_send, video,
    video_read, video_send,
};
#[cfg(test)]
mod tests;

use crate::RUNTIME;
use iroh::{EndpointAddr, EndpointId};
use media::{Audio, Codec, Frame, SAMPLES};
use pepper_relays::voice::{Role, VoiceEndpoint, observation::Proof};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    ffi::{CStr, CString, c_char},
    net::SocketAddr,
    panic::catch_unwind,
    ptr,
    sync::{
        Arc, LazyLock, Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
    },
    time::Duration,
};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

// Includes socket bind and the bounded 3.6s same-socket discovery window.
const OFFER_WAIT: Duration = Duration::from_millis(4500);
const LIFETIME: Duration = Duration::from_secs(12 * 3600);
static NEXT: AtomicU64 = AtomicU64::new(1);
// Direct, group and system call admission must stay mutually exclusive.
static CALLS: LazyLock<RwLock<HashMap<u64, Arc<Call>>>> = LazyLock::new(RwLock::default);

struct Prepared {
    socket: VoiceEndpoint,
    proof: Option<Proof>,
}

struct Call {
    id: String,
    role: Role,
    offered: AtomicBool,
    ring: Option<Arc<ring::Gate>>,
    upgradable: bool,
    visual: std::sync::OnceLock<visual::Visual>,
    endpoint: Mutex<Option<Prepared>>,
    cancel: CancellationToken,
    alive: AtomicBool,
    audio: Audio,
    homes: home::Homes,
    retry: retry::Retry,
    expires: std::time::Instant,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Offer {
    id: String,
    ips: Vec<SocketAddr>,
}

fn endpoint_id(raw: &str) -> Option<EndpointId> {
    if raw.len() != 64 {
        return None;
    }
    let id = raw.parse::<EndpointId>().ok()?;
    (id.to_string() == raw).then_some(id)
}

impl Offer {
    fn encode(addr: &EndpointAddr) -> Option<String> {
        let ips: Vec<_> = addr.ip_addrs().copied().collect();
        if ips.is_empty() {
            return None;
        }
        serde_json::to_string(&Self {
            id: addr.id.to_string(),
            ips,
        })
        .ok()
    }

    // The signaling layer authenticates this peer identity after acceptance.
    // Only literal IP candidates are parsed; the transport checks each IP
    // and pins the QUIC peer to this ID independent of the dialed address.
    fn parse(raw: &[u8]) -> Option<(EndpointId, EndpointAddr)> {
        Self::parse_limited(raw, 8)
    }

    fn parse_limited(raw: &[u8], limit: usize) -> Option<(EndpointId, EndpointAddr)> {
        if raw.len() > 1024 {
            return None;
        }
        let offer: Self = serde_json::from_slice(raw).ok()?;
        offer.address(limit)
    }

    fn address(self, limit: usize) -> Option<(EndpointId, EndpointAddr)> {
        let offer = self;
        if !(1..=limit).contains(&offer.ips.len()) {
            return None;
        }
        let peer = endpoint_id(&offer.id)?;
        let mut addr = EndpointAddr::new(peer);
        for ip in offer.ips {
            addr = addr.with_ip_addr(ip);
        }
        Some((peer, addr))
    }
}

impl Call {
    fn new(id: &str, caller: bool) -> Self {
        Self {
            id: id.to_owned(),
            role: if caller { Role::Caller } else { Role::Answerer },
            offered: AtomicBool::new(false),
            ring: None,
            upgradable: false,
            visual: Default::default(),
            endpoint: Mutex::new(None),
            cancel: CancellationToken::new(),
            alive: AtomicBool::new(false),
            audio: Audio::new(),
            homes: home::Homes::new(),
            retry: retry::Retry::default(),
            expires: std::time::Instant::now() + LIFETIME,
        }
    }

    async fn offer(&self) -> Option<String> {
        {
            // Freeze the negotiated endpoint capabilities before binding.
            let _guard = self.endpoint.lock().ok()?;
            if self.offered.swap(true, SeqCst) {
                return None;
            }
        }
        let (socket, json) = self.bind(1).await?;
        *self.endpoint.lock().ok()? = Some(socket);
        Some(json)
    }

    async fn bind(&self, generation: u64) -> Option<(Prepared, String)> {
        let lifetime = self
            .expires
            .checked_duration_since(std::time::Instant::now())?;
        // A 1:1 audio call can gain a foreground video owner after answer.
        // Reserve stream windows at bind, but no inbound frame credit or
        // media handshake until both owners opt in. Groups stay audio only.
        let capable = self.upgradable || self.ring.is_some() || self.visual.get().is_some();
        let endpoint = match (capable, cfg!(test)) {
            (false, false) => VoiceEndpoint::bind(&self.id, generation, lifetime).await,
            (false, true) => VoiceEndpoint::bind_loopback(&self.id, generation, lifetime).await,
            (true, false) => VoiceEndpoint::bind_video(&self.id, generation, lifetime).await,
            (true, true) => {
                VoiceEndpoint::bind_video_loopback(&self.id, generation, lifetime).await
            }
        }
        .ok()?;
        while endpoint.addr().addrs.is_empty() {
            sleep(Duration::from_millis(25)).await;
        }
        // Groups reach this point only for an authorized pair of joined
        // devices. Each pair discovers on its own direct-only media socket.
        let endpoint = endpoint.discover(&pepper_relays::Relays::default()).await;
        let json = Offer::encode(&endpoint.addr())?;

        Some((
            Prepared {
                socket: endpoint,
                proof: None,
            },
            json,
        ))
    }

    async fn connect(self: &Arc<Self>, raw: &[u8], allow_probe: bool) -> Option<()> {
        let (peer, addr) = Offer::parse(raw)?;
        // Drop any unconsumed observer proof before starting media.
        let endpoint = self.endpoint.lock().ok()?.take()?.socket;
        let role = self.role;
        let direct = async move {
            if allow_probe || endpoint.has_verified_observation() {
                endpoint.connect_observed(role, peer, addr).await
            } else {
                endpoint.connect(role, peer, addr).await
            }
        };
        let codec = Codec::new().ok()?;
        let call = Arc::clone(self);
        let (ready, rx) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            codec.run(&call, direct, ready).await;
            call.homes.selected.store(home::NONE, SeqCst);
            call.alive.store(false, SeqCst);
            call.cancel.cancel();
            call.retry.stop();
        });
        rx.await.ok()
    }
}

fn lookup(handle: u64) -> Option<Arc<Call>> {
    CALLS.read().ok()?.get(&handle).cloned()
}

// Audio and picture lookups may overlap. Never wait on admission or teardown.
fn ready(handle: u64) -> Option<Arc<Call>> {
    let call = CALLS.try_read().ok()?.get(&handle).cloned()?;
    (call.alive.load(SeqCst) && call.ring.as_ref().is_none_or(|gate| gate.audio_allowed()))
        .then_some(call)
}

/// Allocate a call handle. Always close it, including after failed setup.
pub fn create(id: &str, caller: bool) -> Option<u64> {
    if !matches!(id.len(), 32 | 36) {
        return None;
    }
    let mut calls = CALLS.write().ok()?;
    if calls.len() >= 4 || group::active() || ring::active() {
        return None;
    }
    let handle = NEXT.fetch_add(1, SeqCst);
    let mut call = Call::new(id, caller);
    call.upgradable = true;
    calls.insert(handle, Arc::new(call));
    Some(handle)
}

/// Call on a blocking worker only. Share the result via accepted signaling.
pub fn offer(handle: u64) -> Option<String> {
    let call = lookup(handle)?;
    let json = RUNTIME.as_ref().ok()?.block_on(async {
        tokio::select! {
            biased;
            _ = call.cancel.cancelled() => None,
            result = timeout(OFFER_WAIT, call.offer()) => result.ok().flatten(),
        }
    })?;
    (!call.cancel.is_cancelled()).then_some(json)
}

/// Supply the remote offer from the accepted peer on a blocking worker only.
pub fn connect(handle: u64, remote: &str) -> bool {
    establish(handle, remote, false)
}

/// Keep the full peer offer for direct setup. Only our own authenticated
/// observation allows a concurrent WAN probe. Without it, use ordinary setup.
pub fn connect_observed(handle: u64, remote: &str) -> bool {
    establish(handle, remote, true)
}

fn establish(handle: u64, remote: &str, allow_probe: bool) -> bool {
    let Some(call) = lookup(handle) else {
        return false;
    };
    let Ok(runtime) = RUNTIME.as_ref() else {
        return false;
    };
    runtime.block_on(async {
        tokio::select! {
            biased;
            _ = call.cancel.cancelled() => false,
            result = call.connect(remote.as_bytes(), allow_probe) => result.is_some() && !call.cancel.is_cancelled(),
        }
    })
}

/// Submit 20 ms of 48 kHz mono PCM. Drop on contention.
pub fn capture(handle: u64, samples: &[i16; SAMPLES]) -> bool {
    let Some(call) = ready(handle) else {
        return false;
    };
    call.audio.capture(samples);
    true
}

/// Consume 20 ms of 48 kHz mono PCM. Supply silence on None.
pub fn playout(handle: u64) -> Option<[i16; SAMPLES]> {
    ready(handle)?.audio.playout()
}

pub fn alive(handle: u64) -> bool {
    lookup(handle).is_some_and(|call| call.alive.load(SeqCst))
}

pub fn mute(handle: u64, muted: bool) -> bool {
    let Some(call) = lookup(handle) else {
        return false;
    };
    if call.ring.is_some() {
        return false;
    }
    call.audio.mute(muted);
    true
}

/// Interrupt pending setup and stop capture/playout on this handle.
pub fn close(handle: u64) {
    let call = CALLS
        .write()
        .ok()
        .and_then(|mut calls| calls.remove(&handle));
    if let Some(call) = call {
        call.alive.store(false, SeqCst);
        call.cancel.cancel();
    }
}

/// # Safety
/// Pass a valid, nul-terminated UUID string. Close every nonzero handle.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_create(id: *const c_char, caller: bool) -> u64 {
    catch_unwind(|| {
        if id.is_null() {
            return None;
        }
        create(unsafe { CStr::from_ptr(id) }.to_str().ok()?, caller)
    })
    .ok()
    .flatten()
    .unwrap_or(0)
}

/// Call on a worker thread. Release a non-null result with pepper_iroh_free.
#[unsafe(no_mangle)]
pub extern "C" fn pepper_voice_offer(handle: u64) -> *mut c_char {
    catch_unwind(|| Some(CString::new(offer(handle)?).ok()?.into_raw()))
        .ok()
        .flatten()
        .unwrap_or(ptr::null_mut())
}

/// # Safety
/// On a worker thread, supply the nul-terminated offer from authenticated
/// signaling for the accepted peer, matching this call ID and generation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_connect(handle: u64, remote: *const c_char) -> bool {
    catch_unwind(|| {
        !remote.is_null()
            && unsafe { CStr::from_ptr(remote) }
                .to_str()
                .is_ok_and(|s| connect(handle, s))
    })
    .unwrap_or(false)
}

/// # Safety
/// On a worker, supply a valid nul-terminated peer offer from authenticated
/// signaling for this accepted peer, call ID and generation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_connect_observed(handle: u64, remote: *const c_char) -> bool {
    catch_unwind(|| {
        !remote.is_null()
            && unsafe { CStr::from_ptr(remote) }
                .to_str()
                .is_ok_and(|s| connect_observed(handle, s))
    })
    .unwrap_or(false)
}

/// # Safety
/// samples must point to count readable i16 samples for this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_capture(
    handle: u64,
    samples: *const i16,
    count: usize,
) -> bool {
    catch_unwind(|| {
        !samples.is_null()
            && count == SAMPLES
            && capture(handle, unsafe { &*samples.cast::<Frame>() })
    })
    .unwrap_or(false)
}

/// # Safety
/// samples must point to count writable i16 samples. Supply silence on false.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pepper_voice_playout(
    handle: u64,
    samples: *mut i16,
    count: usize,
) -> bool {
    catch_unwind(|| {
        if samples.is_null() || count != SAMPLES {
            return false;
        }
        let Some(frame) = playout(handle) else {
            return false;
        };
        unsafe {
            samples.cast::<Frame>().write(frame);
        }
        true
    })
    .unwrap_or(false)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_voice_alive(handle: u64) -> bool {
    alive(handle)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_voice_mute(handle: u64, muted: bool) -> bool {
    mute(handle, muted)
}

#[unsafe(no_mangle)]
pub extern "C" fn pepper_voice_close(handle: u64) {
    close(handle)
}
