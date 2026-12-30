//! Only the zero-capability worker owns the decoder, render target and pixels.
//! Broker holds a bounded encoded feed and a kill-on-close job. No graphics
//! handles, media bytes, or untrusted window handles pass through Electron.
mod display;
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
    System::{
        SystemInformation::GetTickCount64,
        Threading::{GetCurrentProcess, SetEvent},
    },
};
use wire::{Header, Track, View};

type Check<T> = Result<T, Box<dyn std::error::Error>>;
fn clock() -> u64 {
    unsafe { GetTickCount64() }
}

// The AppContainer profile must be provisioned externally. Keep negotiation
// disabled until the restricted HWND and packaging gates are verified.
pub fn available() -> bool {
    false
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
    child: Mutex<Option<worker::Worker>>,
    state: Arc<Mutex<State>>,
    event: std::os::windows::io::OwnedHandle,
    serial: Mutex<()>,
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
        let (child, mut pipe, event) = worker::Worker::connect()?;
        Header::Host { hwnd, pid }.send(&mut pipe, &[])?;
        if !worker::acknowledged(&event, 3000) || !child.running() {
            return Err("Worker startup failed".into());
        }
        let state = Arc::new(Mutex::new(State {
            progress: clock(),
            ..Default::default()
        }));
        let feed = state.clone();
        thread::Builder::new()
            .name("visual-feed".into())
            .spawn(move || {
                let _ = pump(handle, pipe, &feed);
                if let Ok(mut s) = feed.lock() {
                    s.stopped = true;
                }
            })?;
        Ok(Self {
            child: Mutex::new(Some(child)),
            state,
            event,
            serial: Mutex::new(()),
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
        let Ok(_guard) = self.serial.lock() else {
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
        if rect.is_none() && !worker::acknowledged(&self.event, 350) {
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

fn pump(handle: u64, mut out: File, shared: &Mutex<State>) -> Check<()> {
    let mut hidden = 0;
    let mut last = None;
    let mut renew = 0;
    let mut resync = 0;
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
            if remote != last.and_then(|v: View| v.remote) {
                s.dimensions = None;
                resync = 0;
            }
            s.local.select(view.and_then(|v| v.local));
            s.local.queued.take()
        };
        if view != last || hide != hidden || (view.is_some() && now >= renew) {
            let until = scene.map_or(0, |(_, lease)| lease.min(now + 400));
            Header::Scene {
                view,
                until,
                ack: hide != hidden,
            }
            .send(&mut out, &[])?;
            hidden = hide;
            last = view;
            renew = now + 120;
        }
        if let Some(track) = remote {
            if let Some((m, bytes)) = voice::video_read(handle) {
                let size = Size {
                    width: m.width.into(),
                    height: m.height.into(),
                };
                if matches_track(track, m) {
                    let valid = annex_b::validate(&bytes, size, m.keyframe == 1);
                    let mut s = shared.lock().map_err(|_| "Presentation state")?;
                    let dims = Some((track, size.width, size.height));
                    if !valid || (m.keyframe != 1 && s.dimensions != dims) {
                        s.dimensions = None;
                    } else if s.hide == hide && !s.stopped {
                        s.dimensions = dims;
                        drop(s);
                        send_picture(&mut out, track, m, false, &bytes)?;
                    }
                }
            }
            if now >= resync
                && shared
                    .lock()
                    .map_err(|_| "Presentation state")?
                    .dimensions
                    .is_none()
            {
                let _ = voice::video(
                    handle,
                    &format!(r#"{{"op":"keyframe","generation":{}}}"#, track.generation),
                );
                resync = now + 1000;
            }
        }
        if let (Some(track), Some((m, bytes))) = (view.and_then(|v| v.local), local)
            && matches_track(track, m)
        {
            send_picture(&mut out, track, m, true, &bytes)?;
        }
        thread::sleep(Duration::from_millis(if view.is_some() { 6 } else { 25 }));
    }
}
fn matches_track(track: Track, m: Metadata) -> bool {
    track.generation == m.generation
        && track.epoch == m.epoch
        && m.kind == if track.screen { 2 } else { 1 }
}
fn send_picture(out: &mut File, track: Track, m: Metadata, local: bool, bytes: &[u8]) -> Check<()> {
    Header::Picture {
        local,
        track,
        width: m.width,
        height: m.height,
        idr: m.keyframe == 1,
        timestamp: m.timestamp_us,
        len: bytes.len(),
    }
    .send(out, bytes)
}

pub fn run_worker() -> ! {
    std::process::exit(if restricted().is_ok() { 0 } else { 1 })
}

fn restricted() -> Check<()> {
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
    let signal = next().ok_or("No signal")?;
    if input == signal || input.is_invalid() || signal.is_invalid() || args.next().is_some() {
        return Err("Invalid IPC".into());
    }
    unsafe {
        GetHandleInformation(input, &mut 0)?;
        GetHandleInformation(signal, &mut 0)?;
        if GetFileType(input) != FILE_TYPE_PIPE {
            return Err("Expected input pipe".into());
        }
    }
    let mut pipe = unsafe { File::from_raw_handle(input.0) };
    let (hwnd, pid) = match Header::read(&mut pipe)?.0 {
        Header::Host { hwnd, pid } => (hwnd, pid),
        Header::Check { hwnd, pid } => {
            // Only report fixed startup stages during the local probe.
            let mut stage = 1;
            if display::check(hwnd, pid, &mut stage).is_err() {
                std::process::exit(stage);
            }
            unsafe {
                SetEvent(signal)?;
            }
            return Ok(());
        }
        _ => return Err("Expected host".into()),
    };
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::Builder::new()
        .name("visual-reader".into())
        .spawn(move || {
            while let Ok(packet) = Header::read(&mut pipe) {
                if tx.send(packet).is_err() {
                    break;
                }
            }
        })?;
    display::run(hwnd, pid, rx, || {
        unsafe {
            SetEvent(signal)?;
        }
        Ok(())
    })
}
