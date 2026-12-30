//! The zero-capability worker decodes. Only exact-sized NV12 crosses to the trusted HWND.
//! Broker holds a bounded encoded feed and a kill-on-close job. No graphics
//! handles, media bytes, or untrusted window handles pass through Electron.
mod display;
mod pixels;
mod profile;
pub use profile::serve;
mod probe;
pub use probe::self_test;
#[cfg(test)]
mod tests;
mod wire;
mod worker;

use super::{Size, annex_b};
use pepper_iroh_native::voice::{self, Metadata};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io,
    os::windows::io::FromRawHandle,
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use windows::Win32::{
    Foundation::{GetHandleInformation, HANDLE},
    Storage::FileSystem::{FILE_TYPE_PIPE, GetFileType},
    System::{SystemInformation::GetTickCount64, Threading::GetCurrentProcess},
};
use wire::{Header, Track, View};

type Check<T> = Result<T, Box<dyn std::error::Error>>;
fn clock() -> u64 {
    unsafe { GetTickCount64() }
}

// Physical pixels relative to the scene, never desktop coordinates.
#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Inset {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}

#[derive(Debug, Copy, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub zoom: f32,
    pub pan_x: f32,
    pub pan_y: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preview: Option<Inset>,
}
impl Bounds {
    fn valid(self) -> bool {
        self.x >= 0
            && self.y >= 0
            && (1..=8192).contains(&self.width)
            && (1..=8192).contains(&self.height)
            && self.x.checked_add(self.width as i32).is_some()
            && self.y.checked_add(self.height as i32).is_some()
            && (1.0..=16.0).contains(&self.zoom)
            && self.pan_x.is_finite()
            && self.pan_y.is_finite()
            && self.preview.is_none_or(|p| {
                p.width > 0
                    && p.height > 0
                    && p.x
                        .checked_add(p.width)
                        .is_some_and(|end| end <= self.width)
                    && p.y
                        .checked_add(p.height)
                        .is_some_and(|end| end <= self.height)
            })
    }
}

#[derive(Default)]
struct Preview {
    track: Option<Track>,
    synced: bool,
    queued: Option<(Metadata, Vec<u8>)>,
}
impl Preview {
    fn select(&mut self, track: Option<Track>) {
        if self.track != track {
            *self = Self {
                track,
                ..Self::default()
            };
        }
    }

    fn queue(&mut self, meta: Metadata, data: &[u8]) -> bool {
        if self.track.is_none_or(|track| !matches_track(track, meta)) {
            return true;
        }
        // A new scene or a dropped delta breaks prediction. Ask the
        // encoder for an IDR instead of feeding a partial GOP.
        if meta.keyframe != 1 && (!self.synced || self.queued.is_some()) {
            self.synced = false;
            return false;
        }
        self.synced = true;
        self.queued = Some((meta, data.to_vec()));
        true
    }
}

#[derive(Default)]
struct State {
    scene: Option<(Bounds, u64)>,
    hide: u64,
    local: Preview,
    dimensions: Option<(Track, u32, u32)>,
    stopped: bool,
    progress: u64,
}

pub struct Presenter {
    child: Arc<Mutex<Option<worker::Worker>>>,
    state: Arc<Mutex<State>>,
    ack: Mutex<std::sync::mpsc::Receiver<()>>,
}

impl Presenter {
    pub fn start(handle: u64, host_hwnd: u64, host_pid: u32) -> io::Result<Self> {
        Self::open(handle, host_hwnd, host_pid)
            .map_err(|_| io::Error::other("Restricted presentation unavailable"))
    }

