//! A session has one control lane and independent camera and share workers. Only bounded
//! status and command replies go back to Electron. Decoding stays in the
//! restricted presenter, and opening an offer never opens an input device.
mod quality;
use super::{Replies, engine};
use crate::visual::{
    Encoder, Foundation, Picture, Size, capture,
    present::{self, Bounds, Presenter},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{
        Arc, Mutex,
        mpsc::{Receiver, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_secs(3);
const PICKER: Duration = Duration::from_secs(30);
const SCENE: Duration = Duration::from_millis(1500);
const CAMERA: u32 = 1_800_000;

pub(crate) fn available() -> bool {
    // An unavailable sandbox is a hard stop, even for send-only sessions.
    if !capture::supported() || present::self_test().is_err() {
        return false;
    }
    let Ok(runtime) = Foundation::start() else {
        return false;
    };
    Encoder::new(
        &runtime,
        Size {
            width: 1280,
            height: 720,
        },
        CAMERA,
    )
    .is_ok()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Media {
    hwnd: String,
    pid: u32,
}

#[derive(Clone, Copy)]
pub(super) struct Owner {
    hwnd: u64,
    pid: u32,
}

impl Media {
    pub(super) fn enable(self, handle: u64) -> Option<Owner> {
        let owner = self.owner()?;
        engine::video(handle, r#"{"op":"enable"}"#)?;
        Some(owner)
    }

    fn owner(self) -> Option<Owner> {
        let hwnd = self.hwnd.parse::<u64>().ok()?;
        if hwnd == 0
            || hwnd.to_string() != self.hwnd
            || self.pid == 0
            || !capture::valid_owner(hwnd, self.pid)
        {
            return None;
        }
        Some(Owner {
            hwnd,
            pid: self.pid,
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Upgrade {
        media: Media,
    },
    Detach {},
    Withdraw {
        track: Source,
    },
    Status {
        camera: bool,
        screen: bool,
        #[serde(default)]
        quality: quality::Mode,
    },
    Source {
        generation: u64,
        source: Source,
        track: Option<Source>,
        expected: Option<u64>,
        device: Option<String>,
    },
    Scene {
        rect: Option<Bounds>,
        viewer: Option<String>,
    },
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Source {
    Off,
    Camera,
    Screen,
}

const SOURCES: [Source; 2] = [Source::Camera, Source::Screen];

impl Source {
    fn index(self) -> usize {
        match self {
            Self::Camera => 0,
            Self::Screen => 1,
            Self::Off => unreachable!("off does not identify a capture source"),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Camera => "camera",
            Self::Screen => "screen",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    dual: bool,
    local_camera: bool,
    remote_camera: bool,
    generation: u64,
    ready: bool,
    epoch: u64,
    remote_epoch: u64,
    local: String,
    remote: String,
    keyframe: bool,
}

#[derive(Clone, Copy)]
struct Observed {
    generation: u64,
    dual: bool,
    epochs: [u64; 2],
    at: Instant,
}
impl Observed {
    fn admit(
        &self,
        generation: u64,
        source: Source,
        expected: Option<u64>,
        other_busy: bool,
    ) -> Option<u64> {
        if self.generation != generation
            || self.at.elapsed() >= POLL
            || (!self.dual && other_busy)
            || source == Source::Off
        {
            return None;
        }
        let epoch = self.epochs[source.index()];
        expected.is_none_or(|v| v == epoch).then_some(epoch)
    }
}

struct Track {
    dual: bool,
    generation: u64,
    source: Source,
    pending: Option<u32>,
    requested: Instant,
    polled: Instant,
    epoch: u64,
    announced: bool,
}

impl Track {
    fn valid(&self, status: &Status, now: Instant) -> bool {
        status.ready
            && self.dual == status.dual
            && self.generation != 0
            && self.generation == status.generation
            && now.duration_since(self.polled) < POLL
            && (self.pending.is_none() || now.duration_since(self.requested) < PICKER)
            && status.epoch == self.epoch
            && status.local
                == if self.announced {
                    self.source.label()
                } else {
                    "off"
                }
    }
}

// Media Foundation can retain the newest sample while returning an older
// one. Let the existing idle timer advance the encoder without waiting for
// another capture event. Repeats never move the target or replenish the cap.
#[derive(Default)]
struct ScreenTail {
    target: std::cell::Cell<u64>,
    remaining: std::cell::Cell<u8>,
}

impl ScreenTail {
    fn input(&self, timestamp: u64, repeat: bool) {
        if repeat {
            self.remaining.set(self.remaining.get().saturating_sub(1));
        } else {
            self.target.set(timestamp);
            self.remaining.set(6);
        }
    }

    fn submitted(&self, timestamp: u64) {
        if timestamp >= self.target.get() {
            self.remaining.set(0);
        }
    }

    fn pending(&self) -> bool {
        self.remaining.get() != 0
    }
}

struct Session {
    handle: u64,
    replies: Replies,
    presenter: Presenter,
    tracks: [Mutex<Option<Track>>; 2],
    quality: quality::Quality,
    screen_quality: quality::Quality,
}

impl Session {
    fn reply(&self, sequence: u32, value: Value) -> bool {
        self.replies
            .send(json!({"sequence":sequence,"result":value.to_string()}))
            .is_some()
    }

    fn status(&self, lane: Option<Source>) -> Option<Status> {
        if !self.presenter.healthy() {
            return None;
        }
        let query = match lane {
            Some(Source::Camera) => r#"{"op":"status","track":"camera"}"#,
            Some(Source::Screen) => r#"{"op":"status","track":"screen"}"#,
            _ => r#"{"op":"status"}"#,
        };
        serde_json::from_str(&engine::video(self.handle, query)?).ok()
    }

    fn source(&self, track: &Track, source: Source) -> Option<u64> {
        let command = json!({"op":"source","generation":track.generation,
            "track":track.source.label(),"source":source.label()});
        let response = engine::video(self.handle, &command.to_string())?;
        serde_json::from_str::<Value>(&response).ok()?["epoch"].as_u64()
    }

    fn stop_all(&self) {
        for lane in SOURCES {
            self.stop(lane);
        }
    }

    // Serialized only with publication, never a picker, codec, or audio wait.
    // Off takes the track even when the caller has lost its generation.
    fn stop(&self, lane: Source) -> Option<(u64, u64)> {
        let mut guard = self.tracks[lane.index()].lock().unwrap();
        let track = guard.take()?;
        if let Some(sequence) = track.pending {
            self.reply(sequence, json!({"ok":false}));
        }
        if !track.announced {
            return None;
        }
        let epoch = self.source(&track, Source::Off)?;
        // Dual epochs come from a shared sequence, so a sibling can
        // advance it between a matching start and stop.
        (track.pending.is_none()
            && if track.dual {
                epoch > track.epoch
            } else {
                track.epoch.checked_add(1) == Some(epoch)
            })
        .then_some((track.generation, epoch))
    }

    fn current(&self, lane: Source) -> Option<Status> {
        let guard = self.tracks[lane.index()].lock().ok()?;
        let track = guard.as_ref()?;
        let status = self.status(track.dual.then_some(lane))?;
        track.valid(&status, Instant::now()).then_some(status)
    }

    fn poll(&self, at: Instant) -> Option<(Value, Observed)> {
        let status = self.status(None).filter(|s| s.ready && s.generation > 0)?;
        let mut observed = Observed {
            generation: status.generation,
            dual: status.dual,
            epochs: [status.epoch; 2],
            at,
        };
        let mut local = "off";
        let mut local_camera = false;
        for lane in SOURCES {
            let mut guard = self.tracks[lane.index()].lock().ok()?;
            let scoped;
            let state = if status.dual {
                scoped = self
                    .status(Some(lane))
                    .filter(|s| s.ready && s.dual && s.generation == status.generation)?;
                observed.epochs[lane.index()] = scoped.epoch;
                &scoped
            } else {
                &status
            };
            if let Some(track) = guard.as_mut().filter(|t| t.valid(state, Instant::now())) {
                track.polled = at;
                if track.pending.is_none() {
                    local = lane.label();
                    local_camera |= lane == Source::Camera;
                }
            }
        }
        let remote = match status.remote.as_str() {
            "camera" | "screen" => status.remote.as_str(),
            _ => "off",
        };
        let mut result = json!({
            "ready":true, "generation":status.generation,
            "local":local, "remote":remote, "dual":status.dual,
            "localCamera":local_camera, "remoteCamera":status.remote_camera
        });
        if remote != "off"
            && let Some((width, height)) = self.presenter.dimensions(
                status.generation,
                status.remote_epoch,
                remote == "screen",
            )
            && (Size { width, height }).valid()
        {
            result["remoteWidth"] = json!(width);
            result["remoteHeight"] = json!(height);
        }
        Some((result, observed))
    }

    // Activate the source only after local permission and a real encoded IDR.
    // The same lock fences off, generation changes, and the first success reply.
    fn submit(&self, lane: Source, size: Size, picture: Picture) -> Option<bool> {
        let mut guard = self.tracks[lane.index()].lock().ok()?;
        let track = guard.as_mut()?;
        let status = self.status(track.dual.then_some(lane))?;
        if !track.valid(&status, Instant::now()) {
            return None;
        }
        if !track.announced {
            if !picture.keyframe {
                return Some(false);
            }
            track.epoch = self.source(track, track.source)?;
            track.announced = true;
        }
        let camera = track.source == Source::Camera;
        let meta = engine::Metadata {
            generation: track.generation,
            epoch: track.epoch,
            timestamp_us: picture.timestamp_us,
            width: size.width.try_into().ok()?,
            height: size.height.try_into().ok()?,
            kind: if camera { 1 } else { 2 },
            keyframe: u8::from(picture.keyframe),
        };
        if !engine::video_send(self.handle, meta, &picture.annex_b) {
            return Some(false);
        }
        if let Some(sequence) = track.pending.take()
            && !self.reply(sequence, json!({"ok":true}))
        {
            return None;
        }
        drop(guard);
        Some(!camera || self.presenter.local(meta, &picture.annex_b))
    }

    fn capture(&self, owner: Owner, device: Option<&str>) -> Option<()> {
        let screen = device.is_none();
        let lane = if screen {
            Source::Screen
        } else {
            Source::Camera
        };
        let policy = if screen {
            &self.screen_quality
        } else {
            &self.quality
        };
        let runtime = Foundation::start().ok()?;
        let mut codec = None;
        let force = std::cell::Cell::new(true);
        let tail = ScreenTail::default();
        let mut reduced = Vec::new();
        let mut frame = |size: Size, pixels: &[u8], timestamp: u64, repeat: bool| -> Option<()> {
            let status = self.current(lane)?;
            let entered = Instant::now();
            let plan = if screen {
                policy.screen()
            } else {
                policy.capture(size)
            };
            let (size, pixels) = match (screen, plan.tier) {
                (false, 0) => quality::reduce(size, pixels, &mut reduced, (640, 480)),
                (true, 0) | (false, 1 | 2) => {
                    quality::reduce(size, pixels, &mut reduced, (1280, 720))
                }
                _ => (size, pixels),
            };
            let configuration = (size, plan);
            let changed = !matches!(codec, Some((old, _)) if old == configuration);
            if changed {
                let encoder = match Encoder::at_rate(&runtime, size, plan.bitrate, plan.fps.into())
                {
                    Ok(encoder) => encoder,
                    Err(_) if plan.tier > 1 => {
                        policy.fail(plan.tier);
                        force.set(true);
                        return Some(());
                    }
                    Err(_) => return None,
                };
                codec = Some((configuration, encoder));
                force.set(true);
            }
            if screen {
                tail.input(timestamp, repeat);
            }
            let encoder = &mut codec.as_mut()?.1;
            let frames = match encoder.push(pixels, timestamp, force.get() || status.keyframe) {
                Ok(frames) => frames,
                Err(_) if plan.tier > 1 => {
                    policy.fail(plan.tier);
                    force.set(true);
                    codec = None;
                    return Some(());
                }
                Err(_) => return None,
            };
            for picture in frames {
                let pts = picture.timestamp_us;
                let accepted = self.submit(lane, size, picture)?;
                if screen && accepted {
                    tail.submitted(pts);
                }
                force.set(!accepted);
            }
            if !changed
                && entered.elapsed() > Duration::from_micros(1_400_000 / u64::from(plan.fps))
            {
                policy.overloaded();
            }
            Some(())
        };
        capture::run(
            device,
            owner.hwnd,
            owner.pid,
            &policy.rates,
            || self.current(lane).is_some(),
            || {
                force.get()
                    || tail.pending()
                    || self.current(lane).is_some_and(|status| status.keyframe)
            },
            |size, pixels, ts, repeat| frame(size, pixels, ts, repeat).is_some(),
        )
        .ok()
    }
}

fn valid(rect: &Bounds) -> bool {
    rect.x >= 0
        && rect.y >= 0
        && rect.width > 0
        && rect.height > 0
        && rect.x.checked_add_unsigned(rect.width).is_some()
        && rect.y.checked_add_unsigned(rect.height).is_some()
        && rect.zoom.is_finite()
        && rect.zoom >= 1.0
        && rect.pan_x.is_finite()
        && rect.pan_y.is_finite()
}

// Audio-only callers wait for an owner supplied by Electron main after
// the authenticated offer exchange. No window, decoder or source exists yet.
fn await_upgrade(
    handle: u64,
    requests: &Receiver<(u32, String, Instant)>,
    replies: &Replies,
) -> Option<(Owner, u32)> {
    for (sequence, json, at) in requests {
        if at.elapsed() < POLL
            && let Ok(Command::Upgrade { media }) = serde_json::from_str(&json)
            && let Some(owner) = media.owner()
            && let Some(result) = engine::video(handle, r#"{"op":"upgrade"}"#)
            && serde_json::from_str::<Value>(&result).is_ok_and(|v| v["ok"] == true)
        {
            return Some((owner, sequence));
        }
        replies.send(json!({"sequence":sequence,"result":r#"{"ok":false}"#}))?;
    }
    None
}

pub(super) fn run(
    handle: u64,
    owner: Option<Owner>,
    requests: Receiver<(u32, String, Instant)>,
    replies: Replies,
) {
    let (owner, upgraded) = match owner {
        Some(owner) => (owner, None),
        None => {
            let Some((owner, sequence)) = await_upgrade(handle, &requests, &replies) else {
                return;
            };
            (owner, Some(sequence))
        }
    };
    let presenter = Presenter::start(handle, owner.hwnd, owner.pid);
    if let Some(sequence) = upgraded {
        let result = json!({"ok":presenter.is_ok()}).to_string();
        let _ = replies.send(json!({"sequence":sequence,"result":result}));
        if presenter.is_err() {
            let _ = engine::video(handle, r#"{"op":"detach"}"#);
        }
    }
    let Ok(presenter) = presenter else {
        // A presentation failure cannot terminate an otherwise good audio call.
        for (sequence, _, _) in requests {
            let _ = replies.send(json!({"sequence":sequence,"result":""}));
        }
        return;
    };
    let session = Arc::new(Session {
        handle,
        replies,
        presenter,
        tracks: Default::default(),
        quality: quality::Quality::default(),
        screen_quality: quality::Quality::default(),
    });
    let mut workers: [Option<thread::JoinHandle<()>>; 2] = [None, None];
    let mut poll = None;
    let mut mode = quality::Mode::default();
    let mut adaptation = quality::Clock::default();
    loop {
        let next = requests.recv_timeout(Duration::from_millis(100));
        adaptation.tick(&session, mode);
        for lane in SOURCES {
            if workers[lane.index()].is_some() && session.current(lane).is_none() {
                session.stop(lane);
            }
        }
        let (sequence, json, at) = match next {
            Ok(request) => request,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let result = match serde_json::from_str::<Command>(&json) {
            Ok(Command::Detach {}) if upgraded.is_some() => {
                session.stop_all();
                session.presenter.close();
                let _ = engine::video(handle, r#"{"op":"detach"}"#);
                let _ = session.reply(sequence, json!({"ok":true}));
                // No late control may resurrect a retired grant or terminate audio.
                for (sequence, _, _) in requests {
                    let _ = session.reply(sequence, json!({"ok":false}));
                }
                return;
            }
            Ok(Command::Withdraw { track }) if track != Source::Off => {
                let mut allowed = [true, true];
                allowed[track.index()] = false;
                json!({"ok":session.presenter.restrict(allowed)})
            }
            Ok(Command::Status {
                quality,
                camera,
                screen,
            }) if at.elapsed() < POLL => {
                session.presenter.restrict([camera, screen]);
                mode = quality;
                if let Some((result, observed)) = session.poll(at) {
                    poll = Some(observed);
                    result
                } else {
                    poll = None;
                    json!({"ready":false,"generation":0,"local":"off","remote":"off","dual":false,"localCamera":false,"remoteCamera":false})
                }
            }
            Ok(Command::Scene { mut rect, viewer }) => {
                // Never extend a lease from a queued, stale layout. The
                // presenter independently expires unrenewed geometry.
                let ok = match rect.as_mut() {
                    Some(r) => {
                        at.elapsed() < SCENE
                            && valid(r)
                            && viewer.is_none_or(|raw| r.for_viewer(&raw, owner.hwnd, owner.pid))
                    }
                    None => viewer.is_none(),
                };
                let shown = session.presenter.layout(if ok { rect } else { None });
                json!({"ok":ok && shown})
            }
            Ok(Command::Source {
                source: Source::Off,
                track,
                ..
            }) if track != Some(Source::Off) => {
                // Fence both publications before waiting for device release.
                let mut handoff = None;
                for lane in SOURCES {
                    if track.is_none_or(|scope| scope == lane)
                        && let Some((g, epoch)) = session.stop(lane)
                        && let Some(snapshot) = poll.as_mut().filter(|s| s.generation == g)
                    {
                        if snapshot.dual {
                            snapshot.epochs[lane.index()] = epoch;
                        } else {
                            snapshot.epochs.fill(epoch);
                            snapshot.at = at;
                            handoff = Some(epoch);
                        }
                    }
                }
                if let Some(epoch) = handoff {
                    while workers.iter().flatten().any(|w| !w.is_finished())
                        && at.elapsed() < Duration::from_millis(400)
                    {
                        thread::sleep(Duration::from_millis(5));
                    }
                    json!({"ok":true,"epoch":epoch})
                } else {
                    json!({"ok":true})
                }
            }
            Ok(Command::Source {
                generation,
                source,
                track,
                expected,
                device,
            }) if source != Source::Off && track.is_none_or(|t| t == source) => {
                let valid_device = match (source, device.as_deref()) {
                    (Source::Camera, Some(id)) => {
                        id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
                    }
                    (Source::Screen, None) => true,
                    _ => false,
                };
                let other_busy = workers[1 - source.index()]
                    .as_ref()
                    .is_some_and(|w| !w.is_finished());
                let Some((snapshot, epoch)) = poll.filter(|_| valid_device).and_then(|s| {
                    s.admit(generation, source, expected, other_busy)
                        .map(|e| (s, e))
                }) else {
                    if !session.reply(sequence, json!({"ok":false})) {
                        break;
                    }
                    continue;
                };
                let track = Track {
                    generation,
                    source,
                    requested: at,
                    polled: snapshot.at,
                    dual: snapshot.dual,
                    pending: Some(sequence),
                    epoch,
                    announced: false,
                };
                let worker = &mut workers[source.index()];
                if worker.as_ref().is_none_or(|w| w.is_finished())
                    && session
                        .status(snapshot.dual.then_some(source))
                        .is_some_and(|s| track.valid(&s, Instant::now()))
                    && capture::valid_owner(owner.hwnd, owner.pid)
                {
                    *session.tracks[source.index()].lock().unwrap() = Some(track);
                    if source == Source::Camera {
                        session.quality.reset(mode);
                    } else {
                        session.screen_quality.reset(quality::Mode::Auto);
                    }
                    let active = session.clone();
                    *worker = thread::Builder::new()
                        .spawn(move || {
                            active.capture(owner, device.as_deref());
                            active.stop(source);
                        })
                        .ok();
                    if worker.is_none() {
                        session.stop(source);
                    }
                    continue;
                }
                json!({"ok":false})
            }
            _ => json!({"ok":false}),
        };
        if !session.reply(sequence, result) {
            break;
        }
    }
    session.stop_all();
    session.presenter.close();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_capture_requires_negotiation_and_own_epoch() {
        let mut observed = Observed {
            generation: 7,
            dual: false,
            epochs: [4, 9],
            at: Instant::now(),
        };
        assert_eq!(observed.admit(7, Source::Screen, None, true), None);
        observed.dual = true;
        assert_eq!(observed.admit(7, Source::Screen, Some(4), true), None);
        assert_eq!(observed.admit(7, Source::Screen, Some(9), true), Some(9));
        assert_eq!(observed.admit(7, Source::Camera, None, true), Some(4));
        assert_eq!(observed.admit(8, Source::Camera, None, true), None);
        observed.at -= POLL;
        assert_eq!(observed.admit(7, Source::Camera, None, false), None);
    }

    #[test]
    fn buffered_final_screen_sample_gets_bounded_idle_repeats() {
        let tail = ScreenTail::default();
        tail.input(100, false);
        tail.submitted(100);
        assert!(!tail.pending());
        tail.input(200, false);
        tail.input(300, false);
        tail.submitted(200);
        assert!(tail.pending());
        tail.input(400, true);
        tail.submitted(300);
        assert!(!tail.pending());

        // A non-progressing transform cannot drive idle capture indefinitely.
        tail.input(500, false);
        for i in 1..=6 {
            assert!(tail.pending());
            tail.input(500 + 100 * i, true);
        }
        assert!(!tail.pending());
    }

    #[test]
    fn delayed_picker_and_encoder_cannot_reuse_consent() {
        let now = Instant::now();
        let mut status = Status {
            dual: true,
            local_camera: false,
            remote_camera: false,
            ready: true,
            generation: 7,
            epoch: 2,
            local: "off".into(),
            remote: "off".into(),
            remote_epoch: 0,
            keyframe: false,
        };
        let mut track = Track {
            dual: true,
            generation: 7,
            source: Source::Screen,
            epoch: 2,
            announced: false,
            requested: now,
            polled: now,
            pending: Some(1),
        };
        assert!(track.valid(&status, now));
        assert!(!track.valid(&status, now + POLL));
        track.polled = now + PICKER;
        assert!(!track.valid(&status, now + PICKER));
        track.epoch = 3;
        track.announced = true;
        track.pending = None;
        status.epoch = 3;
        status.local = "screen".into();
        assert!(track.valid(&status, now + PICKER));
        status.generation += 1;
        assert!(!track.valid(&status, now + PICKER));
        status.generation -= 1;
        status.epoch += 1;
        assert!(!track.valid(&status, now + PICKER));
    }

    #[test]
    fn scene_requires_finite_client_geometry_and_accepts_explicit_hide() {
        let parse = |x: i32, zoom: f32| {
            let command = json!({"op":"scene","rect":{
                "x":x,"y":0,"width":800,"height":600,"zoom":zoom,"panX":-2.5,"panY":3.2
            }});
            let Command::Scene {
                rect: Some(bounds), ..
            } = serde_json::from_value(command).unwrap()
            else {
                panic!()
            };
            valid(&bounds)
        };
        assert!(parse(0, 1.25));
        assert!(!parse(-1, 1.25));
        assert!(!parse(i32::MAX, 1.25));
        assert!(!parse(0, 0.75));
        assert!(matches!(
            serde_json::from_str::<Command>(r#"{"op":"scene","rect":null}"#),
            Ok(Command::Scene {
                rect: None,
                viewer: None
            })
        ));
    }
}
