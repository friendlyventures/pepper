//! Incoming voice only. The platform opts in by supplying a scoped credential
//! from device storage and an opaque, expiring event. No mailbox or JS runtime.
//! Control uses the paired node. Audio uses direct IP sockets to the other device or an approved private home.
use super::*;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Notify;

mod ffi;
mod worker;
pub use ffi::*;
use worker::Owner;
#[cfg(test)]
mod tests;

const RING_MS: u64 = 30_000;
const CLOCK_SKEW_MS: u64 = 5_000;
const LEASE_MS: u64 = 45_000;
static CURRENT: Mutex<Option<Arc<Session>>> = Mutex::new(None);
// CURRENT owns the only live invitation. Old best-effort declines/ends
// have a separate bounded budget so they cannot silence a rapid redial.
static TERMINALS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

pub(super) fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u64::MAX, |d| d.as_millis() as u64)
}

// Use both clocks so suspension cannot extend a lease, nor can a wall-clock
// adjustment alone extend it. Check on the media worker and in callbacks too.
pub(super) struct Gate {
    start: Instant,
    wall: u64,
    expires: AtomicU64,
    activated: AtomicBool,
    stop: CancellationToken,
}

impl Gate {
    fn now(&self) -> u64 {
        self.wall
            .saturating_add(self.start.elapsed().as_millis() as u64)
            .max(unix_ms())
    }
    pub(super) fn valid(&self) -> bool {
        !self.stop.is_cancelled() && self.now() < self.expires.load(SeqCst)
    }
    pub(super) fn audio_allowed(&self) -> bool {
        self.activated.load(SeqCst) && self.valid()
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Resolving,
    Ringing,
    Answering,
    Connecting,
    Connected,
    Reconnecting,
    Ended,
}

#[derive(Clone, Copy, PartialEq)]
enum Decision {
    Wait,
    Answer,
    Decline,
}

struct State {
    phase: Phase,
    id: Option<String>,
    peer: Option<String>,
    video: bool,
    decision: Decision,
    voice: Option<(u64, Arc<Call>)>,
}

struct Session {
    original: u64,
    handle: u64,
    gate: Arc<Gate>,
    state: Mutex<State>,
    wake: Notify,
    presented: Notify,
}

impl Session {
    fn decide(&self, decision: Decision) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        if !self.gate.valid()
            || state.decision != Decision::Wait
            || !matches!(state.phase, Phase::Resolving | Phase::Ringing)
        {
            return false;
        }
        state.decision = decision;
        if decision == Decision::Decline {
            state.phase = Phase::Ended;
            self.gate.stop.cancel();
        } else {
            state.phase = Phase::Answering;
            self.wake.notify_one();
        }
        true
    }

    fn finish(&self) {
        self.gate.stop.cancel();
        self.gate.activated.store(false, SeqCst);
        if let Ok(mut state) = self.state.lock() {
            state.phase = Phase::Ended;
            if let Some((handle, _)) = state.voice.take() {
                super::close(handle);
            }
        }
    }

    // Reserve the public pump handle only after the authoritative winner
    // response. It cannot be used to activate a home route or unmute directly.
    fn install(&self, id: &str) -> Option<(u64, Arc<Call>)> {
        let mut state = self.state.lock().ok()?;
        let mut calls = CALLS.write().ok()?;
        if !self.gate.valid() || !calls.is_empty() || state.phase != Phase::Answering {
            return None;
        }
        let mut call = Call::new(id, false);
        call.audio.mute(true);
        call.ring = Some(self.gate.clone());
        let voice = Arc::new(call);
        let handle = NEXT.fetch_add(1, SeqCst);
        calls.insert(handle, voice.clone());
        state.voice = Some((handle, voice.clone()));
        state.phase = Phase::Connecting;
        Some((handle, voice))
    }
}

pub(super) fn active() -> bool {
    CURRENT.lock().map_or(true, |c| {
        c.as_ref().is_some_and(|s| !s.gate.stop.is_cancelled())
    })
}

fn session(handle: u64) -> Option<Arc<Session>> {
    CURRENT
        .lock()
        .ok()?
        .as_ref()
        .filter(|s| s.handle == handle)
        .cloned()
}