    fn open(handle: u64, hwnd: u64, pid: u32) -> Check<Self> {
        if handle == 0 || !display::valid_host(hwnd, pid) {
            return Err("Invalid host".into());
        }
        let (child, mut link) = worker::Worker::connect()?;
        let state = Arc::new(Mutex::new(State {
            progress: clock(),
            ..Default::default()
        }));
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let (signal, ack) = std::sync::mpsc::sync_channel(1);
        let feed = state.clone();
        let (ready, started) = std::sync::mpsc::sync_channel(0);
        thread::Builder::new()
            .name("visual-feed".into())
            .spawn(move || {
                if link.check().is_ok() && ready.send(()).is_ok() {
                    let _ = pump(handle, link, tx, &feed);
                }
                if let Ok(mut s) = feed.lock() {
                    s.stopped = true;
                }
            })?;
        started.recv_timeout(Duration::from_secs(3))?;
        let child = Arc::new(Mutex::new(Some(child)));
        let pane = state.clone();
        let guard = Arc::downgrade(&child);
        thread::Builder::new()
            .name("visual-surface".into())
            .spawn(move || {
                let live = || {
                    guard.upgrade().is_some_and(|c| {
                        c.lock()
                            .is_ok_and(|w| w.as_ref().is_some_and(worker::Worker::running))
                    }) && pane
                        .lock()
                        .is_ok_and(|s| !s.stopped && clock().saturating_sub(s.progress) < 1500)
                };
                let visible = || {
                    pane.lock().is_ok_and(|s| {
                        !s.stopped && s.scene.is_some_and(|(_, until)| clock() < until)
                    })
                };
                // Pipe delivery does not imply display. The surface can expire
                // during a decode, or lose its bitmap when the host hides.
                let painted = |picture: Option<(Track, Size)>| {
                    let mut s = pane.lock().map_err(|_| "Presentation state")?;
                    s.dimensions = picture
                        .filter(|_| !s.stopped && s.scene.is_some_and(|(_, until)| clock() < until))
                        .map(|(key, size)| (key, size.width, size.height));
                    Ok(())
                };
                let _ = display::run(
                    hwnd,
                    pid,
                    rx,
                    live,
                    visible,
                    || Ok(signal.try_send(())?),
                    painted,
                );
                if let Ok(mut s) = pane.lock() {
                    s.stopped = true;
                }
                // Closing the kill-on-close job unblocks a stalled pipe read.
                if let Some(child) = guard.upgrade()
                    && let Ok(mut lock) = child.lock()
                {
                    lock.take();
                }
            })?;
        ack.recv_timeout(Duration::from_secs(3))?;
        Ok(Self {
            child,
            state,
            ack: Mutex::new(ack),
        })
    }

    pub fn healthy(&self) -> bool {
        self.child
            .lock()
            .is_ok_and(|c| c.as_ref().is_some_and(worker::Worker::running))
            && self
                .state
                .lock()
                .is_ok_and(|s| !s.stopped && clock().saturating_sub(s.progress) < 1500)
    }

    pub fn dimensions(&self, generation: u64, remote_epoch: u64) -> Option<(u32, u32)> {
        let state = self.state.lock().ok()?;
        let (_, until) = state.scene?;
        let (key, w, h) = state.dimensions?;
        (!state.stopped
            && clock() < until
            && key.generation == generation
            && key.epoch == remote_epoch)
            .then_some((w, h))
    }

    pub fn layout(&self, rect: Option<Bounds>) -> bool {
        let Ok(ack) = self.ack.lock() else {
            return false;
        };
        let valid = rect.is_none_or(Bounds::valid);
        let rect = rect.filter(|_| valid);
        if !self.healthy() {
            self.close();
            return false;
        }
        {
            let Ok(mut state) = self.state.lock() else {
                return false;
            };
            state.scene = rect.map(|b| (b, clock() + 1500));
            if rect.is_none() {
                state.hide += 1;
                state.local.select(None);
                state.dimensions = None;
            }
        }
        // Do not let an overlay open over a still-visible native child.
        if rect.is_none() && ack.recv_timeout(Duration::from_millis(350)).is_err() {
            self.close();
            return false;
        }
        valid
    }

