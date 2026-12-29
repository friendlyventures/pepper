//! One device in an authenticated, at-most-three-person voice mesh.
//! Signaling supplies a fresh edge UUID and accepted peer offer. Each edge
//! owns its own direct-only endpoint, encoder, decoder and jitter queue.
//! These Calls are never registered as 1:1 handles. In particular there is
//! no entry point for forwarding, home routes, retry generations or video.
use super::*;
use std::{collections::HashSet, sync::RwLock, time::Instant};

mod ffi;
pub use ffi::*;

#[cfg(test)]
mod tests;

static GROUP: RwLock<Option<Member>> = RwLock::new(None);
const PENDING: Duration = Duration::from_secs(30);
// Never recycle an identifier in a live group. Bound the tombstones too.
const MAX_ATTEMPTS: usize = 64;

struct Member {
    handle: u64,
    expires: Instant,
    muted: bool,
    seen: HashSet<String>,
    slots: [Option<Leg>; 2],
}

struct Leg {
    call: Arc<Call>,
    peer: Option<EndpointId>,
    deadline: Instant,
}

impl Leg {
    fn admitted(&self) -> bool {
        !self.call.audio.pending.load(SeqCst)
    }

    fn live(&self) -> bool {
        self.call.alive.load(SeqCst)
            && !self.call.cancel.is_cancelled()
            && (self.admitted() || Instant::now() < self.deadline)
    }
}

impl Drop for Leg {
    fn drop(&mut self) {
        self.call.cancel.cancel();
        self.call.audio.mute(true);
    }
}

impl Member {
    fn leg(&self, slot: u8, id: &str) -> Option<&Leg> {
        self.slots[index(slot)?]
            .as_ref()
            .filter(|l| l.call.id == id)
    }

    fn approved(&self) -> impl Iterator<Item = &Leg> {
        self.slots
            .iter()
            .flatten()
            .filter(|l| l.admitted() && l.live())
    }
}

fn index(slot: u8) -> Option<usize> {
    (1..=2).contains(&slot).then(|| usize::from(slot - 1))
}

pub(super) fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            14 => b == b'4',
            19 => matches!(b, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(b, b'0'..=b'9' | b'a'..=b'f'),
        })
}

fn member(group: &Option<Member>, handle: u64) -> Option<&Member> {
    group
        .as_ref()
        .filter(|m| m.handle == handle && Instant::now() < m.expires)
}

fn member_mut(group: &mut Option<Member>, handle: u64) -> Option<&mut Member> {
    group
        .as_mut()
        .filter(|m| m.handle == handle && Instant::now() < m.expires)
}

// Always take CALLS before GROUP for device reservation. No network work or
// runtime operations under either lock. Audio callbacks only try GROUP.
pub(super) fn active() -> bool {
    GROUP.read().map_or(true, |m| m.is_some())
}

pub fn create() -> Option<u64> {
    let calls = CALLS.lock().ok()?;
    if !calls.is_empty() || super::ring::active() {
        return None;
    }
    let mut group = GROUP.write().ok()?;
    if group.is_some() {
        return None;
    }
    let handle = NEXT.fetch_add(1, SeqCst);
    *group = Some(Member {
        handle,
        expires: Instant::now() + LIFETIME,
        muted: false,
        seen: HashSet::new(),
        slots: [None, None],
    });
    Some(handle)
}

/// Reserve slot 1 or 2 for one server-assigned canonical UUIDv4. Run on a
/// control worker only. A failed or expired attempt requires a new UUID.
pub fn offer(handle: u64, slot: u8, id: &str, caller: bool) -> Option<String> {
    let i = index(slot)?;
    if !uuid(id) {
        return None;
    }
    let runtime = RUNTIME.as_ref().ok()?;
    let mut call = Call::new(id, caller);
    call.audio.pending.store(true, SeqCst);
    call.audio.mute(true);
    let deadline = Instant::now() + PENDING;
    let call = {
        let mut group = GROUP.write().ok()?;
        let m = member_mut(&mut group, handle)?;
        if m.slots[i].is_some() || m.seen.len() >= MAX_ATTEMPTS || !m.seen.insert(id.to_owned()) {
            return None;
        }
        call.expires = m.expires;
        let call = Arc::new(call);
        m.slots[i] = Some(Leg {
            call: call.clone(),
            peer: None,
            deadline,
        });
        call
    };
    let cancel = call.cancel.clone();
    let edge = id.to_owned();
    runtime.spawn(async move {
        tokio::select! {
            _ = cancel.cancelled() => {}
            _ = tokio::time::sleep_until(deadline.into()) => {
                if let Ok(mut group) = GROUP.write()
                    && let Some(m) = member_mut(&mut group,handle)
                    && m.leg(slot,&edge).is_some_and(|l| !l.admitted()) {
                    m.slots[i] = None;
                }
            }
        }
    });
    let result = runtime.block_on(async {
        tokio::select! {
            biased;
            _ = call.cancel.cancelled() => None,
            offer = timeout(Duration::from_secs(3),call.offer()) => offer.ok().flatten(),
        }
    });
    if result.is_none() || call.cancel.is_cancelled() {
        revoke(handle, slot, id);
        return None;
    }
    result
}