/// Called only after platform opt-in and secure retrieval of the per-device
/// credential. No node request is made for invalid or expired push payloads.
pub fn open(paired: &str, credential: &str, event: &str, expires_at_ms: u64) -> Option<u64> {
    let owner = Owner::new(paired, credential, event)?;
    start(owner, expires_at_ms)
}

fn start(owner: Owner, expires: u64) -> Option<u64> {
    let now = unix_ms();
    // A fresh push can arrive before the device clock reaches the node's
    // start time. Keep the original expiry for exact authenticated matching,
    // but grant at most 30s locally, including across subsequent syncs.
    if !(1..=RING_MS + CLOCK_SKEW_MS).contains(&expires.checked_sub(now)?) {
        return None;
    }
    let runtime = RUNTIME.as_ref().ok()?;
    let handle = NEXT.fetch_add(1, SeqCst);
    let s = Arc::new(Session {
        original: expires,
        handle,
        gate: Arc::new(Gate {
            start: Instant::now(),
            wall: now,
            expires: AtomicU64::new(expires.min(now.saturating_add(RING_MS))),
            activated: AtomicBool::new(false),
            stop: CancellationToken::new(),
        }),
        state: Mutex::new(State {
            phase: Phase::Resolving,
            id: None,
            peer: None,
            video: false,
            decision: Decision::Wait,
            voice: None,
        }),
        wake: Notify::new(),
        presented: Notify::new(),
    });
    {
        let calls = CALLS.write().ok()?;
        if !calls.is_empty() || group::active() {
            return None;
        }
        let mut current = CURRENT.lock().ok()?;
        // Ended sessions remain inspectable until platform close or the next
        // invitation. Cancellation is final, and CALLS above guards the pump.
        if current
            .as_ref()
            .is_some_and(|s| !s.gate.stop.is_cancelled())
        {
            return None;
        }
        *current = Some(s.clone());
    }
    runtime.spawn(owner.run(s));
    Some(handle)
}

pub fn status(handle: u64) -> Option<String> {
    let s = session(handle)?;
    if !s.gate.valid() {
        s.finish();
    }
    let state = s.state.lock().ok()?;
    Some(
        serde_json::json!({
            "state": state.phase,
            "callId": state.id,
            "peer": state.peer,
            "video": state.video,
            "expiresAt": s.gate.expires.load(SeqCst)
        })
        .to_string(),
    )
}

// Platform proof means CallKit accepted this incoming call or Android
// observed this ticket's posted notification. An open handle is not proof.
fn presented(handle: u64) -> bool {
    let Some(s) = session(handle) else {
        return false;
    };
    let Ok(state) = s.state.lock() else {
        return false;
    };
    if !s.gate.valid() || state.phase != Phase::Ringing || state.decision != Decision::Wait {
        return false;
    }
    s.presented.notify_one();
    true
}

/// Explicit OS answer. Even an early answer waits for authenticated resolution.
pub fn answer(handle: u64) -> bool {
    session(handle).is_some_and(|s| s.decide(Decision::Answer))
}

pub fn decline(handle: u64) -> bool {
    session(handle).is_some_and(|s| s.decide(Decision::Decline))
}

/// Borrow an audio pump handle after OS activation, or deactivate and mute.
/// An authenticated foreground owner can separately opt in to visuals.
/// Use ring::close, not voice::close, to release the session.
pub fn audio(handle: u64, active: bool, muted: bool) -> Option<u64> {
    let s = session(handle)?;
    let state = s.state.lock().ok()?;
    let (h, call) = state.voice.as_ref()?;
    if !active
        || !s.gate.valid()
        || call.cancel.is_cancelled()
        || !matches!(state.phase, Phase::Connected | Phase::Reconnecting)
    {
        s.gate.activated.store(false, SeqCst);
        if let Some(visual) = call.visual.get() {
            visual.detach();
        }
        call.audio.mute(true);
        return None;
    }
    call.audio.mute(muted);
    s.gate.activated.store(true, SeqCst);
    Some(*h)
}

/// Always release the ring handle, including after a terminal event. Local
/// media stops synchronously. Only a bounded terminal exchange can outlive it.
pub fn close(handle: u64) {
    if let Some(s) = session(handle) {
        s.finish();
        if let Ok(mut current) = CURRENT.lock()
            && current.as_ref().is_some_and(|c| c.handle == handle)
        {
            *current = None;
        }
    }
}
