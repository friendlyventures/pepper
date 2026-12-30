//! Optional camera OR screen on a mutually negotiated direct generation.
//! The authenticated owner enables this before offer or explicitly adopts
//! connected audio. Only a local action with OS permission starts capture.
use super::*;
use pepper_relays::voice::{
    VoiceSession,
    video::{Event, Frame as Picture, Kind, MAX_AU, Source, VideoSender},
};
use std::{collections::VecDeque, sync::Weak, time::Instant};

mod ffi;
pub use ffi::{pepper_voice_video, pepper_voice_video_read, pepper_voice_video_send};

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

pub(super) struct TrackGuard(CancellationToken);

impl TrackGuard {
    pub(super) fn retired(&self) -> bool {
        self.0.is_cancelled()
    }

    pub(super) fn stop(&self) {
        self.0.cancel();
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

// Allow short frame bursts within the original two-AU byte cap.
const MAX_QUEUE_FRAMES: usize = 4;
const MAX_QUEUE_AGE: Duration = Duration::from_millis(320);
const REPAIR_DELAY: Duration = Duration::from_millis(600);

struct State {
    sender: VideoSender,
    ready: bool,
    local: Source,
    epoch: u64,
    need_idr: bool,
    last: Option<(u64, u16, u16)>,
    remote: Source,
    remote_epoch: u64,
    repair: Option<(Instant, Duration)>,
    pictures: VecDeque<(Instant, Picture)>,
}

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
        let guard = TrackGuard(path.child_token());
        let Ok(mut track) = direct.start_video() else {
            guard.stop();
            return guard;
        };
        let session = Arc::new(Session {
            generation,
            stop: guard.0.clone(),
            state: Mutex::new(State {
                sender: track.sender(),
                ready: false,
                local: Source::Off,
                epoch: 0,
                need_idr: false,
                last: None,
                remote: Source::Off,
                remote_epoch: 0,
                repair: None,
                pictures: VecDeque::new(),
            }),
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
        let call = call.clone();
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
                state.receive(event);
            }
            session.stop.cancel();
        });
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

impl State {
    fn receive(&mut self, event: Event) {
        match event {
            Event::Ready => self.ready = true,
            Event::Source(source) => {
                self.remote = source;
                self.remote_epoch += 1;
                self.pictures.clear();
                self.repair =
                    matches!(source, Source::Live(_)).then(|| (Instant::now(), REPAIR_DELAY));
            }
            Event::KeyframeRequested => self.need_idr = matches!(self.local, Source::Live(_)),
            Event::Frame(frame) => {
                if self.remote != Source::Live(frame.kind) {
                    return;
                }
                if frame.keyframe {
                    self.pictures.clear();
                    self.repair = None;
                } else if self.repair.is_some() {
                    return;
                } else if self.pictures.len() >= MAX_QUEUE_FRAMES
                    || self
                        .pictures
                        .iter()
                        .map(|(_, f)| f.data.len())
                        .sum::<usize>()
                        + frame.data.len()
                        > 2 * MAX_AU
                {
                    // The decoder fell behind. Dropping a delta breaks
                    // subsequent references, so restart at the next IDR.
                    self.resync();
                    return;
                }
                self.pictures.push_back((Instant::now(), frame));
            }
        }
    }

    // Attaching a decoder can race the first and only picture of a static
    // share. A fresh IDR is already an independent restart for this epoch.
    fn refresh_decoder(&mut self) -> bool {
        self.pictures.front().is_some_and(|(at, frame)| {
            frame.keyframe && at.elapsed() <= MAX_QUEUE_AGE && frame.width.min(frame.height) >= 16
        }) || self.resync()
    }

    // A missing IDR may never be followed by a delta on a still screen.
    // Only an active decoder pull can retry. No timer survives hide or stop.
    fn retry_repair(&mut self) {
        if let Some((sent, delay)) = self.repair
            && sent.elapsed() >= delay
        {
            self.repair = Some((Instant::now(), (delay * 2).min(Duration::from_secs(5))));
            let _ = self.sender.request_keyframe();
        }
    }

    fn resync(&mut self) -> bool {
        self.pictures.clear();
        self.repair = Some((Instant::now(), REPAIR_DELAY));
        self.sender.request_keyframe().is_ok()
    }

    fn source(&mut self, source: Source) -> Option<String> {
        self.sender.set_source(source).ok()?;
        self.local = source;
        self.epoch += 1;
        self.need_idr = matches!(source, Source::Live(_));
        self.last = None;
        Some(serde_json::json!({"epoch":self.epoch}).to_string())
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Enable {},
    Upgrade {},
    Detach {},
    Status {},
    Source { generation: u64, source: Choice },
    Keyframe { generation: u64 },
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
const INACTIVE: &str = r#"{"generation":0,"ready":false,"local":"off","remote":"off","epoch":0,"remoteEpoch":0,"keyframe":false}"#;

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
        return matches!(command, Command::Status {}).then(|| INACTIVE.to_owned());
    };
    let mut state = session.state.lock().ok()?;
    if session.stop.is_cancelled() || !visual.allowed(&call) {
        return None;
    }
    let result = match command {
        Command::Status {} => Some(
            serde_json::json!({
                "generation":session.generation, "ready":state.ready,
                "local":label(state.local), "remote":label(state.remote),
                "epoch":state.epoch, "remoteEpoch":state.remote_epoch, "keyframe":state.need_idr
            })
            .to_string(),
        ),
        Command::Source { generation, source }
            if state.ready && generation == session.generation =>
        {
            let next = match source {
                Choice::Off => Source::Off,
                Choice::Paused => {
                    let Source::Live(kind) = state.local else {
                        return None;
                    };
                    Source::Paused(kind)
                }
                Choice::Camera => Source::Live(Kind::Camera),
                Choice::Screen => Source::Live(Kind::Screen),
            };
            state.source(next)
        }
        Command::Keyframe { generation }
            if state.ready
                && generation == session.generation
                && matches!(state.remote, Source::Live(_))
                && state.refresh_decoder() =>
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
    if accepted {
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
    let Some((at, frame)) = state.pictures.pop_front() else {
        state.retry_repair();
        return None;
    };
    if at.elapsed() > MAX_QUEUE_AGE || frame.width.min(frame.height) < 16 {
        state.resync();
        return None;
    }
    let meta = Metadata {
        generation: session.generation,
        epoch: state.remote_epoch,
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
    session.state.lock().unwrap().pictures.len()
}