/// Connect on a worker using only the accepted device's authenticated offer.
/// The codec exchanges silence for liveness until the controller admits it.
pub fn connect(handle: u64, slot: u8, id: &str, remote: &str) -> bool {
    let Some((peer, _)) = Offer::parse(remote.as_bytes()) else {
        return false;
    };
    let Ok(runtime) = RUNTIME.as_ref() else {
        return false;
    };
    let call = {
        let Ok(mut group) = GROUP.write() else {
            return false;
        };
        let Some(m) = member_mut(&mut group, handle) else {
            return false;
        };
        if m.slots.iter().flatten().any(|l| l.peer == Some(peer)) {
            return false;
        }
        let Some(i) = index(slot) else { return false };
        let Some(l) = &mut m.slots[i] else {
            return false;
        };
        if l.call.id != id
            || l.peer.is_some()
            || Instant::now() >= l.deadline
            || !l.call.endpoint.try_lock().is_ok_and(|ep| ep.is_some())
        {
            return false;
        }
        l.peer = Some(peer);
        l.call.clone()
    };
    let connected = runtime.block_on(async {
        tokio::select! {
            biased;
            _ = call.cancel.cancelled() => false,
            ready = call.connect(remote.as_bytes(),false) => ready.is_some() && !call.cancel.is_cancelled(),
        }
    });
    if !connected {
        revoke(handle, slot, id);
    }
    connected
}

/// The controller may call this only after unanimous confirmation of all
/// new authenticated edges. Match the complete local roster atomically.
/// A previously admitted edge is never reset during a join or a failed vote.
pub fn admit(handle: u64, first: Option<&str>, second: Option<&str>) -> bool {
    if first.is_none() && second.is_none() {
        return false;
    }
    let Ok(mut group) = GROUP.write() else {
        return false;
    };
    let Some(m) = member_mut(&mut group, handle) else {
        return false;
    };
    for (leg, expected) in m.slots.iter().zip([first, second]) {
        match (leg, expected) {
            (Some(l), Some(id)) if l.call.id == id && l.live() => {}
            (None, None) => {}
            _ => return false,
        }
    }
    for l in m.slots.iter().flatten().filter(|l| !l.admitted()) {
        l.call.audio.mute(m.muted);
        l.call.audio.pending.store(false, SeqCst);
    }
    true
}

/// Direct liveness, independent of admission.
pub fn alive(handle: u64, slot: u8, id: &str) -> bool {
    let Ok(group) = GROUP.read() else {
        return false;
    };
    member(&group, handle)
        .and_then(|m| m.leg(slot, id))
        .is_some_and(Leg::live)
}

/// Cancel an exact edge even during offer or connect. A stale operation
/// cannot remove a replacement. An admitted sibling stays live.
pub fn revoke(handle: u64, slot: u8, id: &str) -> bool {
    let Ok(mut group) = GROUP.write() else {
        return false;
    };
    let Some(m) = member_mut(&mut group, handle) else {
        return false;
    };
    let Some(i) = index(slot) else { return false };
    if m.leg(slot, id).is_none() {
        return false;
    }
    m.slots[i] = None;
    true
}

pub fn mute(handle: u64, muted: bool) -> bool {
    let Ok(mut group) = GROUP.write() else {
        return false;
    };
    let Some(m) = member_mut(&mut group, handle) else {
        return false;
    };
    m.muted = muted;
    for l in m.slots.iter().flatten().filter(|l| l.admitted()) {
        l.call.audio.mute(muted);
    }
    true
}

/// Only the local microphone can feed these encoders. Drop on contention.
pub fn capture(handle: u64, input: &[i16; SAMPLES]) -> bool {
    let Ok(group) = GROUP.try_read() else {
        return false;
    };
    let Some(m) = member(&group, handle) else {
        return false;
    };
    if m.muted {
        return false;
    }
    let mut sent = false;
    for l in m.approved() {
        l.call.audio.capture(input);
        sent = true;
    }
    sent
}

fn mix(output: &mut Frame, samples: Frame) {
    for (a, b) in output.iter_mut().zip(samples) {
        *a = a.saturating_add(b);
    }
}

/// Mix only the remote legs. Return None for device silence. This result
/// is exclusively for the local output device, never another encoder.
pub fn playout(handle: u64) -> Option<[i16; SAMPLES]> {
    let group = GROUP.try_read().ok()?;
    let m = member(&group, handle)?;
    let mut frames = m.approved().filter_map(|l| l.call.audio.playout());
    let mut output = frames.next()?;
    if let Some(other) = frames.next() {
        mix(&mut output, other);
    }
    Some(output)
}

pub fn close(handle: u64) {
    if let Ok(mut group) = GROUP.write()
        && group.as_ref().is_some_and(|m| m.handle == handle)
    {
        *group = None;
    }
}