    // Called after the camera encoder has successfully submitted this unit.
    // False requests a fresh IDR for preview only. No waiting on the pipe.
    pub fn local(&self, meta: Metadata, data: &[u8]) -> bool {
        if meta.kind != 1 || data.is_empty() || data.len() > annex_b::MAX_UNIT {
            return false;
        }
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        if state.stopped || state.scene.is_none_or(|(_, until)| clock() >= until) {
            return true;
        }
        state.local.queue(meta, data)
    }

    pub fn close(&self) {
        if let Ok(mut s) = self.state.lock() {
            s.stopped = true;
            s.scene = None;
            s.dimensions = None;
            s.local.select(None);
        }
        if let Ok(mut child) = self.child.lock() {
            child.take();
        }
    }
}
impl Drop for Presenter {
    fn drop(&mut self) {
        self.close();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    ready: bool,
    generation: u64,
    remote: String,
    remote_epoch: u64,
    local: String,
    epoch: u64,
}
impl Status {
    fn view(self, rect: Bounds) -> Option<View> {
        if !self.ready || self.generation == 0 {
            return None;
        }
        let track = |epoch, screen| Track {
            generation: self.generation,
            epoch,
            screen,
        };
        let remote = matches!(self.remote.as_str(), "camera" | "screen")
            .then(|| track(self.remote_epoch, self.remote == "screen"));
        let local =
            (self.local == "camera" && self.remote != "screen").then(|| track(self.epoch, false));
        (remote.is_some() || local.is_some()).then_some(View {
            rect,
            local,
            remote,
        })
    }
}

type Surface = std::sync::mpsc::SyncSender<(Header, Vec<u8>)>;
// A keyframe request flushes the receiver's prediction queue and bars
// deltas at the sender. Allow the initial access unit to arrive and the
// transform to consume subsequent frames before asking for a replacement.
#[derive(Default)]
struct PaintRecovery {
    next: u64,
}
impl PaintRecovery {
    fn new_scene(&mut self, now: u64) {
        self.next = now + 320;
    }
    fn first_idr(&mut self, now: u64) {
        self.next = self.next.max(now + 320);
    }
    fn request(&mut self, now: u64, painted: bool) -> bool {
        if painted || now < self.next {
            return false;
        }
        self.next = now + 1000;
        true
    }
}
fn pump(handle: u64, mut out: pixels::Link, surface: Surface, shared: &Mutex<State>) -> Check<()> {
    let mut hidden = 0;
    let mut last = None;
    let mut renew = 0;
    // A valid IDR permits dependent pictures, but the display can still be
    // blank until the decoder returns pixels. Keep asking for a fresh IDR
    // on stationary sources until it does.
    let mut admitted = None;
    let mut recovery = PaintRecovery::default();
    loop {
        let now = clock();
        let (scene, hide) = {
            let mut s = shared.lock().map_err(|_| "Presentation state")?;
            if s.stopped {
                return Ok(());
            }
            s.progress = now;
            (s.scene.filter(|(_, until)| now < *until), s.hide)
        };
        let view = if let Some((rect, _)) = scene {
            let raw = voice::video(handle, r#"{"op":"status"}"#).ok_or("Closed")?;
            serde_json::from_str::<Status>(&raw)?.view(rect)
        } else {
            None
        };
        let remote = view.and_then(|v| v.remote);
        let local = {
            let mut s = shared.lock().map_err(|_| "Presentation state")?;
            if s.hide != hide || s.stopped {
                continue;
            }
            if hide != hidden || remote != last.and_then(|v: View| v.remote) {
                admitted = None;
                s.dimensions = None;
                recovery.new_scene(now);
            }
            s.local.select(view.and_then(|v| v.local));
            s.local.queued.take()
        };
        if view != last || hide != hidden || (view.is_some() && now >= renew) {
            let until = scene.map_or(0, |(_, lease)| lease.min(now + 400));
            surface.send((
                Header::Scene {
                    view,
                    until,
                    ack: hide != hidden,
                },
                Vec::new(),
            ))?;
            if view.is_none() && last.is_some() {
                out.reset()?;
            }
            hidden = hide;
            last = view;
            renew = now + 120;
        }
        let mut busy = local.is_some();
        if let Some(track) = remote {
            if let Some((m, bytes)) = voice::video_read(handle) {
                busy = true;
                let size = Size {
                    width: m.width.into(),
                    height: m.height.into(),
                };
                if matches_track(track, m) {
                    let valid = annex_b::validate(&bytes, size, m.keyframe == 1);
                    let mut s = shared.lock().map_err(|_| "Presentation state")?;
                    let dims = Some((track, size.width, size.height));
                    if !valid || (m.keyframe != 1 && admitted != dims) {
                        admitted = None;
                        s.dimensions = None;
                    } else if s.hide == hide && !s.stopped {
                        if admitted != dims {
                            admitted = dims;
                            s.dimensions = None;
                            recovery.first_idr(now);
                        }
                        drop(s);
                        send_picture(&mut out, &surface, track, m, false, &bytes)?;
                    }
                }
            }
            let painted = admitted.is_some()
                && shared.lock().map_err(|_| "Presentation state")?.dimensions == admitted;
            if recovery.request(now, painted) {
                let _ = voice::video(
                    handle,
                    &format!(r#"{{"op":"keyframe","generation":{}}}"#, track.generation),
                );
            }
        }
        if let (Some(track), Some((m, bytes))) = (view.and_then(|v| v.local), local)
            && matches_track(track, m)
        {
            send_picture(&mut out, &surface, track, m, true, &bytes)?;
        }
        // Drain any remaining prediction sequence before idling. A Windows
        // sleep can last a scheduler tick on top of the two decode costs.
        if !busy {
            thread::sleep(Duration::from_millis(if view.is_some() { 6 } else { 25 }));
        }
    }
}
fn matches_track(track: Track, m: Metadata) -> bool {
    track.generation == m.generation
        && track.epoch == m.epoch
        && m.kind == if track.screen { 2 } else { 1 }
}
fn send_picture(
    out: &mut pixels::Link,
    surface: &Surface,
    track: Track,
    m: Metadata,
    local: bool,
    bytes: &[u8],
) -> Check<()> {
    let header = Header::Picture {
        local,
        track,
        width: m.width,
        height: m.height,
        idr: m.keyframe == 1,
        timestamp: m.timestamp_us,
        len: bytes.len(),
    };
    if let Some(frame) = out.decode(header, bytes)? {
        surface.send((header, frame))?;
    }
    Ok(())
}

pub fn run_worker() -> ! {
    let mut stage = 1;
    let _ = restricted(&mut stage);
    std::process::exit(stage)
}

fn restricted(stage: &mut i32) -> Check<()> {
    let mut args = std::env::args_os().skip(2);
    let nonce = args.next().ok_or("Missing profile")?;
    worker::verify(
        unsafe { GetCurrentProcess() },
        nonce.to_str().ok_or("Invalid profile")?,
    )?;
    let mut next = || {
        args.next()?
            .to_str()?
            .parse::<usize>()
            .ok()
            .map(|n| HANDLE(n as _))
    };
    let input = next().ok_or("No pipe")?;
    let output = next().ok_or("No output pipe")?;
    if input == output || input.is_invalid() || output.is_invalid() || args.next().is_some() {
        return Err("Invalid IPC".into());
    }
    unsafe {
        for handle in [input, output] {
            GetHandleInformation(handle, &mut 0)?;
            if GetFileType(handle) != FILE_TYPE_PIPE {
                return Err("Expected pipe".into());
            }
        }
        pixels::serve(
            File::from_raw_handle(input.0),
            File::from_raw_handle(output.0),
            stage,
        )
    }
}
