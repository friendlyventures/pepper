//! A session has one control lane and at most one capture thread. Only bounded
//! status and command replies go back to Electron. Decoding stays in the
//! restricted presenter, and opening an offer never opens an input device.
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
const SCREEN: u32 = 4_000_000;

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
    Status {},
    Source {
        generation: u64,
        source: Source,
        expected: Option<u64>,
        device: Option<String>,
    },
    Scene {
        rect: Option<Bounds>,
    },
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Source {
    Off,
    Camera,
    Screen,
}

impl Source {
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
    generation: u64,
    ready: bool,
    epoch: u64,
    remote_epoch: u64,
    local: String,
    remote: String,
    keyframe: bool,
}

struct Track {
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
    track: Mutex<Option<Track>>,
}

impl Session {
    fn reply(&self, sequence: u32, value: Value) -> bool {
        self.replies
            .send(json!({"sequence":sequence,"result":value.to_string()}))
            .is_some()
    }

    fn status(&self) -> Option<Status> {
        if !self.presenter.healthy() {
            return None;
        }
        serde_json::from_str(&engine::video(self.handle, r#"{"op":"status"}"#)?).ok()
    }

    fn source(&self, generation: u64, source: Source) -> Option<u64> {
        let command = json!({"op":"source","generation":generation,"source":source.label()});
        let response = engine::video(self.handle, &command.to_string())?;
        serde_json::from_str::<Value>(&response).ok()?["epoch"].as_u64()
    }

    // Serialized only with publication, never a picker, codec, or audio wait.
    // Off takes the track even when the caller has lost its generation.
    fn stop(&self) -> Option<(u64, u64)> {
        let mut guard = self.track.lock().unwrap();
        let track = guard.take()?;
        if let Some(sequence) = track.pending {
            self.reply(sequence, json!({"ok":false}));
        }
        if !track.announced {
            return None;
        }
        let epoch = self.source(track.generation, Source::Off)?;
        (track.pending.is_none() && track.epoch.checked_add(1) == Some(epoch))
            .then_some((track.generation, epoch))
    }

    fn current(&self) -> Option<Status> {
        let guard = self.track.lock().ok()?;
        let track = guard.as_ref()?;
        let status = self.status()?;
        track.valid(&status, Instant::now()).then_some(status)
    }

    fn poll(&self, at: Instant) -> (Value, Option<(u64, u64, Instant)>) {
        let mut guard = self.track.lock().unwrap();
        let Some(status) = self.status().filter(|s| s.ready && s.generation > 0) else {
            return (
                json!({"ready":false,"generation":0,"local":"off","remote":"off"}),
                None,
            );
        };
        let mut local = "off";
        if let Some(track) = guard.as_mut().filter(|t| t.valid(&status, Instant::now())) {
            track.polled = at;
            if track.pending.is_none() {
                local = track.source.label();
            }
        }
        let remote = match status.remote.as_str() {
            "camera" | "screen" => status.remote.as_str(),
            _ => "off",
        };
        let mut result =
            json!({"ready":true,"generation":status.generation,"local":local,"remote":remote});
        if remote != "off"
            && let Some((width, height)) = self
                .presenter
                .dimensions(status.generation, status.remote_epoch)
            && (Size { width, height }).valid()
        {
            result["remoteWidth"] = json!(width);
            result["remoteHeight"] = json!(height);
        }
        (result, Some((status.generation, status.epoch, at)))
    }

    // Activate the source only after local permission and a real encoded IDR.
    // The same lock fences off, generation changes, and the first success reply.
    fn submit(&self, size: Size, picture: Picture) -> Option<bool> {
        let mut guard = self.track.lock().ok()?;
        let track = guard.as_mut()?;
        let status = self.status()?;
        if !track.valid(&status, Instant::now()) {
            return None;
        }
        if !track.announced {
            if !picture.keyframe {
                return Some(false);
            }
            track.epoch = self.source(track.generation, track.source)?;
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
        let runtime = Foundation::start().ok()?;
        let mut codec = None;
        let force = std::cell::Cell::new(true);
        let tail = ScreenTail::default();
        let bitrate = if screen { SCREEN } else { CAMERA };
        let mut frame = |size: Size, pixels: &[u8], timestamp: u64, repeat: bool| -> Option<()> {
            let status = self.current()?;
            if !matches!(codec, Some((old, _)) if old == size) {
                codec = Some((size, Encoder::new(&runtime, size, bitrate).ok()?));
                force.set(true);
            }
            if screen {
                tail.input(timestamp, repeat);
            }
            let encoder = &mut codec.as_mut()?.1;
            for picture in encoder
                .push(pixels, timestamp, force.get() || status.keyframe)
                .ok()?
            {
                let pts = picture.timestamp_us;
                let accepted = self.submit(size, picture)?;
                if screen && accepted {
                    tail.submitted(pts);
                }
                force.set(!accepted);
            }
            Some(())
        };
        capture::run(
            device,
            owner.hwnd,
            owner.pid,
            || self.current().is_some(),
            || {
                force.get()
                    || tail.pending()
                    || self.current().is_some_and(|status| status.keyframe)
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
        track: Mutex::new(None),
    });
    let mut worker: Option<thread::JoinHandle<()>> = None;
    let mut poll = None;
    loop {
        let next = requests.recv_timeout(Duration::from_millis(100));
        if worker.is_some() && session.current().is_none() {
            session.stop();
        }
        let (sequence, json, at) = match next {
            Ok(request) => request,
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => break,
        };
        let result = match serde_json::from_str::<Command>(&json) {
            Ok(Command::Detach {}) if upgraded.is_some() => {
                session.stop();
                session.presenter.close();
                let _ = engine::video(handle, r#"{"op":"detach"}"#);
                let _ = session.reply(sequence, json!({"ok":true}));
                // No late control may resurrect a retired grant or terminate audio.
                for (sequence, _, _) in requests {
                    let _ = session.reply(sequence, json!({"ok":false}));
                }
                return;
            }
            Ok(Command::Status {}) if at.elapsed() < POLL => {
                let (result, observed) = session.poll(at);
                poll = observed;
                result
            }
            Ok(Command::Scene { rect }) => {
                // Never extend a lease from a queued, stale layout. The
                // presenter independently expires unrenewed geometry.
                let ok = rect
                    .as_ref()
                    .is_none_or(|r| at.elapsed() < SCENE && valid(r));
                let shown = session.presenter.layout(if ok { rect } else { None });
                json!({"ok":ok && shown})
            }
            Ok(Command::Source {
                source: Source::Off,
                ..
            }) => {
                // Stop publication immediately. A camera ↔ screen handoff may
                // continue only once its capture thread has released the device.
                let handoff = session.stop();
                if let Some((g, epoch)) = handoff {
                    while worker.as_ref().is_some_and(|w| !w.is_finished())
                        && at.elapsed() < Duration::from_millis(400)
                    {
                        thread::sleep(Duration::from_millis(5));
                    }
                    poll = Some((g, epoch, at));
                    json!({"ok":true,"epoch":epoch})
                } else {
                    json!({"ok":true})
                }
            }
            Ok(Command::Source {
                generation,
                source,
                expected,
                device,
            }) => {
                let valid_device = match (source, device.as_deref()) {
                    (Source::Camera, Some(id)) => {
                        id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
                    }
                    (Source::Screen, None) => true,
                    _ => false,
                };
                let Some((_, epoch, polled)) = poll.filter(|(g, e, t)| {
                    valid_device
                        && *g == generation
                        && t.elapsed() < POLL
                        && expected.is_none_or(|v| v == *e)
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
                    polled,
                    pending: Some(sequence),
                    epoch,
                    announced: false,
                };
                if worker.as_ref().is_none_or(|w| w.is_finished())
                    && session
                        .status()
                        .is_some_and(|s| track.valid(&s, Instant::now()))
                    && capture::valid_owner(owner.hwnd, owner.pid)
                {
                    *session.track.lock().unwrap() = Some(track);
                    let active = session.clone();
                    worker = thread::Builder::new()
                        .spawn(move || {
                            active.capture(owner, device.as_deref());
                            active.stop();
                        })
                        .ok();
                    if worker.is_none() {
                        session.stop();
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
    session.stop();
    session.presenter.close();
}

#[cfg(test)]
mod tests {
    use super::*;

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
            ready: true,
            generation: 7,
            epoch: 2,
            local: "off".into(),
            remote: "off".into(),
            remote_epoch: 0,
            keyframe: false,
        };
        let mut track = Track {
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
            let Command::Scene { rect: Some(bounds) } = serde_json::from_value(command).unwrap()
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
            Ok(Command::Scene { rect: None })
        ));
    }
}
