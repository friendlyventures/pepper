//! Independent camera and screen on a mutually negotiated direct generation.
//! The authenticated owner enables this before offer or explicitly adopts
//! connected audio. Only a local action with OS permission starts capture.
use super::*;
use pepper_relays::voice::{
    VoiceSession,
    video::{Event, Frame as Picture, Kind, MAX_AU, Source, VideoSender, VideoTrack},
};
use std::{collections::VecDeque, sync::Weak, time::Instant};

mod ffi;
mod quality;
mod tracks;
pub use ffi::{pepper_voice_video, pepper_voice_video_read, pepper_voice_video_send};
use tracks::{State, Track};

/// One upright Annex B access unit. Each new source starts with SPS, PPS and
/// IDR. The decoder must check actual coded dimensions before allocating and
/// displaying pixels. Dimensions here are advisory, supplied by the peer.
#[derive(Clone, Copy, Debug, Default)]
#[repr(C)]
pub struct Metadata {
    pub generation: u64,
    pub epoch: u64,
    pub timestamp_us: u64,
    pub width: u16,
    pub height: u16,
    pub kind: u8,     // 1 camera, 2 screen
    pub keyframe: u8, // 0 delta, 1 IDR
}

#[derive(Default)]
pub(super) struct Visual {
    current: Mutex<Weak<Session>>,
    pub(super) late: bool,
    detached: AtomicBool,
}

pub(super) struct TrackGuard {
    stop: CancellationToken,
    session: Weak<Session>,
    tick: Option<Instant>,
    impaired: bool,
}

impl TrackGuard {
    // Never wait for a frame copy on the audio task. Dropping advice is
    // harmless. In its absence the sender cannot qualify for a promotion.
    fn advise<const N: usize>(
        &self,
        direct: &VoiceSession,
        f: impl FnOnce(&mut State) -> [Option<quality::Packet>; N],
    ) {
        if self.retired() {
            return;
        }
        let Some(session) = self.session.upgrade() else {
            return;
        };
        let Ok(mut state) = session.state.try_lock() else {
            return;
        };
        let packets = f(&mut state);
        drop(state);
        for packet in packets.into_iter().flatten() {
            direct.send_advice(&packet);
        }
    }

    pub(super) fn tick(&mut self, direct: &VoiceSession, impaired: bool) {
        self.impaired |= impaired;
        let now = Instant::now();
        if self
            .tick
            .is_some_and(|at| now.duration_since(at) < Duration::from_secs(1))
        {
            return;
        }
        self.tick = Some(now);
        self.advise(direct, |s| {
            [
                s.camera.tick(now, self.impaired),
                s.screen.tick(now, self.impaired),
            ]
        });
        self.impaired = false;
    }

    pub(super) fn feedback(&self, direct: &VoiceSession, data: &[u8]) {
        let Some(kind) = data.get(4).copied().and_then(quality::kind) else {
            return;
        };
        self.advise(direct, |s| {
            let lane = s.lane_mut(kind);
            let remote = lane.remote == Source::Live(kind);
            [lane
                .policy
                .feedback(Instant::now(), remote, data, || direct.video_budget())]
        });
    }

    pub(super) fn retired(&self) -> bool {
        self.stop.is_cancelled()
    }

    pub(super) fn stop(&self) {
        self.stop.cancel();
    }
}

impl Drop for TrackGuard {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Session {
    generation: u64,
    stop: CancellationToken,
    state: Mutex<State>,
}

// Allow short frame bursts within the two-AU byte cap per decoder.
const MAX_QUEUE_FRAMES: usize = 4;
const MAX_QUEUE_AGE: Duration = Duration::from_millis(320);
const REPAIR_DELAY: Duration = Duration::from_millis(600);

impl Visual {
    pub(super) fn allowed(&self, call: &Call) -> bool {
        !self.detached.load(SeqCst)
            && !call.cancel.is_cancelled()
            && call.ring.as_ref().is_none_or(|gate| gate.audio_allowed())
    }

    pub(super) fn detach(&self) {
        self.detached.store(true, SeqCst);
        if let Some(session) = self.current() {
            session.stop.cancel();
        }
    }

    pub(super) fn start(
        &self,
        direct: &VoiceSession,
        generation: u64,
        call: &CancellationToken,
        path: &CancellationToken,
    ) -> TrackGuard {
        let mut guard = TrackGuard {
            stop: path.child_token(),
            session: Weak::new(),
            tick: None,
            impaired: false,
        };
        let Ok(mut track) = direct.start_video() else {
            guard.stop();
            return guard;
        };
        let screen = track.take_screen();
        let session = Arc::new(Session {
            generation,
            stop: guard.stop.clone(),
            state: Mutex::new(State::new(
                track.sender(),
                screen.as_ref().map(VideoTrack::sender),
            )),
        });
        // Only a weak pointer crosses the audio worker. Frame copies,
        // validation and codec controls never take place under this lock.
        let Ok(mut current) = self.current.lock() else {
            guard.stop();
            return guard;
        };
        if self.detached.load(SeqCst) {
            guard.stop();
            return guard;
        }
        *current = Arc::downgrade(&session);
        guard.session = current.clone();
        if let Some(screen) = screen {
            session.listen(screen, Kind::Screen, call.clone());
        }
        session.listen(track, Kind::Camera, call.clone());
        guard
    }

    fn current(&self) -> Option<Arc<Session>> {
        self.current
            .lock()
            .ok()?
            .upgrade()
            .filter(|s| !s.stop.is_cancelled())
    }
}

impl Session {
    fn listen(self: &Arc<Self>, mut track: VideoTrack, kind: Kind, call: CancellationToken) {
        let session = self.clone();
        tokio::spawn(async move {
            loop {
                let event = tokio::select! {
                    biased;
                    _ = call.cancelled() => break,
                    _ = session.stop.cancelled() => break,
                    result = track.recv() => match result {
                        Ok(event) => event,
                        Err(_) => break,
                    }
                };
                let Ok(mut state) = session.state.lock() else {
                    break;
                };
                state.receive(kind, event);
            }
            session.stop.cancel();
        });
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Enable {},
    Upgrade {},
    Detach {},
    Status {
        #[serde(default)]
        track: Track,
    },
    Source {
        generation: u64,
        source: Choice,
        #[serde(default)]
        track: Track,
    },
    Keyframe {
        generation: u64,
        #[serde(default)]
        track: Track,
    },
    Quality(quality::Input),
    ScreenQuality(quality::Input),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Choice {
    Off,
    Paused,
    Camera,
    Screen,
}

fn label(source: Source) -> &'static str {
    match source {
        Source::Off => "off",
        Source::Paused(_) => "paused",
        Source::Live(Kind::Camera) => "camera",
        Source::Live(Kind::Screen) => "screen",
    }
}

const OK: &str = r#"{"ok":true}"#;
const INACTIVE: &str = r#"{"generation":0,"ready":false,"dual":false,"localCamera":false,"remoteCamera":false,"local":"off","remote":"off","epoch":0,"remoteEpoch":0,"keyframe":false}"#;

pub(super) fn upgrade(call: &Call) -> Option<()> {
    if !call.alive.load(SeqCst)
        || !call.offered.load(SeqCst)
        || !call.upgradable && call.ring.is_none()
        || call.ring.as_ref().is_some_and(|gate| !gate.audio_allowed())
    {
        return None;
    }
    let visual = call.visual.get_or_init(|| Visual {
        late: true,
        ..Default::default()
    });
    if !visual.late {
        return None;
    }
    visual.detached.store(false, SeqCst);
    if !visual.allowed(call) {
        visual.detach();
        return None;
    }
    Some(())
}

/// Enable at offer or upgrade after an authenticated foreground sync. The
/// native ring resolver cannot issue either operation on behalf of a push.
/// A fresh generation always starts off, including after route loss.
pub fn video(handle: u64, json: &str) -> Option<String> {
    if json.len() > 256 {
        return None;
    }
    let command: Command = serde_json::from_str(json).ok()?;
    let call = lookup(handle)?;
    if call.cancel.is_cancelled() {
        return None;
    }
    if matches!(command, Command::Enable {}) {
        let _guard = call.endpoint.lock().ok()?;
        if call.ring.is_some() || call.offered.load(SeqCst) {
            return None;
        }
        call.visual.set(Visual::default()).ok()?;
        return Some(OK.to_owned());
    }
    if matches!(command, Command::Upgrade {}) {
        upgrade(&call)?;
        return Some(OK.to_owned());
    }
    let visual = call.visual.get()?;
    if matches!(command, Command::Detach {}) && visual.late {
        visual.detach();
        return Some(OK.to_owned());
    }
    let Some(session) = visual.current().filter(|_| visual.allowed(&call)) else {
        return matches!(command, Command::Status { .. }).then(|| INACTIVE.to_owned());
    };
    let mut state = session.state.lock().ok()?;
    if session.stop.is_cancelled() || !visual.allowed(&call) {
        return None;
    }
    let result = match command {
        Command::Status { track } => Some(state.status(session.generation, track)),
        Command::Source {
            generation,
            source,
            track,
        } if state.ready() && generation == session.generation => state.source(track, source),
        Command::Quality(input) if state.ready() && session.generation == input.generation => {
            state.camera.policy.poll(Instant::now(), input)
        }
        Command::ScreenQuality(input)
            if state.ready() && session.generation == input.generation =>
        {
            state.screen.policy.poll(Instant::now(), input)
        }
        Command::Keyframe { generation, track }
            if state.ready()
                && generation == session.generation
                && state.refresh_decoder(track) =>
        {
            Some(OK.to_owned())
        }
        _ => None,
    };
    if session.stop.is_cancelled() || !visual.allowed(&call) {
        return None;
    }
    result
}

/// Use the generation and epoch issued to this encoder, never those of a
/// later capture. Rejected frames from an active source require a fresh IDR.
pub fn video_send(handle: u64, meta: Metadata, data: &[u8]) -> bool {
    let Some(call) = lookup(handle) else {
        return false;
    };
    let Some(visual) = call.visual.get() else {
        return false;
    };
    let Some(session) = visual.current() else {
        return false;
    };
    let Ok(mut state) = session.state.lock() else {
        return false;
    };
    let state = match meta.kind {
        1 => &mut state.camera,
        2 => &mut state.screen,
        _ => return false,
    };
    let Source::Live(kind) = state.local else {
        return false;
    };
    if session.stop.is_cancelled()
        || !visual.allowed(&call)
        || meta.generation != session.generation
        || meta.epoch != state.epoch
        || meta.kind != code(kind)
    {
        return false;
    }
    let idr = meta.keyframe == 1;
    let need_idr = state.need_idr;
    state.need_idr = true;
    if meta.keyframe > 1
        || data.is_empty()
        || data.len() > MAX_AU
        || (need_idr && !idr)
        || meta.width.min(meta.height) < 16
        || state.last.is_some_and(|(t, w, h)| {
            meta.timestamp_us <= t || (!idr && (meta.width, meta.height) != (w, h))
        })
    {
        return false;
    }
    let accepted = state
        .sender
        .send(Picture {
            kind,
            width: meta.width,
            height: meta.height,
            timestamp_us: meta.timestamp_us,
            keyframe: idr,
            data: data.to_vec(),
        })
        .is_ok();
    if !accepted {
        state.policy.strain(Instant::now());
    } else {
        state.policy.accepted();
        state.need_idr = false;
        state.last = Some((meta.timestamp_us, meta.width, meta.height));
    }
    accepted
}

fn code(kind: Kind) -> u8 {
    match kind {
        Kind::Camera => 1,
        Kind::Screen => 2,
    }
}

/// Poll from the native decoder. Discard a decoded callback whose generation
/// or remoteEpoch no longer matches the current live remote source.
pub fn video_read(handle: u64) -> Option<(Metadata, Vec<u8>)> {
    let call = lookup(handle)?;
    let visual = call.visual.get()?;
    let session = visual.current()?;
    let mut state = session.state.lock().ok()?;
    if session.stop.is_cancelled() || !visual.allowed(&call) {
        return None;
    }
    let (epoch, frame) = state.read()?;
    let meta = Metadata {
        generation: session.generation,
        epoch,
        timestamp_us: frame.timestamp_us,
        width: frame.width,
        height: frame.height,
        kind: code(frame.kind),
        keyframe: u8::from(frame.keyframe),
    };
    Some((meta, frame.data))
}

// Simulate a terminal track event without closing the audio connection.
#[cfg(test)]
pub(super) fn retire(handle: u64) {
    let call = lookup(handle).unwrap();
    let session = call.visual.get().unwrap().current().unwrap();
    session.stop.cancel();
}

#[cfg(test)]
pub(super) fn pending(handle: u64) -> usize {
    let session = lookup(handle)
        .unwrap()
        .visual
        .get()
        .unwrap()
        .current()
        .unwrap();
    let state = session.state.lock().unwrap();
    state.camera.pictures.len() + state.screen.pictures.len()
}
